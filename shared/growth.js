// The files in `.folio/growth/` (docs/growth.md). Entries are only added, never changed, so two
// programs that write the same file can always be brought together by the ids of the entries.
export const GROWTH_VERSION = 1;
const isEntry = item => item && typeof item === 'object' && !Array.isArray(item) && ['id', 'type', 'time'].every(key => typeof item[key] === 'string' && item[key]);
/** When a text was last seen, in milliseconds. Anything that is no time counts as never, or it would win against every real one. */
export function seenAt(value) { const at = typeof value?.seen?.time === 'string' ? Date.parse(value.seen.time) : NaN; return at < 8e15 ? at : 0; } // A `Date` ends at 8.64e15.
const byTime = (a, b) => a.time < b.time ? -1 : a.time > b.time ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** A value read from a file, or null if it is damaged or from a newer version. Such a file is never replaced. */
export function readGrowth(value) {
  if (value?.version !== GROWTH_VERSION || !Array.isArray(value.entries)) return null;
  return { version: GROWTH_VERSION, seen: value.seen && typeof value.seen === 'object' ? value.seen : {}, entries: value.entries.filter(isEntry) };
}
export function mergeGrowth(a, b) {
  if (!a || !b) return a ?? b;
  const entries = new Map(); for (const item of [...a.entries, ...b.entries]) if (!entries.has(item.id)) entries.set(item.id, item);
  return { version: GROWTH_VERSION, seen: seenAt(b) > seenAt(a) ? b.seen : a.seen, entries: [...entries.values()].sort(byTime) };
}
/** Does `a` hold everything that `b` holds? */
export const holds = (a, b) => { if (!b) return true; if (!a || seenAt(b) > seenAt(a)) return false; const ids = new Set(a.entries.map(item => item.id)); return b.entries.every(item => ids.has(item.id)); };

/** Is it the same text? 53 bits and the length; not for text that somebody could choose to collide. */
export function quickHash(text) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) { const code = text.charCodeAt(i); a = Math.imul(a ^ code, 2654435761); b = Math.imul(b ^ code, 1597334677); }
  a = Math.imul(a ^ a >>> 16, 2246822507) ^ Math.imul(b ^ b >>> 13, 3266489909); b = Math.imul(b ^ b >>> 16, 2246822507) ^ Math.imul(a ^ a >>> 13, 3266489909);
  return `${text.length}:${(4294967296 * (2097151 & b) + (a >>> 0)).toString(36)}`;
}
