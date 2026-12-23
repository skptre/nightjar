/*
 * Every location reads the same way: "City, ST" in the US, "City, Country"
 * elsewhere, "Remote" (or "Remote, TX"). Job boards send anything from a full
 * street address to "US-IA-CEDAR RAPIDS-131 ~ 5450 C Ave NE" or
 * "(USA) WI WAUSAU 02127 WM SUPERCENTER", so this finds the state or country and
 * the city beside it, and drops streets, suites, zips, buildings and site codes.
 * When a board gives no city, it says what is known and never guesses one. Labels
 * that aren't places ("Corporate", "DNP-BoB") come back empty.
 */

const STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut',
  DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois',
  IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
  MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska',
  NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina',
  ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island',
  SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia',
  WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico',
};
const STATE_BY_NAME = new Map(Object.entries(STATES).map(([code, name]) => [name.toLowerCase(), code]));

// Well-known cities that boards often list without a state.
const KNOWN_CITIES = new Map(Object.entries({
  NY: 'New York|New York City|NYC|Brooklyn|Manhattan|Buffalo|Schenectady|Niskayuna', CA: 'San Francisco|SF|Los Angeles|San Diego|San Jose|Palo Alto|Mountain View|Sunnyvale|Santa Clara|Menlo Park|Redwood City|San Mateo|Irvine|Oakland|South San Francisco|El Segundo|Cupertino|Hawthorne|Costa Mesa|Torrance|South SF|San Francisco Bay Area',
  MA: 'Boston', IL: 'Chicago', WA: 'Seattle|Bellevue|Redmond', TX: 'Austin|Dallas|Houston|Fort Worth|San Antonio|Plano', CO: 'Denver|Boulder',
  GA: 'Atlanta', PA: 'Philadelphia|Pittsburgh', FL: 'Miami|Tampa|Orlando', AZ: 'Phoenix|Tempe|Scottsdale|Tucson', MI: 'Detroit|Ann Arbor',
  MN: 'Minneapolis', NC: 'Charlotte|Raleigh|Research Triangle Park', TN: 'Nashville', UT: 'Salt Lake City', NV: 'Las Vegas', IN: 'Indianapolis', MD: 'Baltimore',
  DC: 'Washington DC|Washington D.C.|DC', MO: 'St. Louis', OH: 'Cincinnati|Cleveland', OK: 'Oklahoma City', WI: 'Milwaukee', AR: 'Bentonville',
}).flatMap(([state, cities]) => cities.split('|').map((city) => [city.toLowerCase(), state] as const)));
const CITY_NAMES: Record<string, string> = {
  'new york city': 'New York', nyc: 'New York', manhattan: 'New York', sf: 'San Francisco',
  'south sf': 'South San Francisco', 'san francisco bay area': 'San Francisco',
  'washington dc': 'Washington', 'washington d.c.': 'Washington', dc: 'Washington',
};

const KNOWN_ABROAD = new Map([['london', 'United Kingdom'], ['berlin', 'Germany'], ['toronto', 'Canada']]);

const US = /^(?:united states(?: of america)?|u\.?s\.?a?\.?)$/i;
const COUNTRIES = new Map([
  'Argentina', 'Australia', 'Austria', 'Belgium', 'Brazil', 'Canada', 'Chile', 'China', 'Colombia', 'Costa Rica', 'Czech Republic', 'Czechia',
  'Denmark', 'Egypt', 'England', 'Finland', 'France', 'Germany', 'Greece', 'Hong Kong', 'Hungary', 'Iceland', 'India', 'Indonesia', 'Ireland',
  'Israel', 'Italy', 'Japan', 'Kenya', 'Luxembourg', 'Malaysia', 'Mexico', 'Netherlands', 'New Zealand', 'Nigeria', 'Norway', 'Peru', 'Philippines',
  'Poland', 'Portugal', 'Qatar', 'Romania', 'Saudi Arabia', 'Scotland', 'Serbia', 'Singapore', 'Slovakia', 'South Africa', 'South Korea', 'Spain',
  'Sweden', 'Switzerland', 'Taiwan', 'Thailand', 'Turkey', 'Ukraine', 'United Arab Emirates', 'United Kingdom', 'Vietnam', 'Wales',
].map((name) => [name.toLowerCase(), name]));
for (const [alias, name] of [['uk', 'United Kingdom'], ['the netherlands', 'Netherlands'], ['eu', 'Europe'], ['europe', 'Europe'], ['uae', 'United Arab Emirates'], ['korea', 'South Korea'], ['bra', 'Brazil'], ['can', 'Canada'], ['ind', 'India'], ['gbr', 'United Kingdom'], ['deu', 'Germany'], ['mex', 'Mexico']] as const) COUNTRIES.set(alias, name);
const PROVINCES = new Set(['ON', 'BC', 'QC', 'AB', 'MB', 'NS', 'NB', 'SK']);

const REMOTE = /\b(?:remote|work from home|virtual|anywhere)\b/i;
// Not a city: a street, suite, building or site label, a job label, or a region.
const NOT_CITY = new RegExp('\\d|^(?:hybrid|on-?site|in-?office|more|multiple|various|corporate|interns?|corp|na|n/a|main|north america|americas?|amer|global|field|non-.*)$'
  + '|\\b(?:suite|ste|floor|bldg|building|campus|headquarters|hq|hub|office|offices|site|offsite|plant|warehouse|lab|laboratory|facility|network|corporation|inc|llc|intelligence'
  + '|street|st|road|rd|avenue|ave|blvd|boulevard|drive|dr|lane|ln|parkway|pkwy|highway|hwy|(?<!federal )way|unit|room|plaza|n\\.a|county|province|locations?|states?)\\.?$'
  + '|\\b(?:p\.?o\.? box|technical|innovation|tool shop|front|university of|space|training|medical|health|logistics|business|division|group)\\b|\\bcorporate\\b|^\\w+ bank$(?<!red bank)', 'i');
const STREET = /\b(?:street|st|road|rd|avenue|ave|blvd|boulevard|drive|dr|lane|ln|parkway|pkwy|highway|hwy|way)\b\.?/i;

const isCode = (part: string): boolean => /^[A-Z]{2,5}$/.test(part);

function stateOf(part: string): string | null {
  if (/^[A-Z]{2}$/.test(part) && part in STATES) return part;
  return STATE_BY_NAME.get(part.toLowerCase()) ?? null;
}

function countryOf(part: string): string | null {
  return COUNTRIES.get(part.toLowerCase()) ?? null;
}

/** "FORT DODGE" → "Fort Dodge", "MCKINNEY" → "McKinney"; mixed case is left alone. */
function cityCase(city: string): string {
  const name = CITY_NAMES[city.toLowerCase()] ?? city;
  if (!/[A-Z]{3}/.test(name) && name !== name.toLowerCase()) return name;
  return name.toLowerCase().replace(/(^|[\s'’.-])(\p{L})/gu, (_m, gap: string, letter: string) => gap + letter.toUpperCase())
    .replace(/\bMc(\p{L})/gu, (_m, letter: string) => `Mc${letter.toUpperCase()}`).replace(/\b(Of|And|The)\b/g, (word) => word.toLowerCase());
}

function cityAt(parts: readonly string[], index: number): string | null {
  const part = parts[index]?.replace(/ (?:office|hub|(?<!bay )area|metro|hq)$/i, '').replace(/^[A-Z]{2,5} (?=[A-Z][a-z])/, '');
  if (!part || US.test(part) || countryOf(part) || isCode(part) || NOT_CITY.test(part) || REMOTE.test(part)) return null;
  return cityCase(part);
}

/** A city written in the same breath as its street: "175 W. Jackson Blvd Chicago", "Seattle 400 Dexter". */
function cityInAddress(part: string | undefined): string | null {
  if (!part || !/\d/.test(part)) return null;
  const street = STREET.exec(part);
  const before = /^\D*/.exec(part)![0], after = part.slice(part.search(/\D*$/));
  const tries = street ? [part.slice(street.index + street[0].length), after, before] : [before, after];
  for (const text of tries) { const city = cityAt([text.trim()], 0); if (city && city.length > 2) return city; }
  return null;
}

const regionNames = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(['en'], { type: 'region' }) : null;
function countryName(code: string): string | null {
  try { const name = regionNames?.of(code.toUpperCase()); return name && name !== code.toUpperCase() ? name : null; } catch { return null; }
}

function usPlace(city: string | null, state: string): string {
  return city ? `${city}, ${state}` : STATES[state]!;
}

function parse(raw: string): string {
  let text = raw.replace(/[\u200b-\u200f\ufeff]/g, '').replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const remote = REMOTE.test(text);

  // Walmart: "(USA) WI WAUSAU 02127 WM SUPERCENTER", "(USA) Hula Building Bentonville AR Home Office"
  const store = /^(?:\((?:USA|US)\)|US(?= [A-Z]{2} [A-Z]+ \d)) (.+)$/.exec(text);
  if (store) {
    const body = store[1]!.replace(/ Home Office$/i, '');
    const numbered = /^([A-Z]{2}) (.+?) \d{3,}/.exec(body);
    if (numbered && numbered[1]! in STATES) return usPlace(cityCase(numbered[2]!), numbered[1]!);
    const named = /^(.*)\b([A-Z]{2})\b ?([A-Z][A-Za-z .']*)?$/.exec(body);
    if (named && named[2]! in STATES) {
      const city = named[3]?.trim() || named[1]!.trim().split(' ').at(-1);
      return usPlace(city ? cityCase(city) : null, named[2]!);
    }
  }
  // Site codes: "US-IA-CEDAR RAPIDS-131 ~ 5450 C Ave NE ~ BLDG 131", "IN-KA-Bengaluru"
  text = text.split(' ~ ')[0]!;
  const coded = /^([A-Z]{2})-([A-Z]{2})-(.+?)(?:-[A-Z]*\d\w*)?$/.exec(text);
  if (coded) {
    if (coded[1] === 'US' && coded[2]! in STATES) return usPlace(cityCase(coded[3]!), coded[2]!);
    const country = countryName(coded[1]!);
    if (country) return `${cityCase(coded[3]!)}, ${country}`;
  }

  // "USA-MI-Ann Arbor-KLA", "USA HI Schofield", "USA_NC_Holly Springs_161 Tradition Trail"
  const labelled = /^USA[-_ ]([A-Z]{2})[-_ ]([A-Za-z][A-Za-z .'’]+?)(?:\s*[-_].*)?$/.exec(text);
  if (labelled && labelled[1]! in STATES) {
    const city = cityAt([labelled[2]!.trim()], 0);
    if (city) return usPlace(city, labelled[1]!);
  }

  // "United States-California-Palo Alto", "USA-RESEARCH TRIANGLE PARK", "Melville_NY", "United States > Madison : 1 Exact Lane"
  text = text.replace(/^(United States|USA|US)-(?=[A-Z][A-Za-z ]{2,})/, '$1, ').replace(/^((?:United States|USA|US), [A-Z][a-z]+(?: [A-Z][a-z]+)*)-/, '$1, ')
    .replace(/_(?=[A-Z])/g, ', ').replace(/ [>:] /g, ', ');

  // "East Brunswick (NJ233)" hides the state in a branch code; other asides are dropped.
  const branch = /\(([A-Z]{2})\d+\)/.exec(text)?.[1];
  const aside = /\(([^)]*)\)/.exec(text)?.[1] ?? '';
  text = text.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  const parts = text.split(/\s*,\s*|\s+-\s*|\s*-\s+|\/|\s+in\s+(?=[A-Z])/).flatMap((piece) => {
    // Zip codes, and a country or state written without a comma: "CA USA", "USA NJ", "Plano TX 75024".
    let part = piece.replace(/\b\d{5}(?:-\d{4})?$/, '').trim();
    if (!US.test(part)) part = part.replace(/^(?:USA|US) (?=[A-Z]{2}$)/, '').replace(/ (?:USA|US|United States)$/, '').trim();
    const joined = /^(.*[a-z].*) ([A-Z]{2})$/.exec(part);
    return joined && joined[2]! in STATES ? [joined[1]!, joined[2]!] : part ? [part] : [];
  });
  const siteCode = branch ?? /^([A-Z]{2})\d+$/.exec(text)?.[1];
  if (siteCode && siteCode in STATES) parts.push(siteCode);

  // SmartRecruiters ends with a lowercase country code: "Madrid, MD, es".
  const last = parts.at(-1) ?? '';
  const lowercase = parts.length > 1 && /^[a-z]{2}$/.test(last) && last !== 'us' ? countryName(last) : null;
  const province = parts.some((part) => PROVINCES.has(part)) ? 'Canada' : null;
  // A US town can share a country's name ("Peru, IN"), so a country only counts in the first or last place.
  const inUs = parts.some((part) => US.test(part));
  const country = lowercase ?? (inUs ? null : countryOf(last) ?? (parts.length > 1 && !stateOf(last) ? countryOf(parts[0]!) : null) ?? province);
  if (country) {
    if (remote) return `Remote, ${country}`;
    const city = parts.findIndex((_part, i) => cityAt(parts, i) !== null);
    return city >= 0 ? `${cityAt(parts, city)!}, ${country}` : country;
  }

  // The last state named is the real one ("Virginia, MN"). Its city is usually just before it, or after it when the
  // board writes the state first ("US, MA, Wilmington").
  let stateOnly: string | null = null;
  for (let i = parts.length - 1; i >= 0; i--) {
    const state = stateOf(parts[i]!);
    if (!state) continue;
    // "Peru, IN": a town can share a country's name.
    const namesake = /^[A-Z]{2}$/.test(parts[i]!) && countryOf(parts[i - 1] ?? '') ? cityCase(parts[i - 1]!) : null;
    const city = cityAt(parts, i - 1) ?? namesake ?? (US.test(parts[i - 1] ?? '') ? cityAt(parts, i - 2) : null) ?? cityAt(parts, i + 1) ?? cityInAddress(parts[i - 1]);
    if (city && !(parts.length === 2 && i === 0 && remote)) return usPlace(city, state);
    stateOnly ??= state;
  }
  const named = parts.filter((part) => !US.test(part));
  if (stateOnly && named.length === 1 && KNOWN_CITIES.has(named[0]!.toLowerCase()) && !remote) return usPlace(cityCase(named[0]!), stateOnly);
  if (remote) return stateOnly ? `Remote, ${stateOnly}` : 'Remote';
  if (stateOnly) return STATES[stateOnly]!;

  const places = parts.map((_part, i) => cityAt(parts, i)).filter((city): city is string => city !== null);
  const city = places.find((place) => KNOWN_CITIES.has(place.toLowerCase())) ?? (inUs ? places.at(-1) : places[0]);
  if (city && !(parts.length === 1 && /^[A-Z]{2,}-\w+$/.test(text))) {
    const state = KNOWN_CITIES.get(city.toLowerCase()), abroad = inUs ? undefined : KNOWN_ABROAD.get(city.toLowerCase());
    return state ? usPlace(city, state) : abroad ? `${city}, ${abroad}` : city;
  }
  // "DC02-01-Washington DC-1100 New York Ave NW": a known city inside a site label.
  for (const [name, state] of KNOWN_CITIES) {
    const at = name.length > 4 ? text.toLowerCase().indexOf(name) : -1;
    if (at >= 0 && !STREET.test(text.slice(at + name.length, at + name.length + 6))) return usPlace(cityCase(name), state);
  }
  const mentioned = [...STATE_BY_NAME].find(([name]) => text.toLowerCase().endsWith(name) || text.toLowerCase().includes(`${name} `));
  if (mentioned) return STATES[mentioned[1]]!;
  return US.test(aside) || inUs ? 'United States' : '';
}

// The feed repeats a few thousand distinct strings across every row, filter and render.
const cache = new Map<string, string>();

/** One location as "City, ST", "City, Country" or "Remote"; empty when the text isn't a place. */
export function formatLocation(value: string): string {
  let formatted = cache.get(value);
  if (formatted === undefined) { formatted = parse(value); cache.set(value, formatted); }
  return formatted;
}

export function postingLocations(locations: readonly string[], fallback?: string | null): string[] {
  const listed = placesIn(locations);
  // Boards sometimes list only an internal code ("DNP-BoB") beside a location that reads fine.
  return listed.length || !fallback ? listed : placesIn([fallback]);
}

function placesIn(source: readonly string[]): string[] {
  const unique = new Set<string>();
  const result: string[] = [];
  // Some boards pack several places into one field: "Atlanta, GA; Jackson, MS", "Alameda, CA, Albuquerque, NM".
  for (const location of source.flatMap((value) => value.replace(/(, ?[A-Z]{2})(?:,| &| and) (?=[A-Z][a-z][^,;]*, ?[A-Z]{2}\b)/g, '$1; ').split(/\s*[;|]\s*|\s+\/\s+|\s+or\s+/))) {
    const formatted = formatLocation(location);
    if (formatted && !unique.has(formatted.toLocaleLowerCase())) {
      unique.add(formatted.toLocaleLowerCase());
      result.push(formatted);
    }
  }
  // "United States" adds nothing next to a real place.
  return result.length > 1 ? result.filter((place) => place !== 'United States') : result;
}

export function locationSummary(locations: readonly string[], fallback?: string | null): string {
  const all = postingLocations(locations, fallback);
  if (all.length === 0) return 'Not listed';
  return all.length === 1 ? all[0]! : `${all[0]!} +${String(all.length - 1)}`;
}

/** Whether a typed place matches, by city, "TX" or "Texas", or the board's own wording. */
export function locationMatches(query: string, locations: readonly string[], fallback?: string | null): boolean {
  const wanted = query.trim().toLocaleLowerCase();
  if (!wanted) return true;
  return postingLocations(locations, fallback).some((place) => {
    const state = /, ([A-Z]{2})$/.exec(place)?.[1];
    return place.toLocaleLowerCase().includes(wanted) || place === STATES[wanted.toUpperCase()]
      || Boolean(state && `${place.slice(0, -2)}${STATES[state] ?? state}`.toLocaleLowerCase().includes(wanted));
  }) || [...locations, fallback ?? ''].some((raw) => raw.toLocaleLowerCase().includes(wanted));
}
