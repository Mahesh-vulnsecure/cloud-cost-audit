import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function loadVersion() {
  return JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')).version;
}
