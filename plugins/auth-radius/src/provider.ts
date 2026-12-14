import dgram from 'node:dgram';
import { hostname } from 'node:os';
import type {
  AuthIdentity,
  AuthProviderContext,
  PasswordAuthProvider,
} from '@openscada/plugin-api';
import {
  ATTR,
  CODE,
  accessRequest,
  newAuthenticator,
  parsePacket,
  verifyResponse,
  type Packet,
} from './radius.js';

export interface RadiusOptions {
  host: string;
  port?: number;
  /** Name of the environment variable holding the shared secret. */
  secretEnv: string;
  timeoutMs?: number;
  /** Extra attempts after the first one (each waits `timeoutMs`). */
  retries?: number;
  nasIdentifier?: string;
  /** Reply attribute that carries the groups (one value per group). */
  groupAttribute?: 'Filter-Id' | 'Class' | 'Reply-Message';
}

const GROUP_ATTR = {
  'Filter-Id': ATTR.filterId,
  Class: ATTR.class,
  'Reply-Message': ATTR.replyMessage,
};

/**
 * Logs in with a RADIUS server (PAP over UDP). Access-Accept = valid; the groups come from a reply
 * attribute (default Filter-Id). Access-Reject (or a Challenge, which is not supported) = refused.
 * A server that does not answer, or answers with a forged packet, is an outage (the login is
 * "unavailable", not "wrong password").
 */
export class RadiusProvider implements PasswordAuthProvider {
  readonly kind = 'password' as const;
  private id = Math.floor(Math.random() * 256);

  constructor(
    private readonly ctx: AuthProviderContext,
    private readonly o: RadiusOptions,
  ) {
    ctx.logger.warn(
      'RADIUS (PAP) hides the password only with the shared secret: use it on a trusted network or over a VPN/IPsec/RadSec tunnel',
      { provider: ctx.name },
    );
  }

  private exchange(request: Buffer, auth: Buffer, secret: Buffer, id: number): Promise<Packet> {
    const timeout = this.o.timeoutMs ?? 3000;
    const attempts = 1 + (this.o.retries ?? 2);
    return new Promise((resolve, reject) => {
      const sock = dgram.createSocket('udp4');
      let n = 0;
      let timer: NodeJS.Timeout | undefined;
      const done = (fn: () => void) => {
        if (timer) clearTimeout(timer);
        sock.close();
        fn();
      };
      const send = () => {
        n++;
        sock.send(request, this.o.port ?? 1812, this.o.host, (err) => {
          if (err) done(() => reject(err));
        });
        timer = setTimeout(() => {
          if (n < attempts) send();
          else
            done(() =>
              reject(
                new Error(
                  `no answer from the RADIUS server within ${timeout} ms (${attempts} attempts)`,
                ),
              ),
            );
        }, timeout);
      };
      sock.on('message', (msg) => {
        let res: Packet;
        try {
          res = parsePacket(msg);
        } catch {
          return; // stray datagram
        }
        if (res.id !== id) return;
        if (!verifyResponse(res, auth, secret)) {
          this.ctx.logger.warn(
            'RADIUS response failed authentication (wrong shared secret or a forged packet)',
            {
              provider: this.ctx.name,
            },
          );
          return; // keep waiting: a forger must not be able to end the exchange
        }
        done(() => resolve(res));
      });
      sock.on('error', (err) => done(() => reject(err)));
      send();
    });
  }

  async authenticate(username: string, password: string): Promise<AuthIdentity | undefined> {
    if (!username || !password || username.includes('\0') || password.includes('\0'))
      return undefined;
    if (Buffer.byteLength(password) > 128 || Buffer.byteLength(username) > 253) return undefined;
    const secretText = this.ctx.env[this.o.secretEnv];
    if (!secretText)
      throw new Error(
        `the RADIUS shared secret is not set (environment variable ${this.o.secretEnv})`,
      );
    const secret = Buffer.from(secretText, 'utf8');
    const auth = newAuthenticator();
    const id = this.id++ & 0xff;
    const request = accessRequest({
      id,
      authenticator: auth,
      secret,
      username,
      password,
      nasIdentifier: this.o.nasIdentifier ?? `openscada-${hostname()}`.slice(0, 60),
    });
    const res = await this.exchange(request, auth, secret, id);
    if (res.code === CODE.accessChallenge) {
      this.ctx.logger.warn(
        'RADIUS Access-Challenge (two-factor prompts) is not supported: login refused',
        {
          provider: this.ctx.name,
        },
      );
      return undefined;
    }
    if (res.code !== CODE.accessAccept) return undefined;
    const type = GROUP_ATTR[this.o.groupAttribute ?? 'Filter-Id'];
    const groups = res.attributes
      .filter((a) => a.type === type)
      .map((a) => a.value.toString('utf8').replace(/\0+$/, ''))
      .filter(Boolean);
    return { name: username, groups: [...new Set(groups)] };
  }
}
