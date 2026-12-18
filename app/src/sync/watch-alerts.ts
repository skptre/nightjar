import type { Database } from '@/db/database';
import { readWatchlist } from '@/hooks/useWatchlist';
import { sameCompany } from '@/lib/company-key';
import { notificationsGranted, sendNotice } from './notifications';
import { hotSeenKeys, jobKey } from './hot-watch';

interface AlertPosting {
  company?: string; company_slug?: string;
  source_metadata?: { ats_identity?: { provider?: string; board?: string; job_id?: string } };
}

export async function notifyWatchedJobs(db: Database, ids: string[]): Promise<void> {
  if (localStorage.getItem('nightjar_watch_alerts') !== 'true' || document.visibilityState === 'visible') return;
  try { if (!await notificationsGranted()) return; } catch { return; }
  const watched = readWatchlist();
  if (!watched.length) return;
  let seen: string[] = [];
  try { const value: unknown = JSON.parse(localStorage.getItem('nightjar_watch_alert_seen') ?? '[]');
    if (Array.isArray(value)) seen = value.filter((id): id is string => typeof id === 'string');
  } catch { /* No previous notifications. */ }
  // Jobs hot watch already announced when it found them on the company's board.
  const announced = hotSeenKeys();
  const matching: string[] = [];
  const companies = new Set<string>();
  for (const id of new Set(ids)) {
    if (seen.includes(id)) continue;
    const row = await db.queryOne<{ data: string; closed_at: string | null }>('SELECT data,closed_at FROM postings_cache WHERE id=?', [id]);
    if (!row || row.closed_at) continue;
    try { const data = JSON.parse(row.data) as AlertPosting;
      if (!watched.some(company => sameCompany(company, data))) continue;
      const identity = data.source_metadata?.ats_identity;
      if (identity?.provider && identity.board && identity.job_id
        && announced.has(jobKey(identity.provider, identity.board, identity.job_id))) continue;
      matching.push(id); companies.add(data.company ?? data.company_slug ?? '');
    } catch { /* Malformed postings do not notify. */ }
  }
  if (!matching.length) return;
  try {
    await sendNotice('Nightjar', `${matching.length} new ${matching.length === 1 ? 'role' : 'roles'} at ${[...companies].slice(0, 2).join(' and ')}${companies.size > 2 ? ` + ${companies.size - 2} more companies` : ''}`, 'nightjar-watched-roles');
    localStorage.setItem('nightjar_watch_alert_seen', JSON.stringify([...seen, ...matching].slice(-2000)));
  } catch { /* Notification failure must never fail job collection. */ }
}
