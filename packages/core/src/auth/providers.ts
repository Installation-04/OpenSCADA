import type { AuthProviderDef } from '../types.js';
import { ROLES, type Role } from './roles.js';

/**
 * The role an external identity gets: the highest role whose group list matches one of the
 * user's groups (case-insensitive, exact), else `defaultRole`, else none (login refused).
 */
export function mapRole(
  def: Pick<AuthProviderDef, 'roleMap' | 'defaultRole'>,
  groups: string[],
): Role | undefined {
  const have = new Set(groups.map((g) => g.trim().toLowerCase()));
  for (const role of [...ROLES].reverse()) {
    if ((def.roleMap[role] ?? []).some((g) => have.has(g.trim().toLowerCase()))) return role;
  }
  return def.defaultRole;
}
