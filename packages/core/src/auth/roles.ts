/** Roles in increasing order of privilege. */
export const ROLES = ['viewer', 'operator', 'engineer', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const isRole = (v: unknown): v is Role => typeof v === 'string' && ROLES.includes(v as Role);

/** True when `role` is at least as privileged as `min`. */
export function roleAtLeast(role: Role, min: Role): boolean {
  return ROLES.indexOf(role) >= ROLES.indexOf(min);
}

/**
 * What each role may do (documented in docs/en/security.md):
 *  viewer   – read values, alarms, history, screens
 *  operator – + acknowledge alarms, write tags (subject to the tag's `writeRole`)
 *  engineer – + edit screens, read storage/connection diagnostics
 *  admin    – + manage users, read the audit trail
 */
export const MIN_ROLE = {
  read: 'viewer',
  ack: 'operator',
  write: 'operator',
  editScreens: 'engineer',
  diagnostics: 'engineer',
  admin: 'admin',
} as const satisfies Record<string, Role>;
