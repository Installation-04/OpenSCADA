import type { TagType } from '@openscada/plugin-api';

export type Area = 'DB' | 'M' | 'I' | 'Q';
export type Size = 'X' | 'B' | 'W' | 'D';

export interface S7Address {
  area: Area;
  /** Data block number (0 outside DBs). */
  db: number;
  /** Byte offset. */
  byte: number;
  /** Bit number 0..7 for `X` addresses. */
  bit?: number;
  size: Size;
  /** Maximum length of an S7 STRING (`:string[n]`). */
  stringLen?: number;
}

const DB_RE = /^DB(\d+)\.DB([XBWD])(\d+)(?:\.([0-7]))?(?::string\[(\d+)\])?$/i;
const AREA_RE = /^([MIQ])([XBWD])?(\d+)(?:\.([0-7]))?(?::string\[(\d+)\])?$/i;

/**
 * `DB1.DBX0.0` bit, `DB1.DBB4` byte, `DB1.DBW6` word, `DB1.DBD8` double word (or 8 bytes for
 * int64/float64); `M0.0`, `MB1`, `MW2`, `MD4`; the same for inputs `I` and outputs `Q`.
 * An S7 STRING: `DB1.DBB10:string[20]` (maximum length 20).
 */
export function parseAddress(text: string): S7Address {
  const s = text.trim();
  let m = DB_RE.exec(s);
  let out: S7Address;
  if (m) {
    out = {
      area: 'DB',
      db: Number(m[1]),
      size: (m[2] as string).toUpperCase() as Size,
      byte: Number(m[3]),
      ...(m[4] !== undefined ? { bit: Number(m[4]) } : {}),
      ...(m[5] !== undefined ? { stringLen: Number(m[5]) } : {}),
    };
    if (out.db < 1 || out.db > 65535)
      throw new Error(`S7 address "${text}": DB number out of range`);
  } else {
    m = AREA_RE.exec(s);
    if (!m) throw new Error(`S7 address "${text}": expected DB1.DBX0.0, DB1.DBW4, MD8, I0.1, QB2…`);
    const bit = m[4] !== undefined ? Number(m[4]) : undefined;
    const size =
      ((m[2] as string | undefined)?.toUpperCase() as Size | undefined) ??
      (bit !== undefined ? 'X' : 'B');
    out = {
      area: (m[1] as string).toUpperCase() as Area,
      db: 0,
      size,
      byte: Number(m[3]),
      ...(bit !== undefined ? { bit } : {}),
      ...(m[5] !== undefined ? { stringLen: Number(m[5]) } : {}),
    };
  }
  if (out.size === 'X' && out.bit === undefined)
    throw new Error(`S7 address "${text}": a bit address needs a bit number (e.g. ${text}.0)`);
  if (out.size !== 'X' && out.bit !== undefined)
    throw new Error(`S7 address "${text}": only X (bit) addresses take a bit number`);
  if (out.byte > 0xfffff) throw new Error(`S7 address "${text}": offset out of range`);
  return out;
}

/** Bytes occupied by a value of `type` at this address; throws when the address does not fit the type. */
export function byteLength(a: S7Address, type: TagType, text = ''): number {
  const bad = (why: string) => new Error(`S7 address "${text}" (${type}): ${why}`);
  switch (type) {
    case 'bool':
      if (a.size !== 'X') throw bad('a bool tag needs a bit address (…X0.0, M0.0, I0.1)');
      return 1;
    case 'int16':
    case 'uint16':
      if (a.size !== 'W') throw bad('a 16-bit tag needs a word address (DBW, MW, IW, QW)');
      return 2;
    case 'int32':
    case 'uint32':
    case 'float32':
      if (a.size !== 'D') throw bad('a 32-bit tag needs a double-word address (DBD, MD, ID, QD)');
      return 4;
    case 'int64':
    case 'float64':
      if (a.size !== 'D')
        throw bad('a 64-bit tag uses a double-word address (DBD…) and reads 8 bytes');
      return 8;
    case 'string':
      if (a.size !== 'B' || a.stringLen === undefined)
        throw bad('a string tag needs a byte address with its length, e.g. DB1.DBB10:string[20]');
      if (a.stringLen < 1 || a.stringLen > 254) throw bad('string length must be 1..254');
      return a.stringLen + 2;
  }
}
