import type { SqlStatement } from './types';

/**
 * Counts writes to the tables a few background passes read, so a pass can tell
 * that nothing it depends on has changed since it last ran and skip a full scan.
 * Every Database implementation reports each write statement here. A database
 * that doesn't (a test double) reports no generation, and callers never skip.
 * Counting more writes than strictly needed is always safe: it only means one
 * more full pass.
 */

const TRACKED = ['postings_cache', 'job_details_cache', 'applications'] as const;
const counters = new WeakMap<object, Map<string, number>>();

/** Start counting writes for this database. */
export function trackWrites(db: object): void {
  if (!counters.has(db)) counters.set(db, new Map());
}

function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

/** What one statement may change: whole tables, or named columns of postings_cache. */
function changedBy(sql: string): string[] {
  const text = sql.trim();
  if (/^select\b/i.test(text)) return [];
  const tables = TRACKED.filter((table) => new RegExp(`\\b${table}\\b`, 'i').test(text));
  if (!tables.length) return [];
  // A plain UPDATE of postings_cache changes only the columns it assigns. Anything
  // harder to read (several statements, another table involved) counts as changing all of them.
  const update = tables.length === 1 && tables[0] === 'postings_cache' && !text.replace(/;\s*$/, '').includes(';')
    ? /^update\s+(?:or\s+\w+\s+)?postings_cache\s+set\s+([\s\S]*?)(?:\swhere\s(?![\s\S]*\swhere\s)[\s\S]*)?$/i.exec(text)
    : null;
  if (!update) return tables;
  const columns = [...update[1]!.matchAll(/\b(\w+)\s*=/g)].map((match) => `postings_cache.${match[1]!.toLowerCase()}`);
  return columns.length ? columns : tables;
}

/** Record that these statements are about to run. */
export function noteWrites(db: object, statements: readonly (string | SqlStatement)[]): void {
  const map = counters.get(db);
  if (!map) return;
  for (const statement of statements) {
    for (const key of changedBy(typeof statement === 'string' ? statement : statement.sql)) bump(map, key);
  }
}

/**
 * How many writes so far could have changed any of these: a table name, or
 * "postings_cache.<column>". Undefined when this database doesn't count writes.
 */
export function writeGeneration(db: object, watched: readonly string[]): number | undefined {
  const map = counters.get(db);
  if (!map) return undefined;
  let total = 0;
  const tables = new Set<string>();
  for (const key of watched) {
    const table = key.split('.')[0]!;
    if (key !== table) total += map.get(key) ?? 0;
    tables.add(table);
  }
  for (const table of tables) total += map.get(table) ?? 0;
  return total;
}
