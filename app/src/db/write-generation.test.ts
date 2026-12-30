import { expect, it } from 'vitest';
import { noteWrites, trackWrites, writeGeneration } from './write-generation';

const DETAILS = ['postings_cache.id', 'postings_cache.data', 'postings_cache.description', 'job_details_cache'];

it('reports nothing for a database that does not count writes', () => {
  const db = {};
  noteWrites(db, ['DELETE FROM postings_cache']);
  expect(writeGeneration(db, DETAILS)).toBeUndefined();
});

it('counts only writes that could change the watched tables and columns', () => {
  const db = {};
  trackWrites(db);
  const at = (): number => writeGeneration(db, DETAILS)!;
  expect(at()).toBe(0);
  noteWrites(db, ['SELECT id FROM postings_cache', 'UPDATE applications SET status = ? WHERE posting_id = ?']);
  noteWrites(db, [{ sql: 'UPDATE postings_cache SET closed_at = COALESCE(closed_at, ?) WHERE id = ?', params: ['x', '1'] }]);
  noteWrites(db, ['UPDATE postings_cache SET description_attempted_at = ?, description_error = ? WHERE id = ?']);
  noteWrites(db, [`UPDATE postings_cache SET eligibility = NULL, score = NULL,
        classification_version = NULL WHERE id = ?`]);
  expect(at()).toBe(0);
  noteWrites(db, ['UPDATE postings_cache SET description = ?, description_error = NULL WHERE id = ?']);
  expect(at()).toBe(1);
  noteWrites(db, ['UPDATE postings_cache SET score = (SELECT 1 FROM applications WHERE posting_id = id), data = ? WHERE id = ?']);
  expect(at()).toBe(2);
  noteWrites(db, ['INSERT INTO postings_cache (id, data, synced_at) VALUES (?, ?, ?)']);
  noteWrites(db, ['DELETE FROM job_details_cache WHERE posting_id = ?']);
  noteWrites(db, ['UPDATE postings_cache SET closed_at = NULL WHERE id = ?; DELETE FROM postings_cache']);
  expect(at()).toBe(5);
  expect(writeGeneration(db, ['postings_cache.closed_at', 'applications'])).toBe(6);
});
