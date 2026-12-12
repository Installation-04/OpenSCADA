import dgram from 'node:dgram';
import { createHash, createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { AuthProviderContext } from '@openscada/plugin-api';
import {
  ATTR,
  CODE,
  RadiusProvider,
  accessRequest,
  hidePassword,
  parsePacket,
  verifyResponse,
  type RadiusOptions,
} from '../src/index.js';

// FreeRADIUS from test/radius-up.sh: OPENSCADA_TEST_RADIUS_HOST=127.0.0.1 OPENSCADA_TEST_RADIUS_PORT=18120
const HOST = process.env['OPENSCADA_TEST_RADIUS_HOST'];
const PORT = Number(process.env['OPENSCADA_TEST_RADIUS_PORT'] ?? 18120);
const SECRET = 'test-shared-secret';

const warnings: string[] = [];
const ctx = (env: NodeJS.ProcessEnv = { RAD_SECRET: SECRET }): AuthProviderContext => ({
  name: 'rad',
  logger: { debug() {}, info() {}, warn: (m) => void warnings.push(m), error() {} },
  env,
  projectDir: '/',
});
const make = (o: Partial<RadiusOptions> = {}, env?: NodeJS.ProcessEnv) =>
  new RadiusProvider(ctx(env), {
    host: HOST ?? '127.0.0.1',
    port: PORT,
    secretEnv: 'RAD_SECRET',
    timeoutMs: 1500,
    retries: 0,
    ...o,
  });

describe('RADIUS codec (RFC 2865 / 3579)', () => {
  it('hides the password as in RFC 2865 §5.2 (known answer)', () => {
    // c1 = p1 xor MD5(secret + request authenticator), computed independently with Python's hashlib
    const ra = Buffer.alloc(16, 0x01);
    const out = hidePassword(Buffer.from('arctangent'), Buffer.from('xyzzy5461'), ra);
    expect(out.toString('hex')).toBe('40c0dfc6788756997e4579dc5ab1205a'); // Python hashlib, same definition
  });
  it('pads and chains passwords longer than 16 bytes, and refuses empty or > 128 bytes', () => {
    const ra = Buffer.alloc(16, 7);
    expect(hidePassword(Buffer.alloc(17, 65), Buffer.from('s'), ra).length).toBe(32);
    expect(hidePassword(Buffer.alloc(128, 65), Buffer.from('s'), ra).length).toBe(128);
    expect(() => hidePassword(Buffer.alloc(0), Buffer.from('s'), ra)).toThrow();
    expect(() => hidePassword(Buffer.alloc(129), Buffer.from('s'), ra)).toThrow();
  });
  it('builds an Access-Request carrying a valid Message-Authenticator', () => {
    const auth = Buffer.alloc(16, 9);
    const secret = Buffer.from('secret');
    const pkt = accessRequest({
      id: 5,
      authenticator: auth,
      secret,
      username: 'alice',
      password: 'pw',
      nasIdentifier: 'n',
    });
    const p = parsePacket(pkt);
    expect(p.code).toBe(CODE.accessRequest);
    expect(p.id).toBe(5);
    expect(p.attributes.map((a) => a.type)).toEqual([
      ATTR.userName,
      ATTR.userPassword,
      ATTR.nasIdentifier,
      ATTR.messageAuthenticator,
    ]);
    const zeroed = Buffer.from(pkt);
    zeroed.fill(0, pkt.length - 16);
    expect(
      createHmac('md5', secret)
        .update(zeroed)
        .digest()
        .equals(pkt.subarray(pkt.length - 16)),
    ).toBe(true);
  });
  it('verifies response authenticators and rejects forgeries', () => {
    const ra = Buffer.alloc(16, 3);
    const secret = Buffer.from('s3cret');
    const mk = (secretUsed: Buffer) => {
      const body = Buffer.from([ATTR.filterId, 4, 0x61, 0x62]);
      const head = Buffer.from([CODE.accessAccept, 5, 0, 20 + body.length]);
      const m = createHash('md5');
      for (const b of [head, ra, body, secretUsed]) m.update(b);
      return Buffer.concat([head, m.digest(), body]);
    };
    expect(verifyResponse(parsePacket(mk(secret)), ra, secret)).toBe(true);
    expect(verifyResponse(parsePacket(mk(Buffer.from('other'))), ra, secret)).toBe(false);
  });
  it('rejects malformed packets', () => {
    expect(() => parsePacket(Buffer.alloc(10))).toThrow();
    const bad = Buffer.alloc(22);
    bad.writeUInt16BE(22, 2);
    bad[20] = 1;
    bad[21] = 1; // attribute length 1 < 2
    expect(() => parsePacket(bad)).toThrow();
  });
});

describe.skipIf(!HOST)('RADIUS provider against a real FreeRADIUS', () => {
  it('logs a user in and returns the groups from Filter-Id', async () => {
    const alice = await make().authenticate('alice', 'alice-pw');
    expect(alice).toEqual({ name: 'alice', groups: ['scada-admins'] });
    const bob = await make().authenticate('bob', 'bob-pw');
    expect(bob?.groups.sort()).toEqual(['scada-operators', 'scada-viewers']);
    expect(await make().authenticate('carol', 'carol-pw')).toEqual({ name: 'carol', groups: [] });
  });
  it('reads the groups from Class when asked', async () => {
    const dave = await make({ groupAttribute: 'Class' }).authenticate('dave', 'dave-pw');
    expect(dave?.groups).toEqual(['scada-viewers']);
  });
  it('refuses wrong passwords, unknown users and empty input', async () => {
    const p = make();
    expect(await p.authenticate('alice', 'wrong')).toBeUndefined();
    expect(await p.authenticate('nobody', 'x')).toBeUndefined();
    expect(await p.authenticate('alice', '')).toBeUndefined();
    expect(await p.authenticate('', 'alice-pw')).toBeUndefined();
    expect(await p.authenticate('alice', 'a\0b')).toBeUndefined();
  });
  it('handles long passwords and non-ASCII names without failing', async () => {
    const p = make();
    expect(await p.authenticate('alice', 'x'.repeat(128))).toBeUndefined();
    expect(await p.authenticate('alice', 'é'.repeat(70))).toBeUndefined(); // > 128 bytes
    expect(await p.authenticate('josé', 'pw')).toBeUndefined();
  });
  it('treats a wrong shared secret as an outage, not as a wrong password', async () => {
    await expect(
      make({}, { RAD_SECRET: 'not-the-secret' }).authenticate('alice', 'alice-pw'),
    ).rejects.toThrow(/no answer/);
  });
  it('treats an unset secret as a configuration error that never reaches the network', async () => {
    await expect(make({}, {}).authenticate('alice', 'alice-pw')).rejects.toThrow(/RAD_SECRET/);
  });
  it('an unreachable server is an outage', async () => {
    await expect(
      make({ port: 1, timeoutMs: 300 }).authenticate('alice', 'alice-pw'),
    ).rejects.toThrow();
  });
});

describe('RADIUS provider against a scripted server', () => {
  let sock: dgram.Socket | undefined;
  afterEach(() => {
    try {
      sock?.close();
    } catch {
      /* already closed */
    }
  });
  const server = async (reply: (req: Buffer, secret: Buffer) => Buffer[]) => {
    sock = dgram.createSocket('udp4');
    sock.on('message', (msg, rinfo) => {
      for (const r of reply(msg, Buffer.from(SECRET))) sock!.send(r, rinfo.port, rinfo.address);
    });
    await new Promise<void>((r) => sock!.bind(0, '127.0.0.1', r));
    return (sock.address() as { port: number }).port;
  };
  const respond = (req: Buffer, secret: Buffer, code: number, attrs: Buffer = Buffer.alloc(0)) => {
    const head = Buffer.from([code, req[1] as number, 0, 0]);
    head.writeUInt16BE(20 + attrs.length, 2);
    const h = createHash('md5')
      .update(head)
      .update(req.subarray(4, 20))
      .update(attrs)
      .update(secret)
      .digest();
    return Buffer.concat([head, h, attrs]);
  };

  it('accepts a valid Accept, ignores a forged one that arrives first, and a stray id', async () => {
    const port = await server((req, secret) => {
      const forged = Buffer.from(respond(req, Buffer.from('wrong'), CODE.accessAccept));
      const stray = Buffer.from(respond(req, secret, CODE.accessAccept));
      stray[1] = (stray[1] as number) ^ 0xff;
      const good = respond(
        req,
        secret,
        CODE.accessAccept,
        Buffer.from([ATTR.filterId, 5, 0x67, 0x31, 0x00]),
      );
      return [forged, stray, good];
    });
    const id = await make({ port }).authenticate('u', 'p');
    expect(id).toEqual({ name: 'u', groups: ['g1'] });
  });
  it('a forged Reject cannot end the exchange; only the real answer counts', async () => {
    const port = await server((req, secret) => [
      respond(req, Buffer.from('attacker'), CODE.accessReject),
      respond(req, secret, CODE.accessAccept),
    ]);
    expect(await make({ port }).authenticate('u', 'p')).toEqual({ name: 'u', groups: [] });
  });
  it('refuses on Reject and on Challenge (two-factor prompts are not supported)', async () => {
    const p1 = await server((req, s) => [respond(req, s, CODE.accessReject)]);
    expect(await make({ port: p1 }).authenticate('u', 'p')).toBeUndefined();
    sock!.close();
    const p2 = await server((req, s) => [respond(req, s, CODE.accessChallenge)]);
    expect(await make({ port: p2 }).authenticate('u', 'p')).toBeUndefined();
  });
  it('retries when a datagram is lost', async () => {
    let n = 0;
    const port = await server((req, s) => (++n < 2 ? [] : [respond(req, s, CODE.accessAccept)]));
    const id = await make({ port, retries: 2, timeoutMs: 300 }).authenticate('u', 'p');
    expect(id?.name).toBe('u');
    expect(n).toBe(2);
  });
  it('warns that PAP over UDP needs a trusted network', () => {
    warnings.length = 0;
    make();
    expect(warnings.join()).toMatch(/trusted network/);
  });
});
