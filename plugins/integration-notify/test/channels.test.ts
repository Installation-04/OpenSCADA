import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { SMTPServer, type SMTPServerOptions } from 'smtp-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PermanentError,
  formatEvent,
  smtpSender,
  telegramSender,
  webhookSender,
} from '../src/index.js';

const msg = formatEvent(
  {
    id: 1,
    time: 1_700_000_000_000,
    alarm: 'Tank/High',
    event: 'escalate',
    priority: 'critical',
    description: 'Tank high level',
    value: 93.1,
    group: 'Tank',
    target: 'oncall',
  },
  'plant',
  'en',
);

interface Hit {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}
let hits: Hit[] = [];
let status = 200;
let server: http.Server;
let base: string;
beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      hits.push({ url: req.url ?? '', headers: req.headers, body });
      res.statusCode = status;
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((r) => server.close(() => r(undefined))));

describe('webhook', () => {
  const now = () => 1_700_000_000_000;
  it('posts the message as JSON with the machine-readable fields', async () => {
    hits = [];
    status = 200;
    await webhookSender({ url: `${base}/hook` }, {}, now)(msg);
    const h = hits[0]!;
    expect(h.url).toBe('/hook');
    expect(h.headers['content-type']).toBe('application/json');
    const j = JSON.parse(h.body);
    expect(j).toMatchObject({
      alarm: 'Tank/High',
      priority: 'critical',
      target: 'oncall',
      value: 93.1,
      source: 'plant',
    });
    expect(j.text).toContain('NOT ACKNOWLEDGED');
  });
  it('signs the body when a secret is configured (timestamp.body, HMAC-SHA256)', async () => {
    hits = [];
    await webhookSender(
      { url: `${base}/s`, secretEnv: 'HOOK_SECRET' },
      { HOOK_SECRET: 'topsecret' },
      now,
    )(msg);
    const h = hits[0]!;
    const ts = h.headers['x-openscada-timestamp'] as string;
    expect(ts).toBe('1700000000');
    expect(h.headers['x-openscada-signature']).toBe(
      `sha256=${createHmac('sha256', 'topsecret').update(`${ts}.${h.body}`).digest('hex')}`,
    );
  });
  it('reads the URL and the Authorization header from the environment', async () => {
    hits = [];
    await webhookSender(
      { urlEnv: 'HOOK_URL', authorizationEnv: 'HOOK_AUTH' },
      { HOOK_URL: `${base}/env`, HOOK_AUTH: 'Bearer abc' },
      now,
    )(msg);
    expect(hits[0]?.url).toBe('/env');
    expect(hits[0]?.headers.authorization).toBe('Bearer abc');
  });
  it('speaks the Slack/Teams/Discord shapes and plain text', async () => {
    hits = [];
    await webhookSender({ url: `${base}/a`, format: 'slack' }, {}, now)(msg);
    await webhookSender({ url: `${base}/b`, format: 'discord' }, {}, now)(msg);
    await webhookSender({ url: `${base}/c`, format: 'text' }, {}, now)(msg);
    expect(Object.keys(JSON.parse(hits[0]!.body))).toEqual(['text']);
    expect(Object.keys(JSON.parse(hits[1]!.body))).toEqual(['content']);
    expect(hits[2]!.headers['content-type']).toContain('text/plain');
    expect(hits[2]!.body).toBe(msg.text);
  });
  it('retries server errors, gives up on client errors, and never prints the URL', async () => {
    const send = webhookSender({ url: `${base}/secret-token-123` }, {}, now);
    status = 503;
    const e1 = await send(msg).catch((e: Error) => e);
    expect(e1).toBeInstanceOf(Error);
    expect(e1).not.toBeInstanceOf(PermanentError);
    status = 429;
    expect(await send(msg).catch((e: Error) => e)).not.toBeInstanceOf(PermanentError);
    status = 404;
    const e2 = (await send(msg).catch((e: Error) => e)) as Error;
    expect(e2).toBeInstanceOf(PermanentError);
    expect(e2.message).not.toContain('secret-token-123');
    status = 200;
  });
  it('refuses plain http to a remote host and missing environment variables', () => {
    expect(() => webhookSender({ url: 'http://example.com/h' }, {}, now)).toThrow(/https/);
    expect(() => webhookSender({ urlEnv: 'NOPE' }, {}, now)).toThrow(/NOPE/);
    expect(() => webhookSender({ url: `${base}/`, secretEnv: 'NOPE' }, {}, now)).toThrow(/NOPE/);
    expect(() =>
      webhookSender({ url: 'http://example.com/h', allowInsecureHttp: true }, {}, now),
    ).not.toThrow();
  });
  it('an unreachable endpoint is a transient failure', async () => {
    const e = await webhookSender(
      { url: 'http://127.0.0.1:1/x', timeoutMs: 800 },
      {},
      now,
    )(msg).catch((x: Error) => x);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(PermanentError);
  });
});

describe('telegram', () => {
  it('calls sendMessage with the chat id and the text, token only in the path', async () => {
    hits = [];
    await telegramSender(
      { tokenEnv: 'TG', chatId: -1001234, apiBase: base },
      { TG: '123:ABC' },
    )(msg);
    const h = hits[0]!;
    expect(h.url).toBe('/bot123:ABC/sendMessage');
    expect(JSON.parse(h.body)).toMatchObject({ chat_id: -1001234, text: msg.text });
  });
  it('treats a rejected token (401) as permanent and does not leak it', async () => {
    status = 401;
    const e = (await telegramSender(
      { tokenEnv: 'TG', chatId: 1, apiBase: base },
      { TG: '123:ABC' },
    )(msg).catch((x: Error) => x)) as Error;
    expect(e).toBeInstanceOf(PermanentError);
    expect(e.message).not.toContain('123:ABC');
    status = 200;
  });
  it('needs the token variable', () => {
    expect(() => telegramSender({ tokenEnv: 'TG', chatId: 1 }, {})).toThrow(/TG/);
  });
});

describe('SMTP (smtp-server, an independent SMTP implementation)', () => {
  interface Mail {
    from: string;
    to: string[];
    raw: string;
    user?: string;
  }
  let mails: Mail[] = [];
  let smtp: SMTPServer;
  let port: number;
  const open = (extra: SMTPServerOptions = {}) =>
    new Promise<{ s: SMTPServer; port: number }>((resolve) => {
      const s = new SMTPServer({
        logger: false,
        authOptional: true,
        allowInsecureAuth: true,
        disabledCommands: ['STARTTLS'],
        onAuth(auth, _session, cb) {
          if (auth.username === 'scada' && auth.password === 'pw')
            cb(null, { user: auth.username });
          else cb(new Error('Invalid login'));
        },
        onRcptTo(addr, _session, cb) {
          if (addr.address.startsWith('bad@')) {
            const err = new Error('mailbox unavailable') as Error & { responseCode: number };
            err.responseCode = 550;
            return cb(err);
          }
          cb();
        },
        onData(stream, session, cb) {
          let raw = '';
          stream.on('data', (c: Buffer) => (raw += c.toString()));
          stream.on('end', () => {
            mails.push({
              from: session.envelope.mailFrom ? session.envelope.mailFrom.address : '',
              to: session.envelope.rcptTo.map((r) => r.address),
              raw,
              ...(session.user ? { user: String(session.user) } : {}),
            });
            cb();
          });
        },
        ...extra,
      });
      s.on('error', () => undefined); // a client that refuses our certificate is not a test failure
      s.on('error', () => undefined); // a client refusing our certificate is not a failure
      s.listen(0, '127.0.0.1', () =>
        resolve({ s, port: (s.server.address() as AddressInfo).port }),
      );
    });
  beforeAll(async () => {
    ({ s: smtp, port } = await open());
  });
  afterAll(() => new Promise((r) => smtp.close(() => r(undefined))));

  it('delivers the message with subject, recipients and text', async () => {
    mails = [];
    const s = smtpSender(
      {
        host: '127.0.0.1',
        port,
        security: 'none',
        from: 'scada@plant.test',
        to: ['a@plant.test', 'b@plant.test'],
        subjectPrefix: '[Plant] ',
      },
      {},
      '.',
    );
    await s.send(msg);
    s.close();
    expect(mails).toHaveLength(1);
    expect(mails[0]?.from).toBe('scada@plant.test');
    expect(mails[0]?.to).toEqual(['a@plant.test', 'b@plant.test']);
    expect(subjectOf(mails[0]!.raw).replace(/\s+/g, '')).toBe(
      '[Plant] [CRITICAL] Tank high level: NOT ACKNOWLEDGED — ESCALATION'.replace(/\s+/g, ''),
    ); // header folding may add spaces
    expect(mails[0]?.raw).toContain('Escalated to: oncall');
  });
  it('logs in with a password taken from the environment', async () => {
    mails = [];
    const s = smtpSender(
      {
        host: '127.0.0.1',
        port,
        security: 'none',
        user: 'scada',
        passwordEnv: 'SMTP_PW',
        from: 'scada@plant.test',
        to: ['a@plant.test'],
      },
      { SMTP_PW: 'pw' },
      '.',
    );
    await s.send(msg);
    expect(mails[0]?.user).toBe('scada');
    const bad = smtpSender(
      {
        host: '127.0.0.1',
        port,
        security: 'none',
        user: 'scada',
        passwordEnv: 'SMTP_PW',
        from: 'scada@plant.test',
        to: ['a@plant.test'],
      },
      { SMTP_PW: 'wrong' },
      '.',
    );
    expect(await bad.send(msg).catch((e: Error) => e)).toBeInstanceOf(PermanentError);
    s.close();
    bad.close();
  });
  it('a permanent SMTP refusal is permanent, an unreachable server is not', async () => {
    const s = smtpSender(
      {
        host: '127.0.0.1',
        port,
        security: 'none',
        from: 'scada@plant.test',
        to: ['bad@plant.test'],
      },
      {},
      '.',
    );
    expect(await s.send(msg).catch((e: Error) => e)).toBeInstanceOf(PermanentError);
    s.close();
    const down = smtpSender(
      {
        host: '127.0.0.1',
        port: 1,
        security: 'none',
        from: 'scada@plant.test',
        to: ['a@plant.test'],
        timeoutMs: 1500,
      },
      {},
      '.',
    );
    const e = await down.send(msg).catch((x: Error) => x);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(PermanentError);
    down.close();
  });
  it('needs the password variable', () => {
    expect(() =>
      smtpSender({ host: 'h', user: 'u', passwordEnv: 'X', from: 'a@b.c', to: ['d@e.f'] }, {}, '.'),
    ).toThrow(/X/);
  });

  describe.skipIf(!hasOpenssl())('with TLS', () => {
    let dir: string;
    let tlsPort: number;
    let tls: SMTPServer;
    beforeAll(async () => {
      dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-smtp-'));
      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-keyout',
          'k.pem',
          '-out',
          'c.pem',
          '-days',
          '2',
          '-subj',
          '/CN=localhost',
          '-addext',
          'subjectAltName=DNS:localhost,IP:127.0.0.1',
        ],
        { cwd: dir, stdio: 'ignore' },
      );
      ({ s: tls, port: tlsPort } = await open({
        secure: true,
        disabledCommands: [],
        key: readFileSync(path.join(dir, 'k.pem')),
        cert: readFileSync(path.join(dir, 'c.pem')),
      }));
    });
    afterAll(async () => {
      await new Promise((r) => tls.close(() => r(undefined)));
      rmSync(dir, { recursive: true, force: true });
    });
    it('sends over TLS when the CA is trusted and refuses an untrusted certificate', async () => {
      mails = [];
      const ok = smtpSender(
        {
          host: 'localhost',
          port: tlsPort,
          security: 'tls',
          from: 'scada@plant.test',
          to: ['a@plant.test'],
          caFile: 'c.pem',
        },
        {},
        dir,
      );
      await ok.send(msg);
      expect(mails).toHaveLength(1);
      ok.close();
      const untrusted = smtpSender(
        {
          host: 'localhost',
          port: tlsPort,
          security: 'tls',
          from: 'scada@plant.test',
          to: ['a@plant.test'],
        },
        {},
        dir,
      );
      const e = (await untrusted.send(msg).catch((x: Error) => x)) as Error;
      expect(e.message).toMatch(/self.signed|certificate/i);
      untrusted.close();
    });
  });
});

function hasOpenssl(): boolean {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** The Subject header, unfolded and with MIME encoded-words (Q and B) decoded. */
function subjectOf(raw: string): string {
  const head = raw.split(/\r?\n\r?\n/)[0] ?? '';
  const line = /^Subject:(.*(?:\r?\n[ \t].*)*)/im.exec(head)?.[1] ?? '';
  const words: string[] = [];
  const text = line.replace(/\r?\n[ \t]+/g, ' ').trim();
  const dec = (enc: string, body: string) =>
    enc.toUpperCase() === 'B'
      ? Buffer.from(body, 'base64')
      : Buffer.from(
          body
            .replace(/_/g, ' ')
            .replace(/=([0-9A-F]{2})/gi, (_x, h: string) => String.fromCharCode(parseInt(h, 16))),
          'latin1',
        );
  // adjacent encoded words are joined before decoding multi-byte characters
  let out = Buffer.alloc(0);
  const parts = text.split(/(=\?UTF-8\?[QB]\?.*?\?=)/i).filter((x) => x !== '');
  for (const p of parts) {
    const m = /^=\?UTF-8\?([QB])\?(.*?)\?=$/i.exec(p);
    if (m) out = Buffer.concat([out, dec(m[1] as string, m[2] as string)]);
    else if (p.trim() !== '') out = Buffer.concat([out, Buffer.from(p)]);
    else if (!words.length) out = Buffer.concat([out, Buffer.from(p)]);
  }
  return out.toString('utf8').trim();
}
