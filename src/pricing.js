import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DEFAULT_PATH = fileURLToPath(new URL('../data/prices.json', import.meta.url));

/** Load the versioned price table. Never touches the network. */
export function loadPrices(path = DEFAULT_PATH) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export const round2 = (n) => Math.round(n * 100) / 100;

/** Locate a VM size in the price table. Returns {family, index, entry, ladder} or null. */
export function findVmSize(prices, provider, size) {
  const families = prices.vmFamilies[provider] ?? {};
  for (const [family, ladder] of Object.entries(families)) {
    const index = ladder.findIndex((e) => e.size.toLowerCase() === String(size).toLowerCase());
    if (index >= 0) return { family, index, entry: ladder[index], ladder };
  }
  return null;
}

export function vmMonthly(prices, provider, size) {
  const hit = findVmSize(prices, provider, size);
  return hit ? round2(hit.entry.hourly * prices.hoursPerMonth) : null;
}

/** The next size down in the same family with half the vCPU (or null). */
export function downsize(prices, provider, size) {
  const hit = findVmSize(prices, provider, size);
  if (!hit) return null;
  const target = hit.entry.vcpu / 2;
  const smaller = [...hit.ladder].reverse().find((e) => e.vcpu <= target && e.hourly < hit.entry.hourly);
  return smaller ?? null;
}

export function diskPerGb(prices, provider, sku) {
  return prices.disk[provider]?.[sku] ?? null;
}
