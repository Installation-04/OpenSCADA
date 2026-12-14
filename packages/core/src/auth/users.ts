import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { checkPasswordPolicy, hashPassword, verifyPassword } from './password.js';
import { isRole, type Role } from './roles.js';

export interface UserRecord {
  name: string;
  role: Role;
  /** scrypt hash, see password.ts */
  hash: string;
  disabled?: boolean;
  created: number;
  passwordChanged: number;
}

/** What may leave the server: never the hash. */
export interface UserInfo {
  name: string;
  role: Role;
  disabled: boolean;
  created: number;
  passwordChanged: number;
}

export const USERNAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,63}$/;

export type UserResult<T = undefined> = { ok: true; value: T } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });

const toInfo = (u: UserRecord): UserInfo => ({
  name: u.name,
  role: u.role,
  disabled: u.disabled === true,
  created: u.created,
  passwordChanged: u.passwordChanged,
});

// Verified against when the user does not exist, so that timing does not reveal valid names.
let dummyHash: Promise<string> | undefined;

/**
 * Local users in a JSON file (kept outside the project's version-controlled files, default
 * `data/users.json`, mode 0600). Passwords are scrypt hashes. The file is re-read when it
 * changes on disk, so `openscada user …` works while the server runs.
 */
export class UserStore {
  private users = new Map<string, UserRecord>();
  private stamp = '';

  constructor(
    readonly file: string,
    private readonly now: () => number = Date.now,
  ) {
    this.sync();
  }

  private key = (name: string) => name.toLowerCase();

  /** Re-reads the file if it changed. */
  private sync(): void {
    if (!existsSync(this.file)) {
      this.users = new Map();
      this.stamp = '';
      return;
    }
    const st = statSync(this.file);
    const stamp = `${st.mtimeMs}:${st.size}`;
    if (stamp === this.stamp) return;
    const doc = JSON.parse(readFileSync(this.file, 'utf8')) as { users?: UserRecord[] };
    this.users = new Map(
      (doc.users ?? [])
        .filter((u) => USERNAME_RE.test(u.name) && isRole(u.role) && typeof u.hash === 'string')
        .map((u) => [this.key(u.name), u]),
    );
    this.stamp = stamp;
  }

  private save(): void {
    mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(
      tmp,
      JSON.stringify({ version: 1, users: [...this.users.values()] }, null, 2) + '\n',
      {
        mode: 0o600,
      },
    );
    renameSync(tmp, this.file);
    try {
      chmodSync(this.file, 0o600);
    } catch {
      /* not supported on every platform */
    }
    const st = statSync(this.file);
    this.stamp = `${st.mtimeMs}:${st.size}`;
  }

  count(): number {
    this.sync();
    return this.users.size;
  }

  list(): UserInfo[] {
    this.sync();
    return [...this.users.values()].map(toInfo).sort((a, b) => a.name.localeCompare(b.name));
  }

  get(name: string): UserInfo | undefined {
    this.sync();
    const u = this.users.get(this.key(name));
    return u ? toInfo(u) : undefined;
  }

  private enabledAdmins(except?: string): number {
    return [...this.users.values()].filter(
      (u) => u.role === 'admin' && !u.disabled && this.key(u.name) !== except,
    ).length;
  }

  async add(name: string, password: string, role: Role): Promise<UserResult<UserInfo>> {
    this.sync();
    if (!USERNAME_RE.test(name))
      return fail('Invalid user name (letters, digits, _ . @ -, at most 64 characters)');
    if (!isRole(role)) return fail('Invalid role');
    if (this.users.has(this.key(name))) return fail('User already exists');
    const bad = checkPasswordPolicy(password, name);
    if (bad) return fail(bad);
    const t = this.now();
    const rec: UserRecord = {
      name,
      role,
      hash: await hashPassword(password),
      created: t,
      passwordChanged: t,
    };
    this.users.set(this.key(name), rec);
    this.save();
    return ok(toInfo(rec));
  }

  async setPassword(name: string, password: string): Promise<UserResult> {
    this.sync();
    const u = this.users.get(this.key(name));
    if (!u) return fail('Unknown user');
    const bad = checkPasswordPolicy(password, u.name);
    if (bad) return fail(bad);
    u.hash = await hashPassword(password);
    u.passwordChanged = this.now();
    this.save();
    return ok(undefined);
  }

  setRole(name: string, role: Role): UserResult {
    this.sync();
    const u = this.users.get(this.key(name));
    if (!u) return fail('Unknown user');
    if (!isRole(role)) return fail('Invalid role');
    if (
      u.role === 'admin' &&
      role !== 'admin' &&
      !u.disabled &&
      this.enabledAdmins(this.key(name)) === 0
    )
      return fail('Cannot demote the last enabled administrator');
    u.role = role;
    this.save();
    return ok(undefined);
  }

  setDisabled(name: string, disabled: boolean): UserResult {
    this.sync();
    const u = this.users.get(this.key(name));
    if (!u) return fail('Unknown user');
    if (disabled && u.role === 'admin' && !u.disabled && this.enabledAdmins(this.key(name)) === 0)
      return fail('Cannot disable the last enabled administrator');
    if (disabled) u.disabled = true;
    else delete u.disabled;
    this.save();
    return ok(undefined);
  }

  remove(name: string): UserResult {
    this.sync();
    const u = this.users.get(this.key(name));
    if (!u) return fail('Unknown user');
    if (u.role === 'admin' && !u.disabled && this.enabledAdmins(this.key(name)) === 0)
      return fail('Cannot remove the last enabled administrator');
    this.users.delete(this.key(name));
    this.save();
    return ok(undefined);
  }

  /** Checks a password. Always spends a hash computation, whether or not the user exists. */
  async verify(name: string, password: string): Promise<UserInfo | undefined> {
    this.sync();
    const u = this.users.get(this.key(name));
    if (!u) {
      dummyHash ??= hashPassword('openscada-dummy-password');
      await verifyPassword(password, await dummyHash);
      return undefined;
    }
    const good = await verifyPassword(password, u.hash);
    return good && !u.disabled ? toInfo(u) : undefined;
  }
}
