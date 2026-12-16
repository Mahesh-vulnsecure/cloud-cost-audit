/** Helpers shared by the real collectors. Pure and unit-tested. */

export const GIB = 1024 ** 3;
export const DAY_MS = 86400000;

export async function toArray(iterable) {
  const out = [];
  for await (const x of iterable) out.push(x);
  return out;
}

export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export const daysBetween = (from, to) => Math.max(0, Math.floor((new Date(to).getTime() - new Date(from).getTime()) / DAY_MS));

export const lower = (s) => String(s ?? '').toLowerCase();

/**
 * Records what a collector could not read (permissions, missing APIs) so the
 * report can say so instead of silently under-reporting.
 */
export function makeRecorder(log = () => {}) {
  const skipped = [];
  return {
    skipped,
    async step(name, fn, fallback) {
      try {
        return await fn();
      } catch (err) {
        const message = String(err?.message ?? err).split('\n')[0].slice(0, 200);
        skipped.push({ step: name, reason: message });
        log(`skipped ${name}: ${message}`);
        return fallback;
      }
    },
  };
}

export const tagsFromAws = (tags) => Object.fromEntries((tags ?? []).map((t) => [t.Key, t.Value]));

export const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
