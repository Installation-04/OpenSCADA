import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ConfirmationStore,
  LoginLimiter,
  MemoryAudit,
  SessionStore,
  UserStore,
  auditToCsv,
  checkPasswordPolicy,
  hashPassword,
  roleAtLeast,
  verifyPassword,
} from '../src/index.js';

describe('roles', () => {
  it('orders viewer < operator < engineer < admin', () => {
    expect(roleAtLeast('admin', 'operator')).toBe(true);
    expect(roleAtLeast('operator', 'operator')).toBe(true);
    expect(roleAtLeast('viewer', 'operator')).toBe(false);
    expect(roleAtLeast('engineer', 'admin')).toBe(false);
  });
});

describe('passwords', () => {
  it('hashes with a random salt and verifies', async () => {
    const a = await hashPassword('correct horse battery');
    const b = await hashPassword('correct horse battery');
    expect(a).not.toBe(b);
    expect(a.startsWith('scrypt$')).toBe(true);
    expect(a).not.toContain('correct');
    expect(await verifyPassword('correct horse battery', a)).toBe(true);
    expect(await verifyPassword('correct horse batterz', a)).toBe(false);
    expect(await verifyPassword('', a)).toBe(false);
  });

  it('refuses malformed stored hashes instead of throwing', async () => {
    expect(await verifyPassword('x', '')).toBe(false);
    expect(await verifyPassword('x', 'md5$a$b')).toBe(false);
    expect(await verifyPassword('x', 'scrypt$nope$8$1$AAAA$AAAA')).toBe(false);
  });

  it('enforces the password policy', () => {
    expect(checkPasswordPolicy('short', 'bob')).toMatch(/at least 10/);
    expect(checkPasswordPolicy('x'.repeat(300), 'bob')).toMatch(/at most/);
    expect(checkPasswordPolicy('aaaaaaaaaaaa', 'bob')).toMatch(/repeated/);
    expect(checkPasswordPolicy('my-alice-password', 'alice')).toMatch(/user name/);
    expect(checkPasswordPolicy('a decent passphrase', 'bob')).toBeUndefined();
  });
});

describe('UserStore', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-users-'));
    file = path.join(dir, 'sub', 'users.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('adds, verifies, lists without hashes and stores only hashes on disk', async () => {
    const s = new UserStore(file);
    expect(s.count()).toBe(0);
    const r = await s.add('alice', 'a long enough pass', 'operator');
    expect(r.ok).toBe(true);
    expect(JSON.stringify(s.list())).not.toContain('hash');
    const raw = readFileSync(file, 'utf8');
    expect(raw).not.toContain('a long enough pass');
    expect(raw).toContain('scrypt$');
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(await s.verify('alice', 'a long enough pass')).toMatchObject({
      name: 'alice',
      role: 'operator',
    });
    expect(await s.verify('ALICE', 'a long enough pass')).toBeDefined(); // case-insensitive names
    expect(await s.verify('alice', 'wrong password!!')).toBeUndefined();
    expect(await s.verify('nobody', 'a long enough pass')).toBeUndefined();
  });

  it('rejects bad names, duplicates, weak passwords and unknown roles', async () => {
    const s = new UserStore(file);
    expect((await s.add('../evil', 'a long enough pass', 'admin')).ok).toBe(false);
    expect((await s.add('', 'a long enough pass', 'admin')).ok).toBe(false);
    expect((await s.add('bob', 'short', 'admin')).ok).toBe(false);
    expect((await s.add('bob', 'a long enough pass', 'root' as never)).ok).toBe(false);
    expect((await s.add('bob', 'a long enough pass', 'admin')).ok).toBe(true);
    expect((await s.add('Bob', 'a long enough pass', 'admin')).ok).toBe(false);
  });

  it('changes password, role and disabled state; disabled users cannot log in', async () => {
    const s = new UserStore(file);
    await s.add('root', 'a long enough pass', 'admin');
    await s.add('bob', 'a long enough pass', 'operator');
    expect((await s.setPassword('bob', 'another long pass')).ok).toBe(true);
    expect(await s.verify('bob', 'a long enough pass')).toBeUndefined();
    expect(await s.verify('bob', 'another long pass')).toBeDefined();
    expect((await s.setPassword('bob', 'short')).ok).toBe(false);
    expect(s.setRole('bob', 'engineer').ok).toBe(true);
    expect(s.get('bob')?.role).toBe('engineer');
    expect(s.setDisabled('bob', true).ok).toBe(true);
    expect(await s.verify('bob', 'another long pass')).toBeUndefined();
    expect(s.setDisabled('bob', false).ok).toBe(true);
    expect(await s.verify('bob', 'another long pass')).toBeDefined();
    expect(s.remove('bob').ok).toBe(true);
    expect(s.get('bob')).toBeUndefined();
    expect(s.setRole('ghost', 'admin').ok).toBe(false);
  });

  it('never lets the last enabled administrator be removed, demoted or disabled', async () => {
    const s = new UserStore(file);
    await s.add('root', 'a long enough pass', 'admin');
    expect(s.remove('root').ok).toBe(false);
    expect(s.setRole('root', 'operator').ok).toBe(false);
    expect(s.setDisabled('root', true).ok).toBe(false);
    await s.add('root2', 'a long enough pass', 'admin');
    expect(s.setRole('root', 'operator').ok).toBe(true);
    expect(s.remove('root2').ok).toBe(false); // root2 is now the last admin
  });

  it('picks up changes made on disk by another process (e.g. the CLI)', async () => {
    const a = new UserStore(file);
    await a.add('root', 'a long enough pass', 'admin');
    const b = new UserStore(file); // "the CLI"
    await b.add('carol', 'a long enough pass', 'viewer');
    await new Promise((r) => setTimeout(r, 20));
    expect(a.get('carol')?.role).toBe('viewer');
    expect(await a.verify('carol', 'a long enough pass')).toBeDefined();
  });

  it('ignores corrupt records instead of granting access', async () => {
    const s = new UserStore(file);
    await s.add('root', 'a long enough pass', 'admin');
    const doc = JSON.parse(readFileSync(file, 'utf8')) as { users: Array<Record<string, unknown>> };
    doc.users.push(
      { name: 'evil', role: 'superuser', hash: 'x' },
      { name: 'bad name', role: 'admin', hash: 'x' },
    );
    writeFileSync(file, JSON.stringify(doc));
    await new Promise((r) => setTimeout(r, 20));
    expect(s.list().map((u) => u.name)).toEqual(['root']);
  });
});

describe('SessionStore', () => {
  it('creates opaque tokens, slides the idle timer and enforces the absolute lifetime', () => {
    let now = 1_000_000;
    const s = new SessionStore(60_000, 300_000, () => now);
    const { token, session } = s.create('alice', 'operator', '10.0.0.1');
    expect(token.length).toBeGreaterThanOrEqual(43);
    expect(session.id).not.toBe(token); // only a hash is kept
    now += 50_000;
    expect(s.get(token)?.user).toBe('alice'); // slides
    now += 50_000;
    expect(s.get(token)).toBeDefined();
    now += 61_000; // idle for too long
    expect(s.get(token)).toBeUndefined();

    const t2 = s.create('bob', 'viewer', 'x').token;
    for (let i = 0; i < 7; i++) {
      now += 50_000;
      s.get(t2); // keeps itself alive…
    }
    expect(s.get(t2)).toBeUndefined(); // …but not past the absolute lifetime
    s.close();
  });

  it('rejects unknown tokens and destroys sessions per token and per user', () => {
    const s = new SessionStore(60_000, 300_000);
    expect(s.get(undefined)).toBeUndefined();
    expect(s.get('nope')).toBeUndefined();
    const a1 = s.create('Alice', 'operator', 'x').token;
    const a2 = s.create('alice', 'operator', 'y').token;
    const b = s.create('bob', 'viewer', 'z').token;
    s.destroy(a1);
    expect(s.get(a1)).toBeUndefined();
    expect(s.destroyUser('ALICE')).toBe(1);
    expect(s.get(a2)).toBeUndefined();
    expect(s.get(b)).toBeDefined();
    s.close();
  });
});

describe('LoginLimiter', () => {
  it('locks a (client, user) pair with growing delays, not other users or clients', () => {
    let now = 0;
    const l = new LoginLimiter(() => now);
    for (let i = 0; i < 4; i++) l.failure('1.1.1.1', 'alice');
    expect(l.retryAfterSec('1.1.1.1', 'alice')).toBe(0);
    l.failure('1.1.1.1', 'alice'); // 5th
    expect(l.retryAfterSec('1.1.1.1', 'alice')).toBe(30);
    expect(l.retryAfterSec('1.1.1.1', 'ALICE')).toBe(30);
    expect(l.retryAfterSec('1.1.1.1', 'bob')).toBe(0);
    expect(l.retryAfterSec('2.2.2.2', 'alice')).toBe(0);
    now += 31_000;
    expect(l.retryAfterSec('1.1.1.1', 'alice')).toBe(0);
    l.failure('1.1.1.1', 'alice'); // 6th: 60 s
    expect(l.retryAfterSec('1.1.1.1', 'alice')).toBe(60);
    for (let i = 0; i < 20; i++) {
      now += 61_000 * 20;
      l.failure('1.1.1.1', 'alice');
    }
    expect(l.retryAfterSec('1.1.1.1', 'alice')).toBeLessThanOrEqual(900);
    l.success('1.1.1.1', 'alice');
    expect(l.retryAfterSec('1.1.1.1', 'alice')).toBe(0);
  });

  it('blocks a client address that tries many different users', () => {
    let now = 0;
    const l = new LoginLimiter(() => now);
    for (let i = 0; i < 30; i++) l.failure('9.9.9.9', `user${i}`);
    expect(l.retryAfterSec('9.9.9.9', 'brand-new')).toBeGreaterThan(0);
    expect(l.retryAfterSec('8.8.8.8', 'brand-new')).toBe(0);
    now += 11 * 60_000;
    expect(l.retryAfterSec('9.9.9.9', 'brand-new')).toBe(0);
  });
});

describe('ConfirmationStore', () => {
  it('is single-use, bound to user, tag and value, and expires', () => {
    let now = 0;
    const c = new ConfirmationStore(30_000, () => now);
    const { token } = c.issue('alice', 'Pump/Run', true);
    expect(c.consume(token, 'bob', 'Pump/Run', true)).toBe(false); // wrong user (and consumed)
    const t2 = c.issue('alice', 'Pump/Run', true).token;
    expect(c.consume(t2, 'alice', 'Other', true)).toBe(false);
    const t3 = c.issue('alice', 'Pump/Run', true).token;
    expect(c.consume(t3, 'alice', 'Pump/Run', false)).toBe(false);
    const t4 = c.issue('alice', 'Pump/Run', true).token;
    expect(c.consume(t4, 'alice', 'Pump/Run', true)).toBe(true);
    expect(c.consume(t4, 'alice', 'Pump/Run', true)).toBe(false); // replay
    const t5 = c.issue('alice', 'Pump/Run', 1).token;
    now += 31_000;
    expect(c.consume(t5, 'alice', 'Pump/Run', 1)).toBe(false);
    expect(c.consume('garbage', 'alice', 'Pump/Run', 1)).toBe(false);
  });

  it('bounds the number of outstanding confirmations', () => {
    const c = new ConfirmationStore(30_000, Date.now, 3);
    const first = c.issue('a', 't', 1).token;
    c.issue('a', 't', 2);
    c.issue('a', 't', 3);
    c.issue('a', 't', 4);
    expect(c.consume(first, 'a', 't', 1)).toBe(false);
  });
});

describe('audit', () => {
  it('keeps a bounded newest-first trail and filters', async () => {
    const a = new MemoryAudit(3);
    for (let i = 1; i <= 5; i++)
      await a.append({ time: i, user: i % 2 ? 'alice' : 'bob', action: 'write', ok: true });
    const all = await a.query({});
    expect(all.map((e) => e.time)).toEqual([5, 4, 3]);
    expect(await a.query({ user: 'alice' })).toHaveLength(2);
    expect(await a.prune(5)).toBe(2);
  });

  it('writes CSV that spreadsheets cannot execute', () => {
    const csv = auditToCsv([
      {
        id: 1,
        time: 0,
        user: '=HYPERLINK("http://evil")',
        action: 'login_failed',
        ok: false,
        detail: 'a,b',
      },
    ]);
    expect(csv).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect(csv).toContain('"a,b"');
  });
});
