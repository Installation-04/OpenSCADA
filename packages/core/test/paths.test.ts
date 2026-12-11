import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveProjectPath } from '../src/index.js';

describe('resolveProjectPath', () => {
  const proj = path.resolve('/srv/project');

  it('resolves relative to the project directory by default', () => {
    expect(resolveProjectPath(proj, 'data/openscada.db', {})).toBe(
      path.resolve(proj, 'data/openscada.db'),
    );
  });

  it('moves data/ under OPENSCADA_DATA_DIR when set', () => {
    const env = { OPENSCADA_DATA_DIR: path.resolve('/vol/data') };
    expect(resolveProjectPath(proj, 'data/openscada.db', env)).toBe(
      path.resolve('/vol/data/openscada.db'),
    );
    expect(resolveProjectPath(proj, 'data\\users.json', env)).toBe(
      path.resolve('/vol/data/users.json'),
    );
  });

  it('leaves other relative paths and absolute paths alone', () => {
    const env = { OPENSCADA_DATA_DIR: path.resolve('/vol/data') };
    expect(resolveProjectPath(proj, 'db/x.db', env)).toBe(path.resolve(proj, 'db/x.db'));
    expect(resolveProjectPath(proj, 'database/x.db', env)).toBe(
      path.resolve(proj, 'database/x.db'),
    );
    const abs = path.resolve('/elsewhere/x.db');
    expect(resolveProjectPath(proj, abs, env)).toBe(abs);
  });
});
