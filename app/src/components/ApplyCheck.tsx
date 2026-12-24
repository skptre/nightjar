import { useEffect } from 'react';
import { useDatabase } from '@/providers/DatabaseProvider';
import { answered, noteReturn, useApplyQuestions, type AppliedMaybe } from '@/lib/apply-return';
import { markJobApplied, saveJob } from '@/views/Feed/job-actions';
import { trackerChanged } from '@/views/Feed/feed-store';
import { isTracked } from '@/views/Feed/PostingRow';
import { removeApplication, restoreApplicationStatus, snapshotApplicationStatus } from '@/outcomes/outcome-service';
import { CompanyMark } from './CompanyMark';
import { Glyph } from './Icon';
import { useToast } from './Toast';

/** Asks, once, whether an application was sent after its page was opened. */
export function ApplyCheck(): React.ReactNode {
  const { db } = useDatabase();
  const { toast } = useToast();
  const jobs = useApplyQuestions();
  useEffect(() => {
    const back = (): void => { if (document.visibilityState === 'visible') noteReturn(); };
    back();
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => { window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back); };
  }, []);
  // Already recorded some other way: there is nothing left to ask.
  useEffect(() => {
    let stale = false;
    for (const job of jobs) void db.queryOne<{ status: string }>('SELECT status FROM applications WHERE posting_id = ?', [job.id])
      .then((row) => { if (!stale && row && isTracked(row.status) && row.status !== 'saved') answered(job.id); }).catch(() => undefined);
    return () => { stale = true; };
  }, [db, jobs]);
  if (!jobs.length) return null;

  const applied = async (job: AppliedMaybe): Promise<void> => {
    try {
      const row = await db.queryOne<{ status: string }>('SELECT status FROM applications WHERE posting_id = ?', [job.id]);
      const before = row && isTracked(row.status) ? await snapshotApplicationStatus(db, job.id) : null;
      await markJobApplied(db, job.id);
      answered(job.id);
      trackerChanged({ [job.id]: 'applied' });
      toast(`Applied to ${job.company}`, 'success', { dot: 'var(--st-applied)', duration: 8000, actions: [{ label: 'Undo', onClick: () => {
        void (before ? restoreApplicationStatus(db, before) : removeApplication(db, job.id)).then(() => trackerChanged({ [job.id]: before?.status ?? null }))
          .catch(() => toast('Couldn’t undo that. You can change it in Tracker.', 'error'));
      } }] });
    } catch { toast('Couldn’t save this change. Please try again.', 'error'); }
  };
  const later = async (job: AppliedMaybe): Promise<void> => {
    try { await saveJob(db, job.id); answered(job.id); trackerChanged(); toast(`Saved ${job.company} for later`); }
    catch { toast('Couldn’t save this change. Please try again.', 'error'); }
  };
  return <section className="apply-check" aria-label="Did you apply?">
    <div className="apply-check-head"><h2>Did you apply?</h2>
      <button type="button" className="icb round" aria-label="Don’t ask about these" onClick={() => jobs.forEach((job) => answered(job.id))}><Glyph name="close" size={11} /></button></div>
    {jobs.slice(-4).map((job) => <div key={job.id} className="apply-check-job">
      <CompanyMark name={job.company} />
      <span className="apply-check-name"><span>{job.title}</span><span>{job.company}</span></span>
      <span className="apply-check-acts">
        <button type="button" className="solid sm" onClick={() => void applied(job)} aria-label={`Yes, I applied to ${job.title} at ${job.company}`}>Yes</button>
        <button type="button" className="ghost sm" onClick={() => answered(job.id)} aria-label={`No, I didn’t apply to ${job.title} at ${job.company}`}>No</button>
        <button type="button" className="txt" onClick={() => void later(job)} aria-label={`Save ${job.title} at ${job.company} for later`}>Save for later</button>
      </span>
    </div>)}
  </section>;
}
