import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** RADIUS packet codes (RFC 2865) and the attribute types this client uses. */
export const CODE = {
  accessRequest: 1,
  accessAccept: 2,
  accessReject: 3,
  accessChallenge: 11,
} as const;
export const ATTR = {
  userName: 1,
  userPassword: 2,
  nasIpAddress: 4,
  filterId: 11,
  replyMessage: 18,
  state: 24,
  class: 25,
  nasIdentifier: 32,
  messageAuthenticator: 80,
} as const;

export interface Attribute {
  type: number;
  value: Buffer;
}

export interface Packet {
  code: number;
  id: number;
  authenticator: Buffer;
  attributes: Attribute[];
  /** The raw bytes, for verifying the authenticators. */
  raw: Buffer;
}

const md5 = (...b: Buffer[]) => {
  const h = createHash('md5');
  for (const x of b) h.update(x);
  return h.digest();
};

/** RFC 2865 §5.2: hides a password of up to 128 bytes with the shared secret and the request authenticator. */
export function hidePassword(
  password: Buffer,
  secret: Buffer,
  requestAuthenticator: Buffer,
): Buffer {
  if (password.length === 0 || password.length > 128)
    throw new Error('RADIUS passwords are 1 to 128 bytes');
  const padded = Buffer.alloc(Math.ceil(password.length / 16) * 16);
  password.copy(padded);
  const out = Buffer.alloc(padded.length);
  let prev = requestAuthenticator;
  for (let i = 0; i < padded.length; i += 16) {
    const key = md5(secret, prev);
    for (let j = 0; j < 16; j++) out[i + j] = (padded[i + j] as number) ^ (key[j] as number);
    prev = out.subarray(i, i + 16);
  }
  return out;
}

export function attribute(type: number, value: Buffer | string): Buffer {
  const v = typeof value === 'string' ? Buffer.from(value, 'utf8') : value;
  if (v.length > 253) throw new Error(`RADIUS attribute ${type} is too long`);
  return Buffer.concat([Buffer.from([type, v.length + 2]), v]);
}

/**
 * Builds an Access-Request: User-Name, hidden User-Password, NAS-Identifier and a
 * Message-Authenticator (RFC 3579; sent always, which also protects against BlastRADIUS forgery).
 */
export function accessRequest(o: {
  id: number;
  authenticator: Buffer;
  secret: Buffer;
  username: string;
  password: string;
  nasIdentifier?: string;
}): Buffer {
  const attrs = [
    attribute(ATTR.userName, o.username),
    attribute(
      ATTR.userPassword,
      hidePassword(Buffer.from(o.password, 'utf8'), o.secret, o.authenticator),
    ),
    ...(o.nasIdentifier ? [attribute(ATTR.nasIdentifier, o.nasIdentifier)] : []),
  ];
  const ma = Buffer.concat([Buffer.from([ATTR.messageAuthenticator, 18]), Buffer.alloc(16)]);
  const body = Buffer.concat([...attrs, ma]);
  const head = Buffer.alloc(20);
  head[0] = CODE.accessRequest;
  head[1] = o.id;
  head.writeUInt16BE(20 + body.length, 2);
  o.authenticator.copy(head, 4);
  const pkt = Buffer.concat([head, body]);
  // HMAC-MD5 over the whole packet with the Message-Authenticator zeroed
  createHmac('md5', o.secret)
    .update(pkt)
    .digest()
    .copy(pkt, pkt.length - 16);
  return pkt;
}

export class RadiusError extends Error {}

/** Parses a response datagram (structure only; authenticity is checked by `verifyResponse`). */
export function parsePacket(raw: Buffer): Packet {
  if (raw.length < 20) throw new RadiusError('RADIUS packet too short');
  const len = raw.readUInt16BE(2);
  if (len < 20 || len > 4096 || len > raw.length) throw new RadiusError('bad RADIUS length');
  const attributes: Attribute[] = [];
  for (let p = 20; p < len;) {
    if (p + 2 > len) throw new RadiusError('truncated RADIUS attribute');
    const l = raw[p + 1] as number;
    if (l < 2 || p + l > len) throw new RadiusError('bad RADIUS attribute length');
    attributes.push({ type: raw[p] as number, value: Buffer.from(raw.subarray(p + 2, p + l)) });
    p += l;
  }
  return {
    code: raw[0] as number,
    id: raw[1] as number,
    authenticator: Buffer.from(raw.subarray(4, 20)),
    attributes,
    raw: raw.subarray(0, len),
  };
}

/**
 * Checks that a response answers our request: Response Authenticator = MD5(Code, ID, Length,
 * RequestAuth, Attributes, Secret), and, when the server sent a Message-Authenticator, its HMAC-MD5
 * computed with the request authenticator in place of the response one.
 */
export function verifyResponse(res: Packet, requestAuthenticator: Buffer, secret: Buffer): boolean {
  const head = Buffer.from(res.raw.subarray(0, 4));
  const expected = md5(head, requestAuthenticator, res.raw.subarray(20), secret);
  if (!timingSafeEqual(expected, res.authenticator)) return false;
  // find the Message-Authenticator by walking the attributes (offset needed for zeroing)
  for (let p = 20; p < res.raw.length;) {
    const t = res.raw[p] as number;
    const l = res.raw[p + 1] as number;
    if (t === ATTR.messageAuthenticator) {
      if (l !== 18) return false;
      const copy = Buffer.from(res.raw);
      requestAuthenticator.copy(copy, 4);
      copy.fill(0, p + 2, p + 18);
      const mac = createHmac('md5', secret).update(copy).digest();
      return timingSafeEqual(mac, res.raw.subarray(p + 2, p + 18));
    }
    p += l;
  }
  return true;
}

export const newAuthenticator = (): Buffer => randomBytes(16);
