import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateInventory } from '../model.js';

export const DEFAULT_FIXTURE_DIR = fileURLToPath(new URL('../../fixtures/', import.meta.url));

/**
 * Fixture provider: reads synthetic inventories from JSON. No network, no
 * credentials. Accepts files or directories.
 */
export function loadFixtures(paths = [DEFAULT_FIXTURE_DIR]) {
  const files = [];
  for (const p of paths) {
    const abs = resolve(p);
    if (statSync(abs).isDirectory()) {
      for (const f of readdirSync(abs).sort()) if (f.endsWith('.json')) files.push(join(abs, f));
    } else files.push(abs);
  }
  if (!files.length) throw new Error('No fixture files found.');
  return files.map((f) => {
    const inv = JSON.parse(readFileSync(f, 'utf8'));
    const errors = validateInventory(inv);
    if (errors.length) throw new Error(`Invalid fixture ${f}:\n  ${errors.slice(0, 5).join('\n  ')}`);
    return inv;
  });
}

export const fixtureProvider = {
  name: 'fixture',
  async collect({ paths } = {}) {
    return loadFixtures(paths);
  },
};
