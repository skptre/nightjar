/*
 * One company can reach the feed under several internal slugs: its own job
 * board ("kira") and a community list ("kira-learning"), or two boards of its
 * own ("bgeinc", "bgeinccampus"). The display name is shared, so watching and
 * company filters match on this key instead of a single slug.
 */
export function companyKey(name: string | null | undefined): string {
  return (name ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
}

/** True when a posting belongs to the company identified by slug and name. */
export function sameCompany(
  company: { slug: string; name: string },
  posting: { company_slug?: string | null; company?: string | null },
): boolean {
  if (posting.company_slug && posting.company_slug === company.slug) return true;
  const key = companyKey(company.name);
  return key.length > 0 && companyKey(posting.company) === key;
}
