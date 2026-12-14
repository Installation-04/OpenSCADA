import {
  definePlugin,
  type Integration,
  type IntegrationContext,
  type IntegrationFactory,
} from '@openscada/plugin-api';
import {
  smtpSender,
  telegramSender,
  webhookSender,
  type SmtpOptions,
  type TelegramOptions,
  type WebhookOptions,
} from './channels.js';
import { Dispatcher, type RouteOptions, type Send } from './dispatcher.js';

export * from './channels.js';
export * from './dispatcher.js';
export * from './message.js';

const ENV_NAME = { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]*$' } as const;

/** Which alarm events a notification integration sends, and how it protects the channel. */
const routing = {
  events: {
    type: 'array',
    items: { enum: ['activate', 'ack', 'rtn', 'rtn_ack', 'escalate'] },
    minItems: 1,
    uniqueItems: true,
    description: 'Default: activate and escalate',
  },
  minPriority: { enum: ['advisory', 'low', 'medium', 'high', 'critical'], default: 'medium' },
  groups: {
    type: 'array',
    items: { type: 'string', minLength: 1 },
    description: 'Only these alarm groups',
  },
  targets: {
    type: 'array',
    items: { type: 'string', minLength: 1 },
    description:
      'Escalation targets handled here (the `target` of an alarm `escalate` step); default: all',
  },
  maxPerMinute: { type: 'integer', minimum: 1, maximum: 600, default: 30 },
  maxQueue: { type: 'integer', minimum: 1, maximum: 5000, default: 200 },
  maxAttempts: { type: 'integer', minimum: 1, maximum: 20, default: 6 },
  language: { enum: ['en', 'fr'], default: 'en' },
  sendTestOnStart: { type: 'boolean', default: false },
} as const;

const schema = (required: string[], props: Record<string, unknown>, extra: object = {}) =>
  ({
    type: 'object',
    required,
    additionalProperties: false,
    properties: { ...props, ...routing },
    ...extra,
  }) as Record<string, unknown>;

class Notifier implements Integration {
  private off: (() => void) | undefined;
  constructor(
    private readonly ctx: IntegrationContext,
    private readonly dispatcher: Dispatcher,
    private readonly describe: Record<string, string | number | boolean>,
    private readonly close?: () => void,
  ) {}

  async start(): Promise<void> {
    this.dispatcher.start();
    this.off = this.ctx.alarms.onEvent((e) => this.dispatcher.onEvent(e));
  }

  async stop(): Promise<void> {
    this.off?.();
    this.dispatcher.stop();
    this.close?.();
  }

  diagnostics() {
    const d = this.dispatcher;
    return {
      state: 'connected' as const,
      details: {
        ...this.describe,
        sent: d.sent,
        failed: d.failed,
        dropped: d.dropped,
        queued: d.queued,
        ...(d.lastError ? { lastError: d.lastError } : {}),
        ...(d.lastSentAt ? { lastSentAt: new Date(d.lastSentAt).toISOString() } : {}),
      },
    };
  }
}

function make(
  ctx: IntegrationContext,
  options: Record<string, unknown>,
  send: Send,
  describe: Record<string, string | number | boolean>,
  close?: () => void,
): Integration {
  const dispatcher = new Dispatcher(options as RouteOptions, {
    name: ctx.name,
    logger: ctx.logger,
    now: ctx.now,
    send,
  });
  return new Notifier(ctx, dispatcher, describe, close);
}

/** Environment the server runs in: secrets are read from here, never from the project files. */
const env = () => process.env;

export const webhookFactory: IntegrationFactory = {
  type: 'notify-webhook',
  optionsSchema: schema(
    [],
    {
      url: {
        type: 'string',
        pattern: '^https?://',
        description: 'Prefer urlEnv: chat webhook URLs are secrets',
      },
      urlEnv: ENV_NAME,
      format: { enum: ['json', 'slack', 'teams', 'discord', 'text'], default: 'json' },
      secretEnv: { ...ENV_NAME, description: 'HMAC-SHA256 signing secret (X-OpenSCADA-Signature)' },
      authorizationEnv: {
        ...ENV_NAME,
        description: 'Environment variable holding the whole Authorization header value',
      },
      timeoutMs: { type: 'integer', minimum: 500, maximum: 60000, default: 5000 },
      allowInsecureHttp: { type: 'boolean', default: false },
    },
    { anyOf: [{ required: ['url'] }, { required: ['urlEnv'] }] },
  ),
  create: (ctx, options) =>
    make(ctx, options, webhookSender(options as WebhookOptions, env(), ctx.now), {
      channel: 'webhook',
      format: String(options.format ?? 'json'),
    }),
};

export const smtpFactory: IntegrationFactory = {
  type: 'notify-smtp',
  optionsSchema: schema(['host', 'from', 'to'], {
    host: { type: 'string', minLength: 1 },
    port: { type: 'integer', minimum: 1, maximum: 65535 },
    security: { enum: ['starttls', 'tls', 'none'], default: 'starttls' },
    user: { type: 'string' },
    passwordEnv: ENV_NAME,
    from: { type: 'string', minLength: 3 },
    to: { type: 'array', items: { type: 'string', minLength: 3 }, minItems: 1, maxItems: 50 },
    subjectPrefix: { type: 'string', maxLength: 60 },
    caFile: { type: 'string', minLength: 1 },
    rejectUnauthorized: { type: 'boolean', default: true },
    timeoutMs: { type: 'integer', minimum: 1000, maximum: 120000, default: 10000 },
  }),
  create: (ctx, options) => {
    const o = options as unknown as SmtpOptions;
    const s = smtpSender(o, env(), ctx.projectDir);
    return make(
      ctx,
      options,
      s.send,
      { channel: 'smtp', host: o.host, recipients: o.to.length },
      s.close,
    );
  },
};

export const telegramFactory: IntegrationFactory = {
  type: 'notify-telegram',
  optionsSchema: schema(['tokenEnv', 'chatId'], {
    tokenEnv: { ...ENV_NAME, description: 'Environment variable holding the bot token' },
    chatId: { type: ['string', 'integer'] },
    apiBase: {
      type: 'string',
      pattern: '^https?://',
      description: 'Default https://api.telegram.org',
    },
    timeoutMs: { type: 'integer', minimum: 500, maximum: 60000, default: 5000 },
  }),
  create: (ctx, options) =>
    make(ctx, options, telegramSender(options as unknown as TelegramOptions, env()), {
      channel: 'telegram',
    }),
};

export default definePlugin({
  register(host) {
    host.registerIntegration(webhookFactory);
    host.registerIntegration(smtpFactory);
    host.registerIntegration(telegramFactory);
  },
});
