import dgram from 'node:dgram';
import { describe, expect, it } from 'vitest';
import type { DriverContext } from '@openscada/plugin-api';
import {
  BacnetDriver,
  confirmedRequest,
  encodeApp,
  parseAddress,
  parseDatagram,
  parseReadMultipleAck,
  parseReadPropertyAck,
  readMultipleBody,
  readPropertyBody,
  Reader,
  writePropertyBody,
} from '../src/index.js';

const ctx: DriverContext = {
  connectionName: 'bacnet',
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  now: Date.now,
};
const hex = (s: string) => Buffer.from(s.replace(/\s/g, ''), 'hex');

describe('BACnet addresses', () => {
  it('parses short and long forms, properties and priorities', () => {
    expect(parseAddress('AV2')).toMatchObject({
      type: 'analog-value',
      typeId: 2,
      instance: 2,
      propertyId: 85,
    });
    expect(parseAddress('av2')).toMatchObject({ typeId: 2 });
    expect(parseAddress('analog-input,1')).toMatchObject({ typeId: 0, instance: 1 });
    expect(parseAddress('BV3.description')).toMatchObject({ typeId: 5, propertyId: 28 });
    expect(parseAddress('AO5@10')).toMatchObject({ typeId: 1, priority: 10, propertyId: 85 });
    expect(parseAddress('AV2.p117')).toMatchObject({ propertyId: 117 });
    expect(() => parseAddress('XX1')).toThrow(/unknown object type/);
    expect(() => parseAddress('AV2.nope')).toThrow(/unknown property/);
    expect(() => parseAddress('AO5@17')).toThrow(/priority/);
    expect(() => parseAddress('AV4194303')).toThrow(/range/);
    expect(() => parseAddress('')).toThrow();
  });
});

describe('BACnet encoding (Annex F / Clause 20 examples)', () => {
  it('encodes ReadProperty analog-input,1 present-value', () => {
    expect(confirmedRequest(1, 12, readPropertyBody(0, 1, 85)).toString('hex')).toBe(
      '810a0011' + '0104' + '00050' + '10c' + '0c00000001' + '1955',
    );
  });
  it('encodes ReadPropertyMultiple and WriteProperty with priority', () => {
    expect(
      readMultipleBody([{ type: 0, instance: 1, properties: [85, 111] }]).toString('hex'),
    ).toBe('0c00000001' + '1e' + '0955' + '096f' + '1f');
    expect(writePropertyBody(2, 2, 85, { tag: 'real', value: 72 }, 8).toString('hex')).toBe(
      '0c00800002' + '1955' + '3e' + '4442900000' + '3f' + '4908',
    );
  });
  it('encodes primitive values', () => {
    expect(encodeApp({ tag: 'unsigned', value: 300 }).toString('hex')).toBe('220' + '12c');
    expect(encodeApp({ tag: 'signed', value: -2 }).toString('hex')).toBe('31fe');
    expect(encodeApp({ tag: 'enumerated', value: 1 }).toString('hex')).toBe('9101');
    expect(encodeApp({ tag: 'boolean', value: true }).toString('hex')).toBe('11');
    expect(encodeApp({ tag: 'string', value: 'Tank A' }).toString('hex')).toBe(
      '7507' + '00' + Buffer.from('Tank A').toString('hex'),
    );
    expect(encodeApp({ tag: 'null' }).toString('hex')).toBe('00');
  });
  it('decodes values, bit strings and long strings', () => {
    expect(new Reader(hex('44 41 90 00 00')).app()).toEqual({ tag: 'real', value: 18 });
    expect(new Reader(hex('82 04 80')).app()).toEqual({
      tag: 'bits',
      value: [true, false, false, false],
    });
    const long = 'x'.repeat(300);
    const enc = encodeApp({ tag: 'string', value: long });
    expect(new Reader(enc).app()).toEqual({ tag: 'string', value: long });
  });
  it('parses ReadProperty and ReadPropertyMultiple acknowledgements', () => {
    const rp = parseReadPropertyAck(hex('0c00000001 1955 3e 4441900000 3f'));
    expect(rp).toEqual({ property: 85, values: [{ tag: 'real', value: 18 }] });
    const rpm = parseReadMultipleAck(
      hex(
        '0c00000001 1e 2955 4e 4441900000 4f 296f 5e 91 02 91 20 5f 1f'.replace(
          / 5e 91 02 91 20 5f/,
          ' 5e 9102 9120 5f',
        ),
      ),
    );
    expect(rpm[0]?.results[0]).toEqual({ property: 85, values: [{ tag: 'real', value: 18 }] });
    expect(rpm[0]?.results[1]).toEqual({ property: 111, error: { class: 2, code: 32 } });
  });
  it('parses error, reject, abort and ignores broadcasts', () => {
    const wrap = (apdu: string) => hex('810a0000 0100' + apdu);
    expect(
      parseDatagram(wrap('5001 0c 9101 9120'.replace('9101 9120', '9102 911f'))),
    ).toMatchObject({ kind: 'error', errorClass: 2, errorCode: 31 });
    expect(parseDatagram(wrap('6002 09'))).toMatchObject({ kind: 'reject', reason: 9 });
    expect(parseDatagram(wrap('7103 04'))).toMatchObject({ kind: 'abort', invokeId: 3, reason: 4 });
    expect(parseDatagram(hex('810b0000 0120ffff00ff 1008'))).toMatchObject({ kind: 'other' });
    expect(parseDatagram(hex('00'))).toBeUndefined();
  });
});

/** A scripted UDP peer: `handler` gets each request (APDU) and returns raw APDUs to send back. */
function peer(handler: (apdu: Buffer, n: number) => Buffer[]) {
  const sock = dgram.createSocket('udp4');
  let n = 0;
  let count = 0;
  sock.on('message', (m, r) => {
    count++;
    for (const out of handler(m.subarray(6), n++)) {
      const frame = Buffer.concat([hex('810a0000 0100'), out]);
      frame.writeUInt16BE(frame.length, 2);
      sock.send(frame, r.port, r.address);
    }
  });
  return {
    start: () =>
      new Promise<number>((res) => sock.bind(0, '127.0.0.1', () => res(sock.address().port))),
    stop: () => sock.close(),
    count: () => count,
  };
}

/** Request APDU: [0]=0x00, [1]=max apdu, [2]=invoke id, [3]=service, [4..]=body */
const deviceIdAck = (id: number) =>
  hex(
    `30${id.toString(16).padStart(2, '0')}0c 0c020004d2 1 94b 3e c4 02 00 04 d2 3f`.replace(
      /\s/g,
      '',
    ),
  );
const abort = (id: number, reason: number) => Buffer.from([0x71, id, reason]);
const reject = (id: number, reason: number) => Buffer.from([0x60, id, reason]);

/** Answers a ReadPropertyMultiple request: every present-value is the object instance as a REAL. */
function rpmAck(apdu: Buffer): Buffer {
  const r = new Reader(apdu.subarray(4));
  const parts: Buffer[] = [Buffer.from([0x30, apdu[2] as number, 0x0e])];
  while (!r.done) {
    const o = r.ctxObjectId(0);
    r.expectOpen(1);
    const oid = Buffer.alloc(4);
    oid.writeUInt32BE(((o.type << 22) | o.instance) >>> 0);
    parts.push(Buffer.from([0x0c]), oid, Buffer.from([0x1e]));
    while (!r.isClose(1)) {
      const prop = r.ctxUnsigned(0);
      parts.push(Buffer.from([0x29, prop, 0x4e]));
      if (prop === 111) parts.push(hex('82 04 00'));
      else parts.push(encodeApp({ tag: 'real', value: o.instance }));
      parts.push(Buffer.from([0x4f]));
    }
    r.expectClose(1);
    parts.push(Buffer.from([0x1f]));
  }
  return Buffer.concat(parts);
}

describe('BACnet driver against scripted peers', () => {
  const open = async (port: number, extra: Record<string, unknown> = {}) => {
    const d = new BacnetDriver(ctx, {
      host: '127.0.0.1',
      port,
      timeoutMs: 300,
      retries: 0,
      ...extra,
    });
    await d.connect();
    return d;
  };
  const items = Array.from({ length: 5 }, (_, i) => ({
    address: `AI${i + 1}`,
    type: 'float32' as const,
  }));

  it('halves a ReadPropertyMultiple the device aborts for size', async () => {
    const p = peer((apdu) => {
      const id = apdu[2] as number;
      if (apdu[3] === 12) return [deviceIdAck(id)];
      const objects = apdu.subarray(4).filter((b) => b === 0x1e).length;
      return objects > 2 ? [abort(id, 1)] : [rpmAck(apdu)];
    });
    const port = await p.start();
    const d = await open(port);
    const r = await d.read(items);
    expect(r.map((x) => x.value)).toEqual([1, 2, 3, 4, 5]);
    expect(r.every((x) => x.quality === 'good')).toBe(true);
    await d.disconnect();
    p.stop();
  });

  it('falls back to ReadProperty when ReadPropertyMultiple is rejected', async () => {
    const p = peer((apdu) => {
      const id = apdu[2] as number;
      if (apdu[3] === 14) return [reject(id, 9)];
      if (apdu[4] === 0x0c && apdu[5] === 0x02) return [deviceIdAck(id)];
      return [
        hex(
          `30${id.toString(16).padStart(2, '0')}0c 0c00000001 1955 3e 4441900000 3f`.replace(
            /\s/g,
            '',
          ),
        ),
      ];
    });
    const port = await p.start();
    const d = await open(port);
    const r = await d.read([{ address: 'AI1', type: 'float32' }]);
    expect(r[0]).toMatchObject({ value: 18, quality: 'good' });
    expect(d.diagnostics().details).toMatchObject({ readMultiple: false });
    await d.disconnect();
    p.stop();
  });

  it('ignores stray datagrams and wrong invoke ids, and times out when nothing answers', async () => {
    let mute = false;
    const p = peer((apdu) => {
      const id = apdu[2] as number;
      if (mute) return [];
      if (apdu[3] === 12) return [deviceIdAck(id)];
      return [reject((id + 1) & 0xff, 9), hex('0a'), rpmAck(apdu)];
    });
    const port = await p.start();
    const d = await open(port);
    expect((await d.read([{ address: 'AI3', type: 'float32' }]))[0]?.value).toBe(3);
    mute = true;
    await expect(d.read([{ address: 'AI3', type: 'float32' }])).rejects.toThrow(/no reply/);
    await d.disconnect();
    p.stop();
  });

  it('retries a lost request', async () => {
    let first = true;
    const p = peer((apdu) => {
      const id = apdu[2] as number;
      if (apdu[3] === 12) return [deviceIdAck(id)];
      if (first) {
        first = false;
        return [];
      }
      return [rpmAck(apdu)];
    });
    const port = await p.start();
    const d = await open(port, { retries: 1 });
    expect((await d.read([{ address: 'AI3', type: 'float32' }]))[0]?.value).toBe(3);
    await d.disconnect();
    p.stop();
  });
});
