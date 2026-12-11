import { TYPE } from './apdu.js';
import type { TagType } from '@openscada/plugin-api';

export type CommandKind = 'sc' | 'dc' | 'na' | 'nb' | 'nc';

export const COMMAND_TYPE: Record<CommandKind, number> = {
  sc: TYPE.C_SC_NA_1,
  dc: TYPE.C_DC_NA_1,
  na: TYPE.C_SE_NA_1,
  nb: TYPE.C_SE_NB_1,
  nc: TYPE.C_SE_NC_1,
};

export interface Iec104Address {
  /** Information object address the value is read from. */
  ioa: number;
  /** Information object address commands are sent to, when it differs from `ioa` (`100>400`). */
  commandIoa?: number;
  /** Common address, when given (`100@2`); otherwise the connection's first one. */
  ca?: number;
  /** Command type used to write this tag, when not the default of its tag type. */
  command?: CommandKind;
}

/**
 * `IOA[@CA][>COMMAND_IOA][:command]`, e.g. `100`, `100@2`, `5000:nc`, `100>400:sc` (read 100, command 400).
 * Commands: `sc` single, `dc` double, `na` normalized set-point, `nb` scaled set-point, `nc` short-float set-point.
 */
export function parseAddress(text: string): Iec104Address {
  const m = /^(\d{1,8})(?:@(\d{1,5}))?(?:>(\d{1,8}))?(?::(sc|dc|na|nb|nc))?$/.exec(text.trim());
  if (!m) {
    throw new Error(
      `invalid IEC 104 address "${text}" (expected IOA[@CA][>COMMAND_IOA][:sc|dc|na|nb|nc], e.g. 100, 100@2, 5000:nc, 100>400:sc)`,
    );
  }
  const ioa = Number(m[1]);
  if (ioa > 0xffffff) throw new Error(`information object address ${ioa} is above 16777215`);
  const out: Iec104Address = { ioa };
  if (m[2] !== undefined) {
    const ca = Number(m[2]);
    if (ca < 1 || ca > 0xfffe) throw new Error(`common address ${ca} must be 1..65534`);
    out.ca = ca;
  }
  if (m[3] !== undefined) {
    const c = Number(m[3]);
    if (c > 0xffffff) throw new Error(`command address ${c} is above 16777215`);
    out.commandIoa = c;
  }
  if (m[4]) out.command = m[4] as CommandKind;
  return out;
}

/** Command used to write a tag of this type when the address does not say. */
export function defaultCommand(type: TagType | undefined): CommandKind {
  if (type === 'bool') return 'sc';
  if (type === 'float32' || type === 'float64') return 'nc';
  return 'nb';
}
