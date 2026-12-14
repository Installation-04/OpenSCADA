import { createContext, useContext } from 'react';
import type { AuthMe, Role, ServerInfo } from '@openscada/protocol';

const ORDER: Role[] = ['viewer', 'operator', 'engineer', 'admin'];

export interface Session {
  info: ServerInfo;
  me: AuthMe;
  /** True when the current user has at least `role`. */
  can(role: Role): boolean;
  logout(): Promise<void>;
  /** Re-reads `/auth/me` (after a password change or a role change). */
  refresh(): Promise<void>;
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('Session missing');
  return s;
}

/** Pure helper (also used by tests). */
export function roleAtLeast(role: Role | undefined, min: Role): boolean {
  return role !== undefined && ORDER.indexOf(role) >= ORDER.indexOf(min);
}

/** The user-facing name of a role in the UI language is in i18n (`role_*`). */
export const ROLE_LIST = ORDER;
