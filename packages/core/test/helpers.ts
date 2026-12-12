import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Creates a temporary project directory from a { relativePath: content } map. */
export function makeProject(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'openscada-test-'));
  for (const [rel, content] of Object.entries(files)) {
    const f = path.join(dir, rel);
    mkdirSync(path.dirname(f), { recursive: true });
    writeFileSync(f, content);
  }
  return dir;
}

export const BASE_PROJECT = {
  'openscada.yaml': 'schema: openscada/project/v1\nname: Test\n',
  'connections/sim.yaml': 'schema: openscada/connection/v1\nname: sim\ndriver: fake\noptions: {}\n',
};
