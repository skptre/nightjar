/*
 * The feed's scope rules, run on the user's device for hot watch finds.
 *
 * A port of poller/filter.py (student role + US location). Hot watch reads
 * company job boards directly, so it sees every role a company lists; these
 * rules keep it to the same internships the published feed would carry.
 * Keep the two in step when either changes.
 */

const STUDENT_ROLE_PATTERNS: RegExp[] = [
  // Internships and co-ops
  /\bintern(?:ship)?s?\b/i,
  /\bco[\s-]?op\b/i,
  /\bcooperative\s+education\b/i,
  /\bstudent\s+trainee\b/i,
  /\bstudent\s+worker\b/i,
  /\b(?:undergraduate|graduate|student)\s+research\s+assistant\b/i,
  /\b(?:undergraduate|graduate)\s+student\b/i,
  /\bapprentice\b/i,
  // Seasonal program terms
  /\bsummer\s+analyst\b/i,
  /\bwinter\s+analyst\b/i,
  /\bsummer\s+associate\b/i,
  /\bspring\s+week\b/i,
  /\binsight\s+program(?:me)?\b/i,
  // Academic/research terms
  /\bresearch\s+experience\b/i,
  /\b(?:REU)\b/i,
  /\bstudent\s+researcher\b/i,
  /\bresearch\s+intern\b/i,
  /\bundergraduate\s+researcher\b/i,
  /\blab\s+(?:assistant|intern)\b/i,
  // UK/international terms
  /\bindustrial\s+placement\b/i,
  /\byear\s+in\s+industry\b/i,
  /\bsandwich\s+year\b/i,
  /\bwork\s+placement\b/i,
  // Early career terms
  /\bapprenticeship\b/i,
  /\bexternship\b/i,
  /\bgraduate\s+internship\b/i,
  /\bpracticum\b/i,
  // Explicit new-graduate programs
  /\bnew\s+grad(?:uate)?s?\b/i,
  /\brecent\s+grad(?:uate)?s?\b/i,
  /\bgraduate\s+(?:program(?:me)?|trainee)\b/i,
  /\buniversity\s+(?:grad(?:uate)?s?|hires?)\b/i,
  /\bcampus\s+(?:grad(?:uate)?s?|hires?)\b/i,
  /\bfreshers?\b/i,
];

const PLACEHOLDER_TITLE = /\btest\s+(?:job|posting|requisition|req)\b|\bdo\s+not\s+(?:apply|use)\b|\bdummy\b|\bplaceholder\b/i;

/** Jobs that run an internship program rather than being one, and offers only a company's own interns can take. */
const STAFF_TITLE = new RegExp([
  '\\binternship\\s+(?:programs?\\s+)?(?:manager|coordinator|director)\\b',
  '\\bintern\\s+programs?\\s+(?:manager|coordinator|director|lead|specialist)\\b',
  '\\b(?:manager|specialist|coordinator|director|lead|partner)\\b[\\s,:–-]+(?:\\w+\\s+)?intern(?:ship)?s?\\s+(?:experience|skilling|success|&\\s*keep\\s+warm|to\\s+employment)\\b',
  '\\bintern(?:s|ship)?\\s+(?:and|&)\\s+volunteer\\s+(?:supervisor|manager|coordinator|director)\\b',
  '\\bintern\\s+conversion\\b',
].join('|'), 'i');

export function isStudentRole(title: string): boolean {
  if (STAFF_TITLE.test(title)) return false;
  return STUDENT_ROLE_PATTERNS.some((pattern) => pattern.test(title));
}

export function isStudentPosting(title: string, employmentType?: string | null): boolean {
  if (PLACEHOLDER_TITLE.test(title) || STAFF_TITLE.test(title)) return false;
  if (isStudentRole(title)) return true;
  return typeof employmentType === 'string' && /^(?:intern(?:ship)?|co[ -]?op|apprenticeship)$/i.test(employmentType.trim());
}

const US_STATES = [
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY',
  'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND',
  'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY', 'DC',
].sort();

const US_STATE_NAMES = [
  'alabama', 'alaska', 'arizona', 'arkansas', 'california', 'colorado', 'connecticut', 'delaware',
  'florida', 'georgia', 'hawaii', 'idaho', 'illinois', 'indiana', 'iowa', 'kansas', 'kentucky',
  'louisiana', 'maine', 'maryland', 'massachusetts', 'michigan', 'minnesota', 'mississippi', 'missouri',
  'montana', 'nebraska', 'nevada', 'new hampshire', 'new jersey', 'new mexico', 'new york',
  'north carolina', 'north dakota', 'ohio', 'oklahoma', 'oregon', 'pennsylvania', 'rhode island',
  'south carolina', 'south dakota', 'tennessee', 'texas', 'utah', 'vermont', 'virginia', 'washington',
  'west virginia', 'wisconsin', 'wyoming', 'district of columbia',
].sort();

const US_COUNTRY = /\bunited\s+states(?:\s+of\s+america)?\b|\bu\.?s\.?a?\.?\b/i;
const STATE_ABBREV = new RegExp(`(?:,\\s*|\\s+)(${US_STATES.join('|')})\\b`);
const STATE_NAME = new RegExp(`\\b(?:${US_STATE_NAMES.join('|')})\\b`, 'i');
const LEADING_STATE = new RegExp(`^\\s*(${US_STATES.join('|')})\\s+-\\s`);
// Workday writes a country code with no spaces around the dash ("IN-KA-BENGALURU").
const ISO_PREFIX = /^\s*([A-Z]{2})-(?=[A-Za-z0-9])/;

const NON_US_COUNTRY_NAMES = 'canada|mexico|brazil|argentina|chile|colombia|peru'
  + '|united\\s+kingdom|england|scotland|wales|ireland'
  + '|france|germany|netherlands|belgium|switzerland|austria|spain|portugal|italy'
  + '|sweden|norway|denmark|finland|iceland|poland|czech|romania|hungary|greece'
  + '|india|china|japan|south\\s+korea|singapore|hong\\s+kong|taiwan|philippines'
  + '|australia|new\\s+zealand'
  + '|israel|united\\s+arab\\s+emirates|saudi\\s+arabia|qatar|egypt|nigeria|kenya'
  + '|south\\s+africa|turkey|russia|ukraine';
const NON_US_COUNTRY_EXACT = new RegExp(`^(?:${NON_US_COUNTRY_NAMES})$`, 'i');
const NON_US_ABBREV_EXACT = /^(?:UK|MX|AU|NZ|FR|CN|JP|SG|IE|NL|SE|NO|DK|FI|PL|BR|KR)$/;

const FOREIGN_CITIES = new RegExp(
  '\\b(?:bangalore|bengaluru|hyderabad|pune|chennai|mumbai|gurgaon|gurugram|noida|kolkata'
  + '|ahmedabad|madrid|barcelona|amsterdam|munich|tijuana|guadalajara|monterrey|shanghai'
  + '|beijing|shenzhen|tokyo|seoul|taipei|toronto|montreal|montréal|ottawa|tel\\s+aviv|zurich'
  + '|zürich|warsaw|krakow|kraków|bucharest|prague|s[ãa]o\\s+paulo|bogot[áa]|mexico\\s+city)\\b',
  'i',
);

function locationIsUs(location: string): boolean {
  const parts = location.split(/[,;|]/).map((part) => part.trim()).filter(Boolean);
  const last = parts.at(-1) ?? '';
  if (US_COUNTRY.test(location)) return true;
  // SmartRecruiters ends with a lowercase country code: "Madrid, MD, es".
  if (/^[a-z]{2}$/.test(last)) return false;
  const prefix = ISO_PREFIX.exec(location);
  if (prefix) return prefix[1] === 'US';
  if (FOREIGN_CITIES.test(location)) return false;
  if (NON_US_COUNTRY_EXACT.test(last) || NON_US_ABBREV_EXACT.test(last)) return false;
  return LEADING_STATE.test(location) || STATE_ABBREV.test(location) || STATE_NAME.test(location);
}

/** True when at least one of the posting's locations is in the United States. */
export function isUsLocation(location: string, locations: readonly string[] = []): boolean {
  return [...locations, location].some((loc) => Boolean(loc?.trim()) && locationIsUs(loc));
}
