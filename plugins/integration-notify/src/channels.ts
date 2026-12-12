import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { PermanentError } from './dispatcher.js';
import type { Message } from './message.js';

const isLoopback = (host: string) =>
  ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host.toLowerCase());

function checkUrl(url: string, allowInsecure: boolean, what: string): URL {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`${what} is not a valid URL`);
  }
  if (
    u.protocol !== 'https:' &&
    !(u.protocol === 'http:' && (allowInsecure || isLoopback(u.hostname)))
  )
    throw new Error(
      `${what} must be https:// (http:// only for localhost or with allowInsecureHttp)`,
    );
  return u;
}

/** HTTP status → retry or give up. */
function httpFailure(status: number, where: string): Error {
  const m = `${where}: HTTP ${status}`;
  return status >= 400 && status < 500 && status !== 408 && status !== 429
    ? new PermanentError(m)
    : new Error(m);
}

async function post(
  url: URL,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number,
): Promise<void> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    // never echo the URL: it may carry a secret (chat webhooks)
    throw new Error(`${url.host}: ${err instanceof Error ? err.name : 'request failed'}`, {
      cause: err,
    });
  }
  await res.arrayBuffer().catch(() => undefined);
  if (!res.ok) throw httpFailure(res.status, url.host);
}

// ---------------------------------------------------------------- webhook

export interface WebhookOptions {
  url?: string;
  urlEnv?: string;
  format?: 'json' | 'slack' | 'teams' | 'discord' | 'text';
  secretEnv?: string;
  authorizationEnv?: string;
  timeoutMs?: number;
  allowInsecureHttp?: boolean;
}

export function webhookSender(o: WebhookOptions, env: NodeJS.ProcessEnv, now: () => number) {
  const raw = o.urlEnv ? env[o.urlEnv] : o.url;
  if (!raw)
    throw new Error(
      o.urlEnv ? `environment variable ${o.urlEnv} is not set` : 'url or urlEnv is required',
    );
  const url = checkUrl(raw, o.allowInsecureHttp ?? false, 'the webhook URL');
  const secret = o.secretEnv ? env[o.secretEnv] : undefined;
  if (o.secretEnv && !secret) throw new Error(`environment variable ${o.secretEnv} is not set`);
  const auth = o.authorizationEnv ? env[o.authorizationEnv] : undefined;
  if (o.authorizationEnv && !auth)
    throw new Error(`environment variable ${o.authorizationEnv} is not set`);
  return async (m: Message): Promise<void> => {
    const f = o.format ?? 'json';
    const payload =
      f === 'json'
        ? { text: m.text, ...m.data }
        : f === 'discord'
          ? { content: m.text.slice(0, 2000) }
          : { text: m.text };
    const body = f === 'text' ? m.text : JSON.stringify(payload);
    const headers: Record<string, string> = {
      'content-type': f === 'text' ? 'text/plain; charset=utf-8' : 'application/json',
      'user-agent': 'OpenSCADA',
    };
    if (auth) headers.authorization = auth;
    if (secret) {
      const ts = String(Math.floor(now() / 1000));
      headers['x-openscada-timestamp'] = ts;
      headers['x-openscada-signature'] =
        `sha256=${createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`;
    }
    await post(url, headers, body, o.timeoutMs ?? 5000);
  };
}

// ------------------------------------------------------------------- SMTP

export interface SmtpOptions {
  host: string;
  port?: number;
  security?: 'starttls' | 'tls' | 'none';
  user?: string;
  passwordEnv?: string;
  from: string;
  to: string[];
  subjectPrefix?: string;
  caFile?: string;
  rejectUnauthorized?: boolean;
  timeoutMs?: number;
}

export function smtpSender(o: SmtpOptions, env: NodeJS.ProcessEnv, projectDir: string) {
  const security = o.security ?? 'starttls';
  const pass = o.passwordEnv ? env[o.passwordEnv] : undefined;
  if (o.passwordEnv && !pass) throw new Error(`environment variable ${o.passwordEnv} is not set`);
  if (o.user && !pass) throw new Error('user is set but passwordEnv is not');
  const ca = o.caFile ? readFileSync(path.resolve(projectDir, o.caFile)) : undefined;
  const transport = nodemailer.createTransport({
    host: o.host,
    port: o.port ?? (security === 'tls' ? 465 : 587),
    secure: security === 'tls',
    requireTLS: security === 'starttls',
    ignoreTLS: security === 'none',
    ...(o.user && pass ? { auth: { user: o.user, pass } } : {}),
    tls: { ...(ca ? { ca } : {}), rejectUnauthorized: o.rejectUnauthorized ?? true },
    connectionTimeout: o.timeoutMs ?? 10000,
    greetingTimeout: o.timeoutMs ?? 10000,
    socketTimeout: o.timeoutMs ?? 10000,
  });
  const send = async (m: Message): Promise<void> => {
    try {
      await transport.sendMail({
        from: o.from,
        to: o.to,
        subject: `${o.subjectPrefix ?? ''}${m.subject}`.replace(/[\r\n]+/g, ' ').slice(0, 200),
        text: m.text,
      });
    } catch (err) {
      const e = err as { responseCode?: number; code?: string; message?: string };
      const msg = `SMTP ${o.host}: ${e.message ?? String(err)}`;
      // 5xx replies and rejected logins will not get better by retrying
      if ((e.responseCode && e.responseCode >= 500) || e.code === 'EAUTH' || e.code === 'EENVELOPE')
        throw new PermanentError(msg);
      throw new Error(msg, { cause: err });
    }
  };
  return { send, close: () => transport.close() };
}

// --------------------------------------------------------------- Telegram

export interface TelegramOptions {
  tokenEnv: string;
  chatId: string | number;
  apiBase?: string;
  timeoutMs?: number;
}

export function telegramSender(o: TelegramOptions, env: NodeJS.ProcessEnv) {
  const token = env[o.tokenEnv];
  if (!token) throw new Error(`environment variable ${o.tokenEnv} is not set`);
  const base = checkUrl(o.apiBase ?? 'https://api.telegram.org', false, 'apiBase');
  const url = new URL(`${base.origin}${base.pathname.replace(/\/$/, '')}/bot${token}/sendMessage`);
  return async (m: Message): Promise<void> => {
    await post(
      url,
      { 'content-type': 'application/json', 'user-agent': 'OpenSCADA' },
      JSON.stringify({
        chat_id: o.chatId,
        text: m.text.slice(0, 4000),
        disable_web_page_preview: true,
      }),
      o.timeoutMs ?? 5000,
    );
  };
}
