/**
 * BACnet/IP (Annex J) with the confirmed services ReadProperty, ReadPropertyMultiple and WriteProperty.
 * No segmentation, no COV, no discovery: one device addressed by IP.
 */

export const OBJECT_TYPES: Record<string, number> = {
  'analog-input': 0,
  'analog-output': 1,
  'analog-value': 2,
  'binary-input': 3,
  'binary-output': 4,
  'binary-value': 5,
  device: 8,
  'multi-state-input': 13,
  'multi-state-output': 14,
  'multi-state-value': 19,
  accumulator: 23,
  'pulse-converter': 24,
  'characterstring-value': 40,
  'integer-value': 45,
  'large-analog-value': 46,
  'positive-integer-value': 48,
};

const SHORT: Record<string, string> = {
  AI: 'analog-input',
  AO: 'analog-output',
  AV: 'analog-value',
  BI: 'binary-input',
  BO: 'binary-output',
  BV: 'binary-value',
  MSI: 'multi-state-input',
  MSO: 'multi-state-output',
  MSV: 'multi-state-value',
  DEV: 'device',
  ACC: 'accumulator',
  PC: 'pulse-converter',
  CSV: 'characterstring-value',
  IV: 'integer-value',
  LAV: 'large-analog-value',
  PIV: 'positive-integer-value',
};

export const PROPERTIES: Record<string, number> = {
  description: 28,
  'event-state': 36,
  'high-limit': 45,
  'low-limit': 59,
  'object-identifier': 75,
  'object-name': 77,
  'out-of-service': 81,
  'present-value': 85,
  'priority-array': 87,
  reliability: 103,
  'relinquish-default': 104,
  'status-flags': 111,
  units: 117,
};

export const WILDCARD_DEVICE = 4194303;

export interface BacnetAddress {
  type: string;
  typeId: number;
  instance: number;
  property: string;
  propertyId: number;
  /** Write priority 1..16 from `@n`. */
  priority?: number;
}

/**
 * `AV2`, `BV3`, `analog-input,1`, `AV2.description`, `AV2.p117` (property by number), `AO5@10` (write priority).
 */
export function parseAddress(address: string): BacnetAddress {
  const m =
    /^(?:([A-Za-z]{2,3})(\d{1,7})|([a-z-]+),(\d{1,7}))(?:\.([a-z-]+|p\d{1,5}))?(?:@(\d{1,2}))?$/.exec(
      address
        .trim()
        .replace(/^([A-Za-z]{2,3})(\d)/, (_s, a: string, b: string) => a.toUpperCase() + b),
    );
  if (!m)
    throw new Error(
      `invalid BACnet address "${address}" (examples: AV2, BV3, analog-input,1, AV2.description, AO5@10)`,
    );
  const type = m[1] ? SHORT[m[1]] : m[3];
  if (!type) throw new Error(`unknown object type "${m[1]}" in "${address}"`);
  const typeId = OBJECT_TYPES[type];
  if (typeId === undefined) throw new Error(`unknown object type "${type}" in "${address}"`);
  const instance = Number(m[2] ?? m[4]);
  if (instance >= WILDCARD_DEVICE) throw new Error(`instance out of range in "${address}"`);
  const prop = m[5] ?? 'present-value';
  let propertyId: number | undefined;
  if (/^p\d+$/.test(prop)) propertyId = Number(prop.slice(1));
  else propertyId = PROPERTIES[prop];
  if (propertyId === undefined) throw new Error(`unknown property "${prop}" in "${address}"`);
  const priority = m[6] !== undefined ? Number(m[6]) : undefined;
  if (priority !== undefined && (priority < 1 || priority > 16))
    throw new Error(`priority 1..16 expected in "${address}"`);
  return {
    type,
    typeId,
    instance,
    property: prop,
    propertyId,
    ...(priority !== undefined ? { priority } : {}),
  };
}

// ---------------------------------------------------------------- tags

export type AppValue =
  | { tag: 'null' }
  | { tag: 'boolean'; value: boolean }
  | { tag: 'unsigned'; value: number }
  | { tag: 'signed'; value: number }
  | { tag: 'real'; value: number }
  | { tag: 'double'; value: number }
  | { tag: 'octets'; value: Buffer }
  | { tag: 'string'; value: string }
  | { tag: 'bits'; value: boolean[] }
  | { tag: 'enumerated'; value: number }
  | { tag: 'date'; value: string }
  | { tag: 'time'; value: string }
  | { tag: 'object'; type: number; instance: number };

function tagHeader(num: number, ctx: boolean, len: number): Buffer {
  const cls = ctx ? 0x08 : 0x00;
  const n = num < 15 ? num << 4 : 0xf0;
  const head: number[] = [];
  if (len < 5) head.push(n | cls | len);
  else head.push(n | cls | 5);
  if (num >= 15) head.push(num);
  if (len >= 5) {
    if (len < 254) head.push(len);
    else head.push(254, len >> 8, len & 0xff);
  }
  return Buffer.from(head);
}

const unsignedBytes = (v: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(v);
  let i = 0;
  while (i < 3 && b[i] === 0) i++;
  return b.subarray(i);
};

export const ctxUnsigned = (num: number, v: number): Buffer => {
  const b = unsignedBytes(v);
  return Buffer.concat([tagHeader(num, true, b.length), b]);
};
export const ctxObjectId = (num: number, type: number, instance: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(((type << 22) | instance) >>> 0);
  return Buffer.concat([tagHeader(num, true, 4), b]);
};
export const opening = (num: number): Buffer => Buffer.from([(num << 4) | 0x0e]);
export const closing = (num: number): Buffer => Buffer.from([(num << 4) | 0x0f]);

export function encodeApp(v: AppValue): Buffer {
  switch (v.tag) {
    case 'null':
      return Buffer.from([0x00]);
    case 'boolean':
      return Buffer.from([0x10 | (v.value ? 1 : 0)]);
    case 'unsigned': {
      const b = unsignedBytes(v.value);
      return Buffer.concat([tagHeader(2, false, b.length), b]);
    }
    case 'enumerated': {
      const b = unsignedBytes(v.value);
      return Buffer.concat([tagHeader(9, false, b.length), b]);
    }
    case 'signed': {
      let b: Buffer;
      if (v.value >= -128 && v.value <= 127) b = Buffer.from([v.value & 0xff]);
      else if (v.value >= -32768 && v.value <= 32767) {
        b = Buffer.alloc(2);
        b.writeInt16BE(v.value);
      } else if (v.value >= -8388608 && v.value <= 8388607) {
        b = Buffer.alloc(3);
        b.writeIntBE(v.value, 0, 3);
      } else {
        b = Buffer.alloc(4);
        b.writeInt32BE(v.value);
      }
      return Buffer.concat([tagHeader(3, false, b.length), b]);
    }
    case 'real': {
      const b = Buffer.alloc(4);
      b.writeFloatBE(v.value);
      return Buffer.concat([tagHeader(4, false, 4), b]);
    }
    case 'double': {
      const b = Buffer.alloc(8);
      b.writeDoubleBE(v.value);
      return Buffer.concat([tagHeader(5, false, 8), b]);
    }
    case 'string': {
      const b = Buffer.concat([Buffer.from([0]), Buffer.from(v.value, 'utf8')]);
      return Buffer.concat([tagHeader(7, false, b.length), b]);
    }
    case 'octets':
      return Buffer.concat([tagHeader(6, false, v.value.length), v.value]);
    default:
      throw new Error(`cannot encode ${v.tag}`);
  }
}

export class Reader {
  pos = 0;
  constructor(readonly buf: Buffer) {}
  get done(): boolean {
    return this.pos >= this.buf.length;
  }
  peek(): number {
    if (this.done) throw new Error('truncated BACnet message');
    return this.buf[this.pos] as number;
  }
  /** Reads a tag header. For opening/closing tags `len` is 0. */
  tag(): {
    ctx: boolean;
    num: number;
    len: number;
    open: boolean;
    close: boolean;
    boolVal: number;
  } {
    const b = this.peek();
    this.pos++;
    const ctx = (b & 0x08) !== 0;
    let num = b >> 4;
    if (num === 15) num = this.byte();
    const lenCode = b & 0x07;
    if (ctx && lenCode === 6) return { ctx, num, len: 0, open: true, close: false, boolVal: 0 };
    if (ctx && lenCode === 7) return { ctx, num, len: 0, open: false, close: true, boolVal: 0 };
    let len = lenCode;
    if (lenCode === 5) {
      len = this.byte();
      if (len === 254) len = (this.byte() << 8) | this.byte();
      else if (len === 255) throw new Error('unsupported BACnet length');
    }
    return { ctx, num, len, open: false, close: false, boolVal: lenCode };
  }
  byte(): number {
    const v = this.peek();
    this.pos++;
    return v;
  }
  bytes(n: number): Buffer {
    if (this.pos + n > this.buf.length) throw new Error('truncated BACnet message');
    const b = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return b;
  }
  /** Context-tagged unsigned with the expected tag number. */
  ctxUnsigned(num: number): number {
    const t = this.tag();
    if (!t.ctx || t.num !== num) throw new Error(`expected context tag ${num}`);
    return readUnsigned(this.bytes(t.len));
  }
  ctxObjectId(num: number): { type: number; instance: number } {
    const t = this.tag();
    if (!t.ctx || t.num !== num || t.len !== 4) throw new Error(`expected object id [${num}]`);
    const v = this.bytes(4).readUInt32BE(0);
    return { type: v >>> 22, instance: v & 0x3fffff };
  }
  expectOpen(num: number): void {
    const t = this.tag();
    if (!t.open || t.num !== num) throw new Error(`expected opening tag ${num}`);
  }
  expectClose(num: number): void {
    const t = this.tag();
    if (!t.close || t.num !== num) throw new Error(`expected closing tag ${num}`);
  }
  isClose(num: number): boolean {
    const b = this.peek();
    return (b & 0x0f) === 0x0f && b >> 4 === num;
  }
  isOpen(num: number): boolean {
    const b = this.peek();
    return (b & 0x0f) === 0x0e && b >> 4 === num;
  }
  isContext(num: number): boolean {
    const b = this.peek();
    return (b & 0x08) !== 0 && b >> 4 === num && (b & 0x07) < 6;
  }
  /** One application-tagged value. */
  app(): AppValue {
    const t = this.tag();
    if (t.ctx || t.open || t.close) throw new Error('application tag expected');
    if (t.num === 1) return { tag: 'boolean', value: t.boolVal !== 0 };
    const b = this.bytes(t.len);
    switch (t.num) {
      case 0:
        return { tag: 'null' };
      case 2:
        return { tag: 'unsigned', value: readUnsigned(b) };
      case 3:
        return { tag: 'signed', value: b.length === 0 ? 0 : b.readIntBE(0, Math.min(b.length, 6)) };
      case 4:
        if (b.length !== 4) throw new Error('bad REAL length');
        return { tag: 'real', value: b.readFloatBE(0) };
      case 5:
        if (b.length !== 8) throw new Error('bad DOUBLE length');
        return { tag: 'double', value: b.readDoubleBE(0) };
      case 6:
        return { tag: 'octets', value: Buffer.from(b) };
      case 7: {
        const enc = b[0];
        const body = b.subarray(1);
        return {
          tag: 'string',
          value:
            enc === 5 || enc === 4
              ? body.toString('utf16le')
              : enc === 0
                ? body.toString('utf8')
                : body.toString('latin1'),
        };
      }
      case 8: {
        const unused = b[0] ?? 0;
        const bits: boolean[] = [];
        for (let i = 0; i < (b.length - 1) * 8 - unused; i++)
          bits.push((((b[1 + (i >> 3)] as number) >> (7 - (i & 7))) & 1) === 1);
        return { tag: 'bits', value: bits };
      }
      case 9:
        return { tag: 'enumerated', value: readUnsigned(b) };
      case 10:
        return { tag: 'date', value: `${1900 + (b[0] as number)}-${b[1]}-${b[2]}` };
      case 11:
        return { tag: 'time', value: `${b[0]}:${b[1]}:${b[2]}.${b[3]}` };
      case 12: {
        const v = b.readUInt32BE(0);
        return { tag: 'object', type: v >>> 22, instance: v & 0x3fffff };
      }
      default:
        throw new Error(`unsupported application tag ${t.num}`);
    }
  }
  /** Skips a constructed value up to and including its closing tag (the opening tag already read). */
  skipConstructed(num: number): void {
    let depth = 1;
    while (depth > 0) {
      const t = this.tag();
      if (t.open) depth++;
      else if (t.close) {
        depth--;
        if (depth === 0 && t.num !== num) throw new Error('mismatched closing tag');
      } else if (!(!t.ctx && t.num === 1)) this.bytes(t.len);
    }
  }
}

function readUnsigned(b: Buffer): number {
  let v = 0;
  for (const x of b) v = v * 256 + x;
  return v;
}

// ---------------------------------------------------------------- PDUs

export const SVC_READ_PROPERTY = 12;
export const SVC_READ_PROPERTY_MULTIPLE = 14;
export const SVC_WRITE_PROPERTY = 15;

/** Max-APDU 1476 octets, segmentation not accepted. */
const MAX_APDU_CODE = 0x05;

/** BVLC Original-Unicast-NPDU + NPDU (expecting reply) + confirmed request header. */
export function confirmedRequest(invokeId: number, service: number, body: Buffer): Buffer {
  const apdu = Buffer.concat([Buffer.from([0x00, MAX_APDU_CODE, invokeId, service]), body]);
  const npdu = Buffer.concat([Buffer.from([0x01, 0x04]), apdu]);
  const out = Buffer.alloc(4 + npdu.length);
  out[0] = 0x81;
  out[1] = 0x0a;
  out.writeUInt16BE(out.length, 2);
  npdu.copy(out, 4);
  return out;
}

export function readPropertyBody(type: number, instance: number, property: number): Buffer {
  return Buffer.concat([ctxObjectId(0, type, instance), ctxUnsigned(1, property)]);
}

export interface PropertyRef {
  type: number;
  instance: number;
  properties: number[];
}

export function readMultipleBody(objects: PropertyRef[]): Buffer {
  const parts: Buffer[] = [];
  for (const o of objects) {
    parts.push(ctxObjectId(0, o.type, o.instance), opening(1));
    for (const p of o.properties) parts.push(ctxUnsigned(0, p));
    parts.push(closing(1));
  }
  return Buffer.concat(parts);
}

export function writePropertyBody(
  type: number,
  instance: number,
  property: number,
  value: AppValue,
  priority: number | undefined,
): Buffer {
  return Buffer.concat([
    ctxObjectId(0, type, instance),
    ctxUnsigned(1, property),
    opening(3),
    encodeApp(value),
    closing(3),
    ...(priority !== undefined ? [ctxUnsigned(4, priority)] : []),
  ]);
}

export type ApduKind = 'simple-ack' | 'complex-ack' | 'error' | 'reject' | 'abort' | 'other';

export interface Apdu {
  kind: ApduKind;
  invokeId: number;
  service?: number;
  /** complex-ack: the service ACK body; error: class/code; reject/abort: reason. */
  body: Buffer;
  errorClass?: number;
  errorCode?: number;
  reason?: number;
  segmented?: boolean;
}

/** Parses a BACnet/IP datagram holding an APDU; undefined for frames that are not for us (broadcasts, I-Am…). */
export function parseDatagram(buf: Buffer): Apdu | undefined {
  if (buf.length < 6 || buf[0] !== 0x81) return undefined;
  let p = 4;
  if (buf[1] === 0x04)
    p += 6; // Forwarded-NPDU carries the original source address
  else if (buf[1] !== 0x0a && buf[1] !== 0x0b) return undefined;
  if (buf[p] !== 0x01) return undefined;
  const control = buf[p + 1] as number;
  if (control & 0x80) return undefined; // network layer message
  p += 2;
  if (control & 0x20) {
    // DNET, DLEN, DADR
    const dlen = buf[p + 2] as number;
    p += 3 + dlen;
  }
  if (control & 0x08) {
    const slen = buf[p + 2] as number;
    p += 3 + slen;
  }
  if (control & 0x20) p += 1; // hop count
  const t = buf[p] as number;
  const type = t >> 4;
  switch (type) {
    case 2:
      return {
        kind: 'simple-ack',
        invokeId: buf[p + 1] as number,
        service: buf[p + 2] as number,
        body: Buffer.alloc(0),
      };
    case 3: {
      const seg = (t & 0x08) !== 0;
      const off = seg ? p + 5 : p + 3;
      return {
        kind: 'complex-ack',
        invokeId: buf[p + 1] as number,
        service: buf[off - 1] as number,
        body: buf.subarray(off),
        segmented: seg,
      };
    }
    case 5: {
      const r = new Reader(buf.subarray(p + 3));
      try {
        const c = r.app();
        const k = r.app();
        return {
          kind: 'error',
          invokeId: buf[p + 1] as number,
          service: buf[p + 2] as number,
          body: Buffer.alloc(0),
          errorClass: c.tag === 'enumerated' ? c.value : -1,
          errorCode: k.tag === 'enumerated' ? k.value : -1,
        };
      } catch {
        return {
          kind: 'error',
          invokeId: buf[p + 1] as number,
          body: Buffer.alloc(0),
          errorClass: -1,
          errorCode: -1,
        };
      }
    }
    case 6:
      return {
        kind: 'reject',
        invokeId: buf[p + 1] as number,
        body: Buffer.alloc(0),
        reason: buf[p + 2] as number,
      };
    case 7:
      return {
        kind: 'abort',
        invokeId: buf[p + 1] as number,
        body: Buffer.alloc(0),
        reason: buf[p + 2] as number,
      };
    default:
      return { kind: 'other', invokeId: -1, body: Buffer.alloc(0) };
  }
}

export interface PropertyResult {
  property: number;
  values?: AppValue[];
  error?: { class: number; code: number };
}

export interface ObjectResult {
  type: number;
  instance: number;
  results: PropertyResult[];
}

function readValueList(r: Reader, num: number): AppValue[] {
  r.expectOpen(num);
  const values: AppValue[] = [];
  while (!r.isClose(num)) {
    if (r.isOpen(0) || r.isOpen(1) || r.isOpen(2) || r.isOpen(3) || r.isOpen(4)) {
      // a constructed value (priority array, date-time…): not decoded
      const t = r.tag();
      r.skipConstructed(t.num);
      values.push({ tag: 'null' });
    } else values.push(r.app());
  }
  r.expectClose(num);
  return values;
}

export function parseReadPropertyAck(body: Buffer): { property: number; values: AppValue[] } {
  const r = new Reader(body);
  r.ctxObjectId(0);
  const property = r.ctxUnsigned(1);
  if (r.isContext(2)) r.ctxUnsigned(2);
  return { property, values: readValueList(r, 3) };
}

export function parseReadMultipleAck(body: Buffer): ObjectResult[] {
  const r = new Reader(body);
  const out: ObjectResult[] = [];
  while (!r.done) {
    const id = r.ctxObjectId(0);
    r.expectOpen(1);
    const results: PropertyResult[] = [];
    while (!r.isClose(1)) {
      const property = r.ctxUnsigned(2);
      if (r.isContext(3)) r.ctxUnsigned(3);
      if (r.isOpen(4)) {
        results.push({ property, values: readValueList(r, 4) });
      } else if (r.isOpen(5)) {
        r.expectOpen(5);
        const c = r.app();
        const k = r.app();
        r.expectClose(5);
        results.push({
          property,
          error: {
            class: c.tag === 'enumerated' ? c.value : -1,
            code: k.tag === 'enumerated' ? k.value : -1,
          },
        });
      } else throw new Error('bad ReadAccessResult');
    }
    r.expectClose(1);
    out.push({ ...id, results });
  }
  return out;
}

const ERROR_CLASS: Record<number, string> = {
  0: 'device',
  1: 'object',
  2: 'property',
  3: 'resources',
  4: 'security',
  5: 'services',
  6: 'vt',
  7: 'communication',
};
const ERROR_CODE: Record<number, string> = {
  0: 'other',
  2: 'configuration-in-progress',
  9: 'invalid-data-type',
  23: 'operational-problem',
  25: 'optional-functionality-not-supported',
  27: 'read-access-denied',
  31: 'unknown-object',
  32: 'unknown-property',
  37: 'value-out-of-range',
  40: 'write-access-denied',
  42: 'invalid-array-index',
  50: 'property-is-not-an-array',
  59: 'abort-buffer-overflow',
  67: 'service-request-denied',
  68: 'timeout',
};
const ABORT_REASON: Record<number, string> = {
  0: 'other',
  1: 'buffer-overflow',
  2: 'invalid-apdu-in-this-state',
  3: 'preempted-by-higher-priority-task',
  4: 'segmentation-not-supported',
};

export const ABORT_BUFFER_OVERFLOW = 1;
export const ABORT_SEGMENTATION_NOT_SUPPORTED = 4;

export const errorText = (c: number, k: number): string =>
  `BACnet error ${ERROR_CLASS[c] ?? c} / ${ERROR_CODE[k] ?? k}`;
export const abortText = (r: number): string => `BACnet abort: ${ABORT_REASON[r] ?? r}`;

/** The tag (object, property) is at fault: unknown object / property, or a wrong data type. */
export function isAddressError(c: number, k: number): boolean {
  return k === 31 || k === 32 || k === 9 || k === 42 || k === 50;
}

export class BacnetError extends Error {
  constructor(
    message: string,
    readonly errorClass?: number,
    readonly errorCode?: number,
    readonly abortReason?: number,
  ) {
    super(message);
  }
}
