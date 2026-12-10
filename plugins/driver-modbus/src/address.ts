import type { TagType } from '@openscada/plugin-api';
import { BYTE_ORDERS, registerCount, type ByteOrder, FC } from './codec.js';

export type Area = 'coil' | 'discrete' | 'input' | 'holding';

export interface ParsedAddress {
  area: Area;
  /** 0-based protocol address */
  offset: number;
  /** bit inside a register (0 = least significant) for bool tags on registers */
  bit?: number;
  order?: ByteOrder;
}

export const AREA_FC: Record<Area, number> = {
  coil: FC.readCoils,
  discrete: FC.readDiscrete,
  input: FC.readInput,
  holding: FC.readHolding,
};

/**
 * Address syntax:
 *   `holding:100`            0-based protocol address
 *   `holding:100:CDAB`       with a byte/word order override
 *   `holding:100.3`          bit 3 of a register (bool tags)
 *   `coil:5`, `discrete:5`, `input:10`
 *   `40001`, `400001`        classic 1-based notation (0xxxx coil, 1xxxx discrete, 3xxxx input, 4xxxx holding)
 */
export function parseAddress(address: string): ParsedAddress {
  const classic = /^([0134])(\d{4,5})$/.exec(address);
  if (classic) {
    const area = ({ '0': 'coil', '1': 'discrete', '3': 'input', '4': 'holding' } as const)[
      classic[1] as '0' | '1' | '3' | '4'
    ];
    const n = Number(classic[2]);
    if (n < 1 || n > 65536) throw new Error(`Address "${address}" is out of range`);
    return { area, offset: n - 1 };
  }
  const m = /^(coil|discrete|input|holding):(\d+)(?:\.(\d{1,2}))?(?::([A-Za-z]{4}))?$/.exec(
    address,
  );
  if (!m)
    throw new Error(
      `Invalid Modbus address "${address}" (examples: holding:100, input:7:CDAB, coil:5, 40001)`,
    );
  const offset = Number(m[2]);
  if (offset > 65535) throw new Error(`Address "${address}" is out of range (0–65535)`);
  const out: ParsedAddress = { area: m[1] as Area, offset };
  if (m[3] !== undefined) {
    const bit = Number(m[3]);
    if (bit > 15) throw new Error(`Bit index in "${address}" must be 0–15`);
    if (out.area === 'coil' || out.area === 'discrete')
      throw new Error(`"${address}": bit index only applies to registers`);
    out.bit = bit;
  }
  if (m[4] !== undefined) {
    const order = m[4].toUpperCase() as ByteOrder;
    if (!BYTE_ORDERS.includes(order))
      throw new Error(`Unknown byte order "${m[4]}" (use ${BYTE_ORDERS.join(', ')})`);
    out.order = order;
  }
  return out;
}

/** How many protocol units (coils or registers) an item occupies. */
export function span(a: ParsedAddress, type: TagType | undefined): number {
  if (a.area === 'coil' || a.area === 'discrete') {
    if (type && type !== 'bool') throw new Error(`${a.area} items must be bool tags`);
    return 1;
  }
  const t = type ?? 'uint16';
  const n = registerCount(t);
  if (n === undefined) throw new Error(`Type ${t} is not supported by Modbus registers`);
  if (a.bit !== undefined && t !== 'bool') throw new Error('A bit index requires a bool tag');
  return a.bit !== undefined ? 1 : n;
}
