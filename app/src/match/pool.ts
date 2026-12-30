/** The jobs a resume is scored against when there is no list on screen: the ones that suit them. */
import { forYou } from './match';
import type { Profile } from '@/profile/types';
import type { PostingRowData } from '@/views/Feed/PostingRow';

/**
 * For you, best first; without a profile, the newest open jobs of the kinds given (from their
 * major), or simply the newest. At most `most`.
 */
export function poolFor(rows: readonly PostingRowData[], profile: Profile | null, most = 1500, kinds: readonly string[] = []): PostingRowData[] {
  const newest = [...rows].sort((a, b) => b.first_seen_at.localeCompare(a.first_seen_at));
  const list = profile ? forYou(rows, profile).map((m) => m.posting) : kinds.length ? newest.filter((r) => r.category_tags.some((c) => kinds.includes(c))) : newest;
  return list.filter((r) => !r.closed_at).slice(0, most);
}
