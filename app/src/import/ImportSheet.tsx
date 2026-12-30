import { useEffect, useMemo, useRef, useState } from 'react';
import { Glyph } from '@/components/Icon';
import { DateBox } from '@/components/SavedFields';
import { isDay } from '@/lib/dates';
import { AS_TYPED } from '@/lib/input';
import { useToast } from '@/components/Toast';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import type { PipelineStatus } from '@/outcomes/types';
import { useDatabase } from '@/providers/DatabaseProvider';
import { STAGES, stageOf, TONE_DOT } from '@/views/Pipeline/stages';
import { decodeText, parseCsv } from './csv';
import { parseTrackerJson } from './json';
import {
  applyImport, detectSource, guessMapping, MAX_IMPORT_BYTES, MAX_IMPORT_ROWS, planImport, readRows, SOURCE_NAMES, undoImport, withDates,
  type Field, type ImportPlan, type Mapping, type Source,
} from './tracker-import';

const HOW: [string, string][] = [
  ['Simplify', 'In the Job Tracker, choose Export CSV.'],
  ['Huntr', 'Download your data from settings, unzip it, and pick the jobs file.'],
  ['Teal', 'In the Job Tracker menu, choose Export to CSV.'],
  ['A spreadsheet', 'Save or download it as CSV.'],
];
const COLUMNS: [Field, string][] = [['company', 'Company'], ['title', 'Role'], ['stage', 'Stage'], ['url', 'Link'],
  ['applied', 'Date applied'], ['next', 'Next step'], ['due', 'Next step due'], ['deadline', 'Deadline'], ['location', 'Location'], ['notes', 'Notes']];
const PREVIEW = 5;
const DATES = 10;
const PAGE = 100;
const shortDay = (day: string): string => new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

interface Loaded { name: string; headers: string[]; rows: string[][]; source: Source }

/** Bring a tracker in from Simplify, Huntr, Teal or any spreadsheet: choose a file, check it, add it. */
export function ImportSheet({ open, dropped = null, onClose, onChanged }: { open: boolean; dropped?: File | null; onClose: () => void; onChanged: () => void }): React.ReactNode {
  const { db } = useDatabase();
  const { toast } = useToast();
  const sheetRef = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<Loaded | null>(null);
  const [mapping, setMapping] = useState<Mapping>({});
  const [stages, setStages] = useState<Record<string, PipelineStatus>>({});
  // Dates typed in for ones the file didn't make clear.
  const [supplied, setSupplied] = useState<Record<string, string>>({});
  const [includeArchived, setIncludeArchived] = useState(false);
  const [showColumns, setShowColumns] = useState(false);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [dates, setDates] = useState(DATES);
  // The whole list, to look through before anything is added.
  const [reviewing, setReviewing] = useState(false);
  const [find, setFind] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [left, setLeft] = useState<ReadonlySet<number>>(new Set());
  const close = (): void => { if (!busy) onClose(); };
  useDialogFocus(sheetRef, open, close);
  useEffect(() => {
    if (!open) return;
    setFile(null); setPlan(null); setError('');
    requestAnimationFrame(() => sheetRef.current?.querySelector<HTMLElement>('[data-first]')?.focus({ preventScroll: true }));
  }, [open]);

  const ready = mapping.company !== undefined && mapping.title !== undefined;
  const read = useMemo(() => file && ready ? readRows(file.rows, mapping, { includeArchived, stages }) : null, [file, ready, mapping, includeArchived, stages]);
  useEffect(() => {
    setPlan(null); setLeft(new Set());
    if (!read) return;
    let gone = false;
    planImport(db, read.items).then((next) => { if (!gone) setPlan(next); })
      .catch(() => { if (!gone) setError('Couldn’t compare this file with your tracker. Please try again.'); });
    return () => { gone = true; };
  }, [db, read]);

  const choose = async (chosen: File): Promise<void> => {
    setError('');
    try {
      if (/\.(xlsx?|numbers|ods)$/i.test(chosen.name)) throw new Error('That’s a spreadsheet file. Open it and save a copy as CSV, then choose that.');
      if (/\.zip$/i.test(chosen.name)) throw new Error('That’s a zip file. Open it first, then choose the CSV with your jobs in it.');
      if (chosen.size > MAX_IMPORT_BYTES) throw new Error('That file is too large to be a job tracker.');
      const text = decodeText(new Uint8Array(await chosen.arrayBuffer()));
      const [headers, ...rows] = /\.json$/i.test(chosen.name) ? parseTrackerJson(text) : parseCsv(text);
      if (!headers || !rows.length) throw new Error('There are no rows in that file.');
      if (rows.length > MAX_IMPORT_ROWS) throw new Error(`That file has ${rows.length.toLocaleString('en-US')} rows. Nightjar can bring in ${MAX_IMPORT_ROWS.toLocaleString('en-US')} at a time, so split it into smaller files.`);
      const guess = guessMapping(headers);
      setReviewing(false); setFind(''); setLimit(PAGE); setDates(DATES);
      setMapping(guess); setStages({}); setSupplied({}); setIncludeArchived(false);
      setShowColumns(guess.company === undefined || guess.title === undefined);
      setFile({ name: chosen.name, headers, rows, source: detectSource(headers) });
      requestAnimationFrame(() => sheetRef.current?.querySelector<HTMLElement>('[data-first]')?.focus({ preventScroll: true }));
    } catch (failure) { setFile(null); setError(failure instanceof Error ? failure.message : 'Couldn’t read that file.'); }
  };

  // A file dropped on the window: read it as if chosen. After the reset above, which runs first on opening.
  useEffect(() => { if (open && dropped) void choose(dropped); }, [open, dropped]); // eslint-disable-line react-hooks/exhaustive-deps

  const adding = plan?.add.filter((_, i) => !left.has(i)) ?? [];
  const run = async (): Promise<void> => {
    if (!file || !plan || !adding.length || busy) return;
    setBusy(true); setError('');
    try {
      const receipt = await applyImport(db, { ...plan, add: withDates(adding, supplied) }, file.source);
      onChanged(); onClose();
      toast(`${plural(adding.length, 'application')} added to your tracker`, 'success', { duration: 15000, actions: [{ label: 'Undo', onClick: () => {
        undoImport(db, receipt).then(() => { onChanged(); toast('Import undone'); })
          .catch(() => toast('Couldn’t undo the import. Please try again.', 'error'));
      } }] });
    } catch { setError('Couldn’t add these. Nothing was changed, so you can try again.'); }
    finally { setBusy(false); }
  };

  const unread = adding.flatMap((item) => (item.unread ?? []).map((date) => ({ ...date, item })));
  const blank = unread.filter(({ key }) => !isDay(supplied[key] ?? '')).length;
  const unknown = read?.stages.filter((stage) => !stage.known) ?? [];
  const words = find.trim().toLowerCase().split(/\s+/);
  const listed = withDates(plan?.add ?? [], supplied).map((item, i) => ({ item, i })).filter(({ item }) => { const text = `${item.company} ${item.title}`.toLowerCase(); return words.every((word) => text.includes(word)); });
  const notes = plan && read ? [
    unknown.length + blank > 0 && `${[unknown.length && plural(unknown.length, 'stage'), blank && plural(blank, 'date')].filter(Boolean).join(' and ')} ${unknown.length + blank === 1 ? 'needs' : 'need'} a look below`,
    plan.tracked.length && `${plural(plan.tracked.length, 'is', 'are')} already in your tracker and will stay as ${plan.tracked.length === 1 ? 'it is' : 'they are'}`,
    plan.repeated && `${plural(plan.repeated, 'row')} repeated in the file`,
    read.incomplete && `${plural(read.incomplete, 'row')} without a company or role`,
  ].filter(Boolean) as string[] : [];

  return <div ref={sheetRef} role="dialog" aria-modal="true" aria-labelledby="import-title" className={`sheet form-sheet import-sheet ${open ? 'on' : ''}`} {...(!open ? { inert: true } : {})}>
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
      <h2 id="import-title" className="sheet-title">{file ? 'Check your import' : 'Import a tracker'}</h2>
      <button type="button" className="icb round" onClick={close} aria-label="Close"><Glyph name="close" size={13} /></button>
    </div>
    <p className="sheet-sub">{!file ? 'Bring your applications over in one go. You’ll see everything before it’s added.'
      : file.source === 'other' ? `From ${file.name}` : `${file.name} looks like ${file.source === 'nightjar' ? 'a Nightjar' : `a ${SOURCE_NAMES[file.source]}`} export.`}</p>

    <div className="import-body scroll">
      {!file ? <dl className="import-how">{HOW.map(([name, how]) => <div key={name}><dt>{name}</dt><dd>{how}</dd></div>)}</dl> : <>
        {read && <div className="import-sum" role="status">
          <strong>{plan ? adding.length ? `${plural(adding.length, 'application')} to add` : 'Nothing new to add' : 'Comparing with your tracker…'}</strong>
          {notes.map((note) => <span key={note}>{note}</span>)}
        </div>}
        {unknown.length > 0 && <section className="import-block" aria-label="Stages">
          <h3>What do these stages mean?</h3>
          {unknown.map(({ word, count, status }) => <label key={word}>
            <span>{word} <span className="dim">({count})</span></span>
            <select className="fld sm" value={stages[word] ?? status} onChange={(e) => setStages({ ...stages, [word]: e.target.value as PipelineStatus })}>
              {STAGES.map((stage) => <option key={stage.value} value={stage.value}>{stage.label}</option>)}
            </select>
          </label>)}
        </section>}
        {file && unread.length > 0 && <section className="import-block import-dates" aria-label="Dates">
          <h3>{blank ? `${plural(blank, 'date')} couldn’t be read` : 'Every date is filled in'}</h3>
          {unread.slice(0, dates).map(({ key, column, value, item }) => <label key={key}>
            <span className="import-role"><span>{item.title}, {item.company}</span><span>{file.headers[column]?.trim() || `Column ${String(column + 1)}`} says “{value.length > 40 ? `${value.slice(0, 40)}…` : value}”</span></span>
            <DateBox empty={!supplied[key]}><input className="fld sm" type="date" min="2000-01-01" max="2100-12-31" value={supplied[key] ?? ''} onChange={(e) => setSupplied({ ...supplied, [key]: e.target.value })} /></DateBox>
          </label>)}
          {unread.length > dates && <button type="button" className="link" onClick={() => setDates(unread.length)}><span className="u">Show {(unread.length - dates).toLocaleString('en-US')} more</span></button>}
          {blank > 0 && <p className="dsc">Any you leave empty are added without a date.</p>}
        </section>}
        {read && read.archived > 0 && <label className="import-check">
          <input type="checkbox" checked={includeArchived} onChange={(e) => setIncludeArchived(e.target.checked)} />
          <span>Include {plural(read.archived, 'archived application')}</span>
        </label>}
        {plan && plan.add.length > 0 && <section aria-label="Applications in the file">
          {reviewing && <input className="fld sm import-find" type="search" aria-label="Find an application in the file" placeholder="Find a company or role" {...AS_TYPED} value={find}
            onChange={(e) => { setFind(e.target.value); setLimit(PAGE); }} />}
          <ul className="import-list">
            {listed.slice(0, reviewing ? limit : PREVIEW).map(({ item, i }) => <li key={i} className={left.has(i) ? 'left-off' : ''}>
              <span className="import-role"><span>{item.title}</span><span>{item.company}</span></span>
              <span className="import-stage"><span className="stdot" style={{ background: TONE_DOT[stageOf(item.status).tone] }} />{stageOf(item.status).label}</span>
              <span className="tnum import-date"><span>{item.applied && shortDay(item.applied)}</span>{item.due && <span>Due {shortDay(item.due)}</span>}</span>
              {reviewing && <button type="button" className="txt" aria-label={`${left.has(i) ? 'Add' : 'Leave out'} ${item.title} at ${item.company}`} onClick={() => setLeft((all) => {
                const next = new Set(all); if (!next.delete(i)) next.add(i); return next;
              })}>{left.has(i) ? 'Add' : 'Leave out'}</button>}
            </li>)}
            {reviewing && !listed.length && <li className="dim">No application by that name.</li>}
          </ul>
          {!reviewing ? <button type="button" className="link import-all" onClick={() => setReviewing(true)}><span className="u">{plan.add.length > PREVIEW ? `Look through all ${plan.add.length.toLocaleString('en-US')}` : 'Leave some out'}</span></button>
            : listed.length > limit && <button type="button" className="link import-all" onClick={() => setLimit(limit + PAGE)}><span className="u">Show more</span></button>}
        </section>}
        {showColumns ? <section className="import-block" aria-label="Columns">
          <h3>{ready ? 'Columns' : 'Which columns hold the company and the role?'}</h3>
          {COLUMNS.map(([field, label]) => <label key={field}>
            <span>{label}{(field === 'company' || field === 'title') && <span className="dim"> (needed)</span>}</span>
            <select className="fld sm" value={mapping[field] ?? ''} onChange={(e) => {
              const next = { ...mapping };
              if (e.target.value === '') delete next[field]; else next[field] = Number(e.target.value);
              setMapping(next);
            }}>
              <option value="">Not in this file</option>
              {file.headers.map((header, i) => <option key={i} value={i}>{header.trim() || `Column ${String(i + 1)}`}</option>)}
            </select>
          </label>)}
        </section> : <button type="button" className="link" onClick={() => setShowColumns(true)}><span className="u">Something in the wrong place?</span></button>}
      </>}
      {error && <p role="alert" className="import-error">{error}</p>}
    </div>

    <input ref={input} type="file" accept=".csv,.tsv,.txt,.json,text/csv,application/json" className="sr-only" tabIndex={-1} aria-label="Tracker file" onChange={(event) => {
      const chosen = event.target.files?.[0]; event.target.value = '';
      if (chosen) void choose(chosen);
    }} />
    <div className="sheet-actions">
      <button type="button" className="ghost" disabled={busy} onClick={file ? () => input.current?.click() : close}>{file ? 'Choose another file' : 'Cancel'}</button>
      {file ? <button type="button" data-first className="solid" style={{ height: 42 }} disabled={!adding.length || busy} onClick={() => void run()}>
        {busy ? 'Adding…' : adding.length ? `Add ${adding.length.toLocaleString('en-US')}` : 'Add'}</button>
        : <button type="button" data-first className="solid" style={{ height: 42 }} onClick={() => input.current?.click()}>Choose a file</button>}
    </div>
  </div>;
}
