import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NightjarDB } from '@/db/database';
import { exportApplicationsCSV } from '@/export/export-csv';
import { decodeText, parseCsv } from './csv';
import { applyImport, detectSource, guessMapping, planImport, readDate, readRows, stageFor, undoImport, urlKey, type ImportItem } from './tracker-import';

// The column names and stage words of a real Simplify export.
const SIMPLIFY = `Job Title,Company Name,Job URL,Applied Date,Status,Status Date,Archived,Date Archived,Notes
Software Engineer Intern,Acme Robotics,https://job-boards.greenhouse.io/acme/jobs/4001234007?gh_src=abc,2026-11-01,APPLIED,2026-11-02,No,N/A,N/A
"Backend Intern, Platform","Globex, Inc.",https://globex.wd1.myworkdayjobs.com/en-US/careers/job/Boston/Backend_R-22/apply/applyManually,2026-10-20,REJECTED,2026-11-05,No,N/A,"Said ""next year"""
Data Intern,Initech,https://jobs.lever.co/initech/1c1b4a52-0a4f-4a0e-9d5e-aaaaaaaaaaaa/apply,N/A,SAVED,2026-11-06,No,N/A,N/A
Old Intern,Hooli,https://hooli.com/jobs/77,2025-09-01,SCREEN,2025-09-10,Yes,2025-12-01,N/A`;

let db: NightjarDB;
beforeEach(async () => { db = await NightjarDB.createInMemory(); });
afterEach(async () => { await db.close(); });

const read = (text: string, options = {}): ReturnType<typeof readRows> => {
  const [header, ...rows] = parseCsv(text);
  return readRows(rows, guessMapping(header!), options);
};
const posting = async (id: string, company: string, title: string, url: string, status?: string): Promise<void> => {
  await db.run('INSERT INTO postings_cache (id,data,description,synced_at) VALUES (?,?,?,?)', [id, JSON.stringify({ id, company, title, url }), 'Full text', '2026-12-01']);
  if (status) await db.run('INSERT INTO applications (posting_id,status,notes,created_at,updated_at) VALUES (?,?,?,?,?)', [id, status, 'mine', '2026-12-01', '2026-12-01']);
};
const count = async (table: string): Promise<number> => (await db.queryOne<{ n: number }>(`SELECT COUNT(*) n FROM ${table}`))!.n;

describe('reading a CSV', () => {
  it('handles quotes, line breaks in cells, semicolons, tabs and blank lines', () => {
    expect(parseCsv('a,b\n"x, y","line 1\nline ""2"""\r\n\r\nlast,')).toEqual([['a', 'b'], ['x, y', 'line 1\nline "2"'], ['last', '']]);
    expect(parseCsv('Company;Role\nA,B GmbH;Intern')).toEqual([['Company', 'Role'], ['A,B GmbH', 'Intern']]);
    expect(parseCsv('Company\tRole\nA\tIntern')).toEqual([['Company', 'Role'], ['A', 'Intern']]);
    expect(parseCsv('sep=;\r\na;b')).toEqual([['a', 'b']]);
  });
  it('reads files that are not UTF-8', () => {
    expect(decodeText(new Uint8Array([0x4e, 0x65, 0x73, 0x74, 0x6c, 0xe9]))).toBe('Nestlé');
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x41]))).toBe('A');
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x41, 0x00]))).toBe('A');
  });
});

describe('recognising trackers', () => {
  it.each([
    ['simplify', SIMPLIFY.split('\n')[0]!],
    ['teal', 'Job Position,Company,Max Salary,Location,Status,Date Saved,Deadline,Date Applied,Follow up,Excitement'],
    ['huntr', 'Company,Title,List,URL,Location,Created At,Applied At'],
    ['other', 'Company,Role,Status,Link'],
  ])('%s', (source, header) => {
    const columns = header.split(',');
    expect(detectSource(columns)).toBe(source);
    const mapping = guessMapping(columns);
    expect([mapping.company, mapping.title, mapping.stage].every((at) => at !== undefined)).toBe(true);
  });
  it('prefers the date applied over the date a row was created', () => {
    expect(guessMapping(['Created At', 'Company', 'Title', 'Date Applied'])).toMatchObject({ applied: 3, added: 0 });
  });
  it.each([
    ['Wishlist', 'saved'], ['Bookmarked', 'saved'], ['Applying', 'saved'], ['SAVED', 'saved'], ['Not applied yet', 'saved'],
    ['APPLIED', 'applied'], ['IN_REVIEW', 'applied'], ['SCREEN', 'phone'], ['Interviewing', 'phone'], ['Final Round', 'onsite'], ['On-site', 'onsite'],
    ['Online Assessment', 'oa'], ['Negotiating', 'offer'], ['Accepted', 'offer'], ['Not Selected', 'rejected'], ['Not interested', 'rejected'],
    ['GHOSTED', 'ghosted'], ['Withdrawn', 'ghosted'], ['No Response', 'ghosted'], ['Coffee chats', null], ['', null],
  ])('reads stage "%s" as %s', (word, stage) => { expect(stageFor(word)).toBe(stage); });
});

describe('dates', () => {
  it.each([['2026-11-01', '2026-11-01'], ['2026/3/4', '2026-03-04'], ['3/4/2026', '2026-03-04'], ['11/1/26', '2026-11-01'], ['Nov 1, 2026', '2026-11-01'],
    ['Sunday, November 1st, 2026', '2026-11-01'], ['1 Nov 2026', '2026-11-01'], ['2026-11-01T00:00:00Z', '2026-11-01'], ['2026-11-01 14:05', '2026-11-01'],
    ['2026-02-31', ''], ['soon', ''], ['', '']])('%s', (text, day) => { expect(readDate(text)).toBe(day); });
  it('settles day-first files from one clear date', () => {
    const { items } = read('Company,Role,Date Applied\nA,X,03/04/2026\nB,Y,25/12/2026');
    expect(items.map((item) => item.applied)).toEqual(['2026-04-03', '2026-12-25']);
  });
});

describe('links', () => {
  it('sees one posting through tracking tags, apply pages and embeds', () => {
    const same = (a: string, b: string): void => { expect(urlKey(a)).toBe(urlKey(b)); expect(urlKey(a)).not.toBe(''); };
    same('https://job-boards.greenhouse.io/acme/jobs/4001234007?gh_src=abc', 'https://acme.com/careers?gh_jid=4001234007');
    same('https://jobs.lever.co/x/1c1b4a52-0a4f-4a0e-9d5e-aaaaaaaaaaaa/apply?lever-source=Simplify', 'https://jobs.lever.co/x/1c1b4a52-0a4f-4a0e-9d5e-aaaaaaaaaaaa');
    same('https://g.wd1.myworkdayjobs.com/en-US/careers/job/Boston/B_R-22/apply/applyManually', 'https://g.wd1.myworkdayjobs.com/careers/job/Boston/B_R-22');
    same('https://www.x.com/jobs/12/?utm_source=a', 'https://x.com/jobs/12');
  });
  it('keeps different jobs apart and ignores links that name no job', () => {
    expect(urlKey('https://x.com/jobs?id=1')).not.toBe(urlKey('https://x.com/jobs?id=2'));
    for (const bare of ['https://x.com', 'https://x.com/careers', 'javascript:alert(1)', 'nope']) expect(urlKey(bare)).toBe('');
  });
});

describe('importing', () => {
  it('reads a Simplify export: blanks, quotes, stages, and archived rows only when asked', () => {
    const result = read(SIMPLIFY);
    expect(result).toMatchObject({ archived: 1, incomplete: 0 });
    expect(result.items.map((item) => [item.company, item.status, item.applied, item.added, item.notes])).toEqual([
      ['Acme Robotics', 'applied', '2026-11-01', '2026-11-02', ''],
      ['Globex, Inc.', 'rejected', '2026-10-20', '2026-11-05', 'Said "next year"'],
      ['Initech', 'saved', '', '2026-11-06', ''],
    ]);
    expect(read(SIMPLIFY, { includeArchived: true }).items).toHaveLength(4);
  });

  it('adds new ones, links known postings, and never touches what is already tracked', async () => {
    await posting('feed1', 'Initech', 'Data Intern', 'https://jobs.lever.co/initech/1c1b4a52-0a4f-4a0e-9d5e-aaaaaaaaaaaa');
    await posting('mine', 'Acme Robotics', 'Software Engineer Intern', 'https://acme.com/careers?gh_jid=4001234007', 'offer');
    const plan = await planImport(db, read(SIMPLIFY).items);
    expect(plan).toMatchObject({ linked: 1, repeated: 0 });
    expect(plan.tracked.map((item) => item.company)).toEqual(['Acme Robotics']);
    await applyImport(db, plan, 'simplify');
    expect(await db.queryOne("SELECT status,notes FROM applications WHERE posting_id='mine'")).toEqual({ status: 'offer', notes: 'mine' });
    expect(await db.queryOne("SELECT status FROM applications WHERE posting_id='feed1'")).toEqual({ status: 'saved' });
    expect(await db.queryOne(`SELECT a.status,a.applied_at,a.outcome,json_extract(p.data,'$.source') source FROM applications a JOIN postings_cache p ON p.id=a.posting_id
      WHERE p.id LIKE 'local-%'`)).toEqual({ status: 'rejected', applied_at: '2026-10-20', outcome: 'rejection', source: 'manual' });
    // A second go finds nothing left to do.
    expect((await planImport(db, read(SIMPLIFY).items)).add).toHaveLength(0);
  });

  it('undoes exactly what it added, and hides hidden jobs again', async () => {
    await db.exec('PRAGMA foreign_keys=ON');
    await posting('hid', 'Initech', 'Data Intern', 'https://jobs.lever.co/initech/1c1b4a52-0a4f-4a0e-9d5e-aaaaaaaaaaaa', 'skipped');
    await posting('mine', 'Umbrella', 'Lab Intern', 'https://u.com/jobs/9', 'applied');
    const before = await db.query('SELECT * FROM applications ORDER BY posting_id');
    const receipt = await applyImport(db, await planImport(db, read(SIMPLIFY, { includeArchived: true }).items), 'simplify');
    expect(receipt.postingIds).toHaveLength(4);
    expect(await count('applications')).toBe(5);
    await undoImport(db, receipt);
    expect(await db.query('SELECT * FROM applications ORDER BY posting_id')).toEqual(before);
    expect([await count('postings_cache'), await count('application_outcome_events')]).toEqual([2, 0]);
  });

  it('keeps separate openings, drops repeats, and counts rows with nothing to track', async () => {
    const result = read('Company,Role,Link,Status\nTikTok,SWE Intern,https://t.com/jobs/1,Applied\nTikTok,SWE Intern,https://t.com/jobs/2,Applied\nTikTok,SWE Intern,https://t.com/jobs/1?utm_source=x,Applied\n,Nobody,,\nX,,,');
    const plan = await planImport(db, result.items);
    expect([plan.add.length, plan.repeated, result.incomplete]).toEqual([2, 1, 2]);
  });

  it('asks about stage words it does not know, and uses the answer', () => {
    const text = 'Company,Title,List,Date Applied\nA,X,Coffee chats,\nB,Y,Coffee chats,2026-11-01';
    expect(read(text).stages).toEqual([{ word: 'Coffee chats', count: 2, status: 'saved', known: false }]);
    expect(read(text).items.map((item) => item.status)).toEqual(['saved', 'applied']);
    expect(read(text, { stages: { 'Coffee chats': 'phone' } }).items.map((item) => item.status)).toEqual(['phone', 'phone']);
  });

  it('writes the exact word down when a stage only comes close', () => {
    expect(read('Company,Role,Status\nA,X,Withdrawn').items[0]).toMatchObject({ status: 'ghosted', notes: 'Stage before import: Withdrawn' });
  });

  it('brings its own export back unchanged, into an empty tracker', async () => {
    await posting('p1', 'Café, Inc.', '=SUM(1) Intern', 'https://cafe.com/jobs/1');
    await db.run(`INSERT INTO applications (posting_id,status,applied_at,deadline,notes,next_action,next_action_at,outcome,outcome_at,interview_rounds,outcome_notes,created_at,updated_at)
      VALUES ('p1','onsite','2026-10-02','2026-12-30','Line 1\nLine "2"','-call back','2026-12-28','interview','2026-11-01',3,'went well','2026-10-01T16:00:00.000Z','2026-11-01T16:00:00.000Z')`);
    await posting('p2', 'Hidden Co', 'Intern', 'https://h.com/jobs/2', 'skipped');
    const csv = await exportApplicationsCSV(db);
    expect(csv).not.toContain('Hidden Co');
    expect(detectSource(parseCsv(csv)[0]!)).toBe('nightjar');
    const other = await NightjarDB.createInMemory();
    await applyImport(other, await planImport(other, read(csv).items), 'nightjar');
    const strip = (text: string): string[] => text.split(/,(?=\d{4}-\d\d-\d\d$)/).slice(0, 1);
    expect(strip(await exportApplicationsCSV(other))).toEqual(strip(csv));
    await other.close();
  });

  it('handles thousands of rows within what one database write allows', async () => {
    const rows = Array.from({ length: 3000 }, (_, i) => `Co ${String(i)},Intern,https://c.com/jobs/${String(i)},Rejected,2026-10-01`);
    const items = read(`Company,Role,Link,Status,Date Applied\n${rows.join('\n')}`).items as ImportItem[];
    const receipt = await applyImport(db, await planImport(db, items), 'other');
    expect(await count('applications')).toBe(3000);
    await undoImport(db, receipt);
    expect(await count('postings_cache')).toBe(0);
  });
});
