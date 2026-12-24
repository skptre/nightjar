import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NightjarDB } from '@/db/database';
import { calendarEntries, calendarFile } from './calendar';

describe('calendar file', () => {
  let db: NightjarDB;
  beforeEach(async () => { db = await NightjarDB.createInMemory(); });
  afterEach(async () => { await db.close(); });
  const add = async (id: string, status: string, next: string | null, at: string | null, deadline: string | null): Promise<void> => {
    await db.run('INSERT INTO postings_cache (id,data,synced_at) VALUES (?,?,?)', [id, JSON.stringify({ company: 'Acme, Inc', title: 'SWE Intern', url: 'https://acme.com/1' }), 'x']);
    await db.run('INSERT INTO applications (posting_id,status,next_action,next_action_at,deadline,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', [id, status, next, at, deadline, 'x', 'x']);
  };
  it('holds what is still ahead, and a closing date only until it is sent', async () => {
    await add('a', 'saved', null, '2027-01-05', '2027-01-03');
    await add('b', 'phone', null, '2027-01-04', '2027-01-02');
    await add('c', 'applied', 'Email Sam', '2026-12-01', null);
    await add('d', 'rejected', null, '2027-01-09', null);
    expect((await calendarEntries(db, '2026-12-23')).map((entry) => [entry.uid, entry.day, entry.title])).toEqual([
      ['a-deadline@nightjar', '2027-01-03', 'Last day to apply: Acme, Inc'], ['b-next@nightjar', '2027-01-04', 'Interview: Acme, Inc'], ['a-next@nightjar', '2027-01-05', 'Look at this again: Acme, Inc']]);
  });
  it('writes a file calendars accept', () => {
    const text = calendarFile([{ uid: 'a@nightjar', day: '2026-12-31', title: `Apply: Acme, Inc ${'é'.repeat(60)}`, notes: 'One\nTwo', url: 'https://acme.com/1' }], new Date('2026-12-23T10:00:00Z'));
    expect(text).toContain('DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101');
    expect(text).toContain('DTSTAMP:20261223T100000Z');
    expect(text).toContain('SUMMARY:Apply: Acme\\, Inc');
    expect(text).toContain('DESCRIPTION:One\\nTwo');
    expect(text.split('\r\n').every((line) => new TextEncoder().encode(line).length <= 75)).toBe(true);
    expect(text.endsWith('END:VCALENDAR\r\n')).toBe(true);
  });
});
