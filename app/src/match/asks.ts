/*
 * What a posting asks of the person, line by line: every requirement, marked as
 * required or preferred, plus the lines that are about eligibility (degree, dates,
 * visa, place, hours) and the ones nobody can show on a resume (team player, passion).
 *
 * The rules started as the data collector's (poller/highlights/requirements.py) and were
 * then checked by hand against ~350 real postings across fields (version 3). Everything
 * here is plain text rules: no network, no model, so it runs on thousands of postings.
 */

/** Goes up whenever the reading below changes, so asks kept from an older reading are read again. */
export const ASKS_VERSION = 3;
export type AskKind = 'must' | 'nice' | 'gate' | 'soft';
export interface Ask { text: string; kind: AskKind }

const AP = `(?:'|’)?`;
/** Headings that open the list of what is required. */
const REQ_H = new RegExp(String.raw`\b(?:requirements?|qualifications?|what you${AP}ll (?:need|bring)|(?:what|who) (?:we${AP}re|we are) (?:looking for|seeking)|(?:we are|we${AP}re|is) (?:looking for|seeking)|looking for|who you are|you(?:${AP}ll)? (?:have|bring|need)|what you (?:bring|need|have)|need to (?:succeed|have)|must[- ]haves?|must (?:be|have)|skills(?: and| &)? (?:experience|qualifications)|about you|your (?:background|skills|experience)|ideal candidate|you (?:are|might be)|we${AP}re excited about you|excited to meet|what it takes|knowledge,? skills|education|^experience$|(?:required|relevant|prior) experience|minimum|basic|required|you should have|what we look for|the candidate|candidate profile|what we (?:require|need|value)|what (?:you need|makes you)|your toolkit|tech stack|attributes|valued qualities|qualities (?:that|we)|great candidates?|who we look for|what you (?:already )?have|our person if|right (?:job|role) for you if|good fit|a fit\b|knowledge|competenc\w+|skills|you should|criteria|to be successful|eligib\w+|experience)\b`, 'i');
const PREF_H = /\b(?:prefer(?:red|ably)?|nice[- ]to[- ]haves?|bonus(?: points| qualifications)?|plus(?:es)?|desir(?:ed|able)|ideally|ideal qualifications|stand out|sets? you apart|strong candidates may have|highly qualified|it(?:'|’)?s a plus|good to have|additional (?:qualifications|skills)|would be great|extra credit|even better|not required|love to see|would love|helpful)\b/i;
const END_H = new RegExp(String.raw`\b(?:responsibilit\w*|duties|what you${AP}ll (?:do|gain|learn|get|experience|find)|you${AP}ll (?:gain|get|receive|learn|experience)|in it for you|benefits?|compensation|pay|salary|wage|rate|total rewards|perks|what (?:we|you) (?:offer|get|receive|gain)|we offer|why (?:join|work|us|intern)|^why\b|^about\b(?! you)|^our\b(?! (?:ideal|perfect|requirements|qualifications))|^join\b|^life (?:at|@)|our (?:values|culture|mission)|core values|success drivers|level competencies|durable skills|what success looks like|commitment to you|equal|eeo|diversity|inclusion|how to apply|to apply|apply\b|application|submission|interview|recruit\w*|privacy|disclaimer|notices?|polic(?:y|ies)|statement|accommodation|locations?|based at|logistics|additional (?:information|details|job details)|job (?:details|information|type|level|number|segmentation|schedule|family|code)|other information|physical|working conditions|work (?:environment|location|period|shift|schedule)|during (?:your|the) internship|you will|the process|program (?:details|overview|highlights|description|timeline|dates|duration|benefits)|internship experience(?! related| in| with)|internship (?:details|term|dates|location|program)|experience will|you can expect|to expect|expect from you|day in the life|projects you may|example projects|real projects|potential [\w ]*projects|team overviews?|areas of focus|positions are open|in the press|great place to work|set you up for success|should know|will contribute|fair chance|los angeles|for candidates|for applicants|key dates|considerations|travel|relocation|schedule|clearance (?:type|status|level)|posting)\b`, 'i');
const PREF_INLINE = /\b(?:preferred|preffered|prefer|preferably|a plus|is a plus|nice to have|bonus|ideally|ideal|desired|desirable|advantage(?:ous)?|not required|helpful|beneficial|strongly preferred|an? (?:strong )?asset|would be (?:nice|great))\b/i;
/** Kept for anyone who used it: the old opening words of a quality. */
export const FILLER = /^(?:strong|excellent|good|great|outstanding|exceptional|effective|clear)?\s*(?:verbal|written|oral|interpersonal|communication|organi[sz]ational|time[- ]management|problem[- ]solving|analytical|collaboration|teamwork|attention to detail|detail[- ]oriented|work ethic|self[- ]starter|team player|leadership)/i;
/** Who may apply at all: school, dates, papers, place, hours. */
const ELIGIBILITY = /\b(?:currently (?:enrolled|pursuing|studying|attending)|pursu(?:e|es|ing) (?:a|an|your|or (?:hold|completed))|enrolled (?:in|as|full|part)|enrollment in|degree in|degree (?:in|program|candidate|student|seeking)|major(?:ing|s)? in|majors?\b(?! (?:project|projects|part|role|contributor|impact|initiative))|graduat\w+|class of|GPA|grade point|citizen\w*|green card|permanent resident|US person|clearance|visa (?:sponsorship|status|holders?|requirements?|support)|(?:work|student|employment|H-?1B|F-?1|OPT) visas?|visas\b|immigration|sponsor(?:ed|ship)?\b(?!s)|authori[sz]\w+ to work|work authori\w+|eligible (?:to|for) (?:work|employment|access|obtain|hire)|legally (?:eligible|authori\w+)|intent to return|return(?:ing)? to (?:school|your degree|the degree|university|their studies|the university)|export[- ]control\w*|export regulations|ITAR|years? of (?:age|old)|18 years|age (?:of )?18|18 or older|\(18\+\)|relocat\w+|availab\w+|full[- ]time (?:for|during)|must be able to (?:work|commit|start)|commit to|start date|weeks?\b|semesters?|quarters? (?:of|remaining)|driver(?:'|’)?s licen[sc]e|valid licen[sc]e|current college student|bachelor(?:'|’)?s|bachelors\b|master(?:'|’)?s|associate(?:'|’)?s degree|doctoral|ph\.?\s?d\b|MBA\b|high school|GED\b|(?:in the process of|working towards?) (?:obtaining|earning|a|an|your)|student (?:in|of|studying)|students? (?:enrolled|pursuing|working)|pursu(?:e|ing) studies|on-?site|in[- ](?:office|person)\b|hybrid (?:schedule|work)|(?:work|working|report) (?:from|in|at) (?:our|the|a|its) [\w ,]{0,40}?(?:office|headquarters|HQ|facility|site|lab)\b|(?<!-)(?:live|living|located|based|reside) (?:in|near|within)\b|local candidates|commut\w+|(?:own|reliable) transportation|(?:extended|flexible|overtime|evening|weekend|irregular) (?:hours|shifts?)|weekends?\b|travel\b|(?:junior|senior|sophomore|freshman|first[- ]year|second[- ]year|third[- ]year|final[- ]year)\b[\w ]{0,20}?(?:standing|year|students?)\b|rising (?:junior|senior|sophomore)|completed (?:at least |a minimum of )?(?:the )?(?:\w+ )?(?:years?|semesters?|quarters?|sophomore|junior|freshman)\b|dissertation|service member|active[- ]duty|separation (?:from|or retirement)|no more than \d+ years?|in the province|educational requirements|NDAA|security access|climb|stand for (?:extended|long)|in the United States\b|(?:BS|MS|BA|BSc|MSc|MBA|PhD)(?: (?:or|and|\/) (?:BS|MS|MA|MSc|PhD))? (?:candidate|student|degree|program)\b|final year|entering (?:the|their) (?:final|senior|junior) year|internship period)/i;
/** "Willing to work from Tukwila": a place, so it has to be read with case. */
const PLACE = /\b(?:[Ww]illing(?:ness)?|[Aa]ble|[Aa]bility) to (?:work|relocate|be) (?:from|at|out of|near) (?!Linux|Windows|Python|Excel|C\b)[A-Z][a-z]+/;
const BULLET = /^(?:[-•*▪·◦‣●○■□➢►o]|l(?= [A-Z])|\d{1,2}[.)])\s+(.+)$/;
const CONCRETE = /\b(?:experience|knowledge|proficien\w*|familiar\w*|understanding|coursework|background|skills? (?:in|with)|ability to (?:use|read|write|design|program|build|analy)|certifi\w+|license|portfolio|hands[- ]on|projects?)\b/i;
/** What makes a line a skill someone can show, not a trait. */
const HARD = /\b(?:experience|knowledge (?:of|in)|proficien\w*|familiar\w*|course ?work|courses?|classes|certifi\w+|licen[sc]\w+|portfolio|hands[- ]on|background in|understanding of|fluen\w+|programming|software|coding|scripting|SQL|Python|Excel|PowerPoint|Microsoft|MATLAB|CAD|Linux|statistic\w*|modell?ing|data (?:analysis|sets?|structures)|datasets|research|laboratory|lab|schematics?|drawings?|writing|grammar|specifications|datasheets?|analy[sz]e data|trade-?offs|participation|member of|clubs?|competitions?|internships?|co-?ops?|rocketry|Formula SAE)\b/i;
/** Traits nobody can show on a page. */
const SOFT_ASK = /\b(?:(?:communication|communicate|communicator|communicating)\w{0,2}\b(?! (?:channels?|systems?|protocols?|theory|networks?|engineering|interfaces?|buses|standards?))|comfortable (?:working|in|with ambiguity)|cross[- ]functional(?! (?:tools|software|platforms))|interpersonal|team(?:work| player| environment| member|mate|-oriented| setting|s)?|collaborat\w+(?! tools| software| platforms)|cooperativ\w+|work(?:ing)? (?:independently|autonomously|well|effectively)|self[- ]?(?:starter|motivat\w+|direct\w+|driven|learner)|motivated|initiative|ownership|proactive|adapt\w*|flexib\w+|learning agility|professionalism|integrity|ethic\w*|attitude|mindset|coachable|judg(?:e)?ment|curio\w+|inquisitive|enthusias\w+|passion\w*|eager\w*|willing\w*|interest(?:ed)? in|desire|attention to detail|detail[- ]oriented|organi[sz]\w+|prioriti\w+|time[- ]management|multi[- ]?task\w*|multiple (?:tasks|priorities|projects|assignments|workstreams|deadlines|responsibilities)|deadlines|listening|discretion|confidential\w*|trustworth\w+|dependab\w+|reliable|humble|resilien\w+|high standards|bias for action|fast[- ]paced|dynamic\b|ambigu\w+|problem[- ]solv\w+|analytical|critical thinking|creativ\w+|innovative|energy\b|high[- ]energy|leadership|values|accountab\w+|resourceful\w*|thrive|learn quickly|quick learn\w*|ability to learn|growth|positive|driven|hungry|grit|integrity)\b/i;
const SOFT = /\battention to detail|\bdetail[- ]oriented|\bwillingness to learn|\bteam player\b|\bpatien(?:ce|t)\b|\blove of\b|\bgenuine\b/i;
const JUNK = /:$|^[A-Z][\w.&-]*(?: [A-Z][\w.&-]*){0,3},\s*[A-Z]{2}$|\b(?:pay zone|(?:signing|sign-on|annual|performance|cash) bonus|bonus (?:eligible|plan|pay)|salary|wage|benefits?|PTO|401|relocation)\b|\b(?:background check|you will be|you(?:'|’)?ll be|given the opportunity|hands[- ]on access|desire to|we(?:'|’)?re)\b|^(?:get|depending)\b|\b(?:roadmaps?|afraid|hustle|rockstar|ninja|vibe)\b|\b(?:offers? of employment|employment offer|(?:background|credit|drug)(?: and \w+)? (?:investigation|screen\w*|test\w*)|reasonable accommodations?|compensation (?:is|will|practices?|package|for)|equitable compensation|conditional? (?:up)?on)\b|^\*\S/i;
const NOT_A_DUTY = /\b(?:other duties|as assigned|mentor(?:ship|ed|ing)?\b(?! graphics)|networking (?:events?|opportunit\w+|sessions?)|build (?:your|a) network|social events|1:1|attend|training courses|take advantage|perks?|benefits?|career (?:growth|development)|résumé|resume|cover letter|transcripts?|apply (?:now|online|by|for this)|eligib\w+|GPA|enrolled|pursuing|company culture|immerse yourself|exclusive access|paid time|401|equal opportunity|discriminat\w+|accommodat\w+|wage|salary|per hour|background (?:check|investigation|screen\w*)|offers? of employment|compensation (?:is|will|practices?)|learn more|professional development|your (?:growth|career|resume)|travel may|thank you|please|click|apply for|hours (?:per|a) week|health (?:insurance|care plan)|privacy|personal (?:data|information)|lift(?:ing)? (?:up )?to|\d+ ?(?:lbs|pounds))\b/i;
const VERBS = new Set('analyse analyze apply architect assemble assist automate build calibrate check clean coach code collaborate collect communicate compile conduct configure contribute coordinate create curate debug define deliver deploy design develop diagnose document draft drive engage enhance ensure evaluate execute experiment explore extend extract fabricate facilitate gather generate guide handle help identify implement improve integrate interface investigate iterate launch lead learn maintain manage map measure migrate model monitor operate optimise optimize organize own participate partner perform plan prepare present process produce program prototype provide publish recommend refine report research resolve review run scale script shadow ship simulate solve source spearhead streamline study summarize support synthesize take test track train transform translate troubleshoot tune update use utilize validate verify visualize work write'.split(' '));
/** Perks, pay, places and site notices, under whatever heading they sit. */
const PERK = /\b(?:vacation|sick (?:time|leave|days)|paid (?:holidays?|time off|leave|sick)|holidays|PTO|401\s?\(?k\)?|retirement (?:plan|savings)|insurance|dental|vision (?:plan|coverage|insurance)|wellness|wellbeing|discounts?|stipends?|housing|commuter|tuition|reimburse\w*|perks?|equity (?:plan|grant|package|compensation|awards?)|employee stock|stock (?:options|purchase)|(?:signing|annual|performance) bonus(?:es)?|careers? site|cost or payment|hosted on|primary location|outlined below|if none are listed|employee assistance|parental|adoptive|disability (?:insurance|benefits?)|short[- ] and long[- ]term|life insurance|AD&D|HSA|FSA|full[- ]time offers?|return offers?|best (?:\w+ )?(?:places?|firms?|companies|employers?) to work|recognized as|compensation range|base pay|great place to work|glassdoor|award[- ]winning|named (?:to|by|a)\b|lifestyle|in-house training|gym|free (?:lunch|meals|snacks|food)|swag|happy hours?|work from home|remote work|e-?verify|pay (?:range|transparency)|per hour|hourly rate|salary|rate of pay|applications? (?:for this (?:job|role|position) )?will be accepted|existing vacancy|uses AI tools|recruiting process\w*|opportunity to make a difference|are you ready)\b/i;
/** Legal and site boilerplate; a prose line of it also closes the list above it. */
const BOILER = /\b(?:EEO|EOE|equal (?:employment )?opportunit\w+|affirmative action|arrest|conviction|fair chance|criminal histor\w+|unsupervised contact|trade secret|exercising sound judgment|disadvantaged|vaccinat\w+|COVID|kept confidential|without regard to|protected veteran|know your rights|pay transparency|remain open|existing vacancy|third[- ]party (?:agenc\w+|recruit\w+)|unsolicited)\b/i;
/** "Prior driving experience is not required": says what is not needed. */
const NOT_NEEDED = /(?:is|are) not (?:required|necessary|needed)\.?$|^no (?:prior |previous )?(?:professional |industry )?experience (?:is )?(?:required|necessary|needed)/i;
/** Instructions for applying, not asks. */
const APPLY = /^(?:resume|cv|cover letter|transcripts?|unofficial transcript|writing sample|references?|contact info\w*)\b|\b(?:transcripts?|letter of recommendation|recommendation letter|application questions|accepts? applications|applications? (?:are|will be) (?:reviewed|accepted)|resume (?:review|must)|up to date resume|review will commence|encourage(?:d)? (?:you )?to apply|still encourage|encouraged to apply|don(?:'|’)?t (?:need to )?(?:match|meet)|every (?:item|qualification)|apply (?:today|now|even|anyway)|may apply to|need to know more|frequently asked|(?:must|please) (?:upload|submit|include)|application (?:deadline|process|instructions))\b/i;
/** The company talking about itself or the program, not asking anything. */
const VOICE = /^(?:employees|interns (?:at|will|may)|candidates are|the (?:successful|selected|ideal) candidates? will|in this role|internship (?:location|dates)|the following|students studying|applicants|this (?:is|position|opportunity)|if you|as an? (?:[\w ]{0,30})?intern\b|no matter|join us|ready to|want to|historically|every new hire|you don(?:'|’)?t need|by (?:carrying|actively|using|participating|working)|what (?:could|would) you|culture powers|see (?:the |our )?(?:additional|below|above)|successful completion of the (?:apprenticeship|internship|program))\b|www\.|https?:|\bvisit our\b|\b(?:culture|values|mission) of\b|^(?:a|an) (?:culture|environment|focus)\b/i;
const COMPANY_VOICE = /^(?!(?:You|We|They|It|This|These|Candidates|Applicants|Students|Interns|Successful)\b)(?:[A-Z][\w&.'’-]+ ){1,3}(?:is (?:a|an|the|proud|committed|dedicated)|are (?:a|an|the|proud|committed)|does not|prohibits|reserves|accepts|offers|participates|will consider|compensates|leaders work|hires)\b|^At (?!least\b)[A-Z]/;
const RUN_ON = /(?<=[a-z0-9)])\.?\s+(?=(?:Currently|Experience|Proven|Demonstrated|Must|Intent|Knowledge|Familiarity|Ability|Proficien\w*|Understanding|Background|Strong|Hands-on|\d\+? years?)\b)/;
/** Two bullets glued with no stop between them: "...frameworks Intent to return...". */
const GLUED = /(?<=[a-z0-9)])\s+(?=(?:Intent to|Proven track record|Experience (?:with|in|using|working|building|deploying)|Familiarity with|Proficiency (?:in|with)|Knowledge of|Ability to|Must (?:be|have))\b)/;
const LABEL = /^(required|minimum|must[- ]have|preferred|highly preferred|strongly preferred|desired|nice[- ]to[- ]have|bonus(?: points)?|plus)\s*[:–—]\s*/i;
const START_INTEREST = /^(?:an? )?(?:strong |genuine |keen |demonstrated |deep |clear |high |natural )?(?:interest|passion|enthusias\w+|curiosity|desire|eagerness|willingness|excitement|ambition)\b/i;
const NON_VERB_NEXT = /^\S+\s+(?:record|planning|reading|experience|skills?|knowledge|background|patterns?|tools?|information|systems?|models?)\b/i;

export function clean(text: string): string {
  return text.replace(/\r/g, '').replace(/\bU\.\s?S\.(?:\s?A\.)?/g, 'US').replace(/\b(e\.g|i\.e|etc|Inc|Jr|Sr|Dr|St|vs)\./g, '$1')
    .replace(/[ \t\u00a0\u200b\u3164\u200e]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

/** "Develop tools…" or "You will build…": a duty, not an ask. Gerunds and past forms ("Building Information Modeling", "Published papers") are not. */
export function verbLed(text: string): boolean {
  const t = text.replace(/^(?:you(?:'|’)?ll|you will|will|we(?:'|’)?ll have you|the intern will|interns will)\s+(?:also\s+)?(?:be\s+)?/i, '');
  if (NON_VERB_NEXT.test(t)) return false;
  const first = (t.split(/\s+/)[0] ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (first.endsWith('ing') || first.endsWith('ed')) return false;
  return VERBS.has(first) || (first.endsWith('s') && VERBS.has(first.slice(0, -1))) || (first.endsWith('es') && VERBS.has(first.slice(0, -2)));
}

const CONNECTOR = /(?:,|\b(?:and|or|a|an|the|of|in|with|to|for|as|such as|including|related|like|on|at|by))$/i;

/** Lines as a reader sees them: hard-wrapped lines joined, inline bullets split, long run-ons broken at each new ask. */
function linesOf(raw: string): string[] {
  const joined: string[] = [];
  for (const part of clean(raw).split('\n')) {
    const line = part.trim();
    if (!line) continue;
    const prev = joined[joined.length - 1];
    if (prev && !/[.!?:;]$/.test(prev) && !BULLET.test(line) && (/^[a-z][a-z]*\b(?![A-Z])/.test(line) && !/^[a-z]+[A-Z]/.test(line) || (CONNECTOR.test(prev) && prev.length >= 60))) joined[joined.length - 1] = `${prev} ${line}`;
    else joined.push(line);
  }
  const lines: string[] = [];
  for (const line of joined) {
    const inline = line.split(/\s*[•●]\s*/).map((x) => x.trim()).filter(Boolean);
    if (inline.length > 1 && !/^[•●]/.test(line)) {
      lines.push(inline[0]!, ...inline.slice(1).map((x) => `- ${x}`));
      continue;
    }
    if (line.length > 220 && !BULLET.test(line)) {
      const parts = line.split(RUN_ON);
      if (parts.length > 2) lines.push(...parts.map((x) => `- ${x}`)); else lines.push(line);
    } else lines.push(line.replace(/^([-•*▪·◦‣])(?=\S)/, '$1 '));
  }
  return lines;
}

const softLabel = (text: string): boolean => { const label = /^([^:]{2,50}):/.exec(text)?.[1]; return !!label && (FILLER.test(label) || SOFT.test(label) || /\b(?:team|collaborat|learn|curio|passion|attitude|ownership|communicat|adapt|organi[sz]|initiative|judg|integrity|humble|transparent|focused|awareness|connection|growth)\w*/i.test(label)); };

function isSoft(text: string): boolean {
  const core = text.replace(/^[^:]{2,50}:\s*/, '');
  if (softLabel(text)) return true;
  if (START_INTEREST.test(core)) return !HARD.test(core) && !/\bknowledge\b/i.test(core);
  return (SOFT_ASK.test(core) || SOFT.test(core)) && !HARD.test(core);
}

const isRequired = (text: string): boolean => /\b(?:required|requirement|must)\b/i.test(text.replace(/\bnot (?:required|a requirement)\b/gi, ''));

const COURSE_ONLY = /\b(?:completion|enrollment) (?:of |in )?(?:relevant |the )?(?:course ?work|courses|classes)\b/i;
const DEGREE = /\b(?:degree|GPA|bachelor|master|major|ph\.?\s?d|MBA|graduat)/i;
const isGate = (text: string): boolean => (ELIGIBILITY.test(text) || PLACE.test(text)) && !(COURSE_ONLY.test(text) && !DEGREE.test(text));

const kindOf = (text: string, preferred: boolean): AskKind =>
  isGate(text) ? 'gate' : isSoft(text) ? 'soft' : preferred || (PREF_INLINE.test(text) && !isRequired(text)) ? 'nice' : 'must';

/** "Excel and PowerPoint; financial modeling a plus" holds two asks of different kinds: keep them apart. Only a
 * change between required and preferred, or eligibility and skill, splits a line; anything else stays whole. */
function split(text: string, preferred: boolean): Ask[] {
  const whole = [{ text: tidy(text), kind: kindOf(text, preferred) }];
  const parts = text.split(/;\s+|(?<=[a-z0-9)])\.\s+(?=[A-Z])|\s*—\s*/).map((p) => p.trim());
  if (parts.length < 2 || parts.some((p) => p.split(/\s+/).length < 3)) return whole;
  const nice = parts.map((p) => PREF_INLINE.test(p) && !isRequired(p));
  const gate = parts.map(isGate);
  if (!nice.slice(1).some((x, i) => x !== nice[i]) && !gate.slice(1).some((x, i) => x !== gate[i])) return whole;
  return parts.filter((p, i) => !APPLY.test(p) && !BOILER.test(p) && !VOICE.test(p) && !(i > 0 && gate[0] && !gate[i] && !nice[i])).map((p) => ({ text: tidy(p), kind: FIELDS.test(p) ? 'gate' : kindOf(p, preferred) }));
}

/** A bare list of fields of study: "Business, Finance, Accounting, or Economics". */
const FIELDS = /^(?:[\w&+ ]{2,40}:\s*)?(?:(?:[A-Z][\w&+/-]*|or|and|&)(?:\s+|,\s*|;\s*|$)){2,}$/;
const FIELD_WORD = /\b(?:Engineering|Science|Sciences|Studies|Economics|Finance|Accounting|Business|Mathematics|Physics|Chemistry|Biology|Planning)\b/;

/** A line that can never be an ask, wherever it sits. */
const never = (text: string): boolean => JUNK.test(text) || PERK.test(text) || BOILER.test(text) || APPLY.test(text.replace(/\([^)]*\)/g, '')) || VOICE.test(text) || (NOT_NEEDED.test(text) && !/\b(?:plus|prefer\w*|helpful|bonus|good to have|nice|beneficial)\b/i.test(text)) || (COMPANY_VOICE.test(text) && !PREF_INLINE.test(text));

/** Eligibility lines written as bullets with no heading over them (Amazon's postings). */
const STRONG_GATE = /\b(?:currently (?:enrolled|pursuing)|(?:are|be) (?:currently )?enrolled|enrolled in|pursuing an? (?:\w+ )?(?:degree|bachelor|master|ph\.?d|mba)|graduation date|graduating (?:in|between|by)|years? of age|18 years|GPA|authori[sz]ed to work|work authori\w+|citizen|permanent resident|US person|security clearance|sponsorship)\b/i;

/** Visa, citizenship and work authorization, which matter wherever they are written. */
const PAPERS = /\b(?:sponsor(?:ship)?\b(?!s)|authori[sz]ed to work|work authori\w+|legally (?:eligible|authori\w+)|US citizen\w*|permanent resident|US person|security clearance)\b/i;

/** Headings that open a list whatever else they say: "To apply, you must meet the following requirements:". */
const STRONG_REQ = /^(?!.*\b(?:physical|application|working conditions|travel|ITAR|export)\b).*\b(?:requirements|qualifications|must (?:have|meet|be)|looking for|seeking candidates|you(?:'|’)?ll need|apply if you|you should have|(?:could|may|will) be required)\b/i;

/** The first lines of an unheaded list of asks: "Are 18 years of age or older", "Are enrolled in a Bachelor's...". */
const LIST_OPENER = /\b(?:are (?:currently )?enrolled|are 18|years of age|(?:currently )?enrolled in an? (?:\w+ )?(?:degree|bachelor|master|ph\.?d|program|academic)|currently pursuing|graduation date)\b/i;

type Section = 'req' | 'pref' | 'gate' | null;

/** Every ask in a posting, in its order. Empty when the posting has no list of them. */
export function readAsks(description: string | null | undefined): Ask[] {
  if (!description) return [];
  const lines = linesOf(description);
  let section: Section = null;
  let zone: 'end' | 'none' = 'none';
  const found: Ask[] = [];
  for (const line of lines) {
    const m = BULLET.exec(line);
    let text = (m ? m[1]! : line).trim().replace(/(?<=\S)\.{2,}$/, '');
    const words = text.split(/\s+/).length;
    const colon = /:$/.test(text);
    let heading = !m && (colon && text.length < 160) || !m && text.length < 90 && ( /\?$/.test(text) || /\.\.$/.test(text) || (!/[.!;,]$/.test(text) && (words <= 7 || PREF_H.test(text) || END_H.test(text) || (REQ_H.test(text) && !/^(?:experience|knowledge|proficien|familiar|ability|understanding|strong|must)/i.test(text)))));
    // A short unbulleted line can still be an ask: "Minimum GPA of 3.0 / 4.0", "Masters level degree student or a PhD candidate".
    if (heading && section && !colon && !/\?$/.test(text) && (/\bGPA\b/.test(text) || (words >= 4 && /\b(?:degree|student|candidate|enrolled|pursuing|citizen)\b/i.test(text) && !REQ_H.test(text.replace(/\b(?:degree|student|candidate)\b/gi, '')) && !PREF_H.test(text)))) heading = false;
    if (heading && !colon && LABEL.test(text) && text.replace(LABEL, '').split(/\s+/).length >= 3) heading = false;
    if (heading) {
      if (text.length >= 90 && !PREF_H.test(text) && !STRONG_REQ.test(text)) { section = null; zone = 'none'; }
      else if (PREF_H.test(text) && !/\b(?:responsibilit|benefit)/i.test(text) && !isRequired(text.replace(/\brequirements?\b/gi, '')) && !END_H.test(text.replace(/\b(?:qualifications?|experience)\b/gi, ''))) { section = 'pref'; zone = 'none'; }
      else if (text.length >= 90 ? STRONG_REQ.test(text) : REQ_H.test(text) && (!END_H.test(text) || STRONG_REQ.test(text))) { section = /\b(?:majors?|degrees?|eligib\w+|education(?! and experience| & experience))\b/i.test(text) && !/\b(?:skills|experience)\b/i.test(text) ? 'gate' : 'req'; zone = 'none'; }
      else if (END_H.test(text)) { section = null; zone = 'end'; }
      else if (/\b(?:you|we|our|us)\b/i.test(text) || /\?$/.test(text) || words > 5) { section = null; zone = 'none'; }
      else zone = 'none';
      continue;
    }
    if (m && /:$/.test(text) && section && text.length < 200) {
      if (PREF_H.test(text) && !isRequired(text)) section = 'pref'; else if (STRONG_REQ.test(text) || /\b(?:required|must)\b/i.test(text)) section = 'req';
      continue;
    }
    const label = LABEL.exec(text);
    let labelPref = false;
    if (label) {
      const pref = !/^(?:required|minimum|must)/i.test(label[1]!);
      text = text.slice(label[0].length).trim();
      if (!m && (/^(?:we|the following)\b/i.test(text) || /[!:]$/.test(text) || !text)) { section = pref ? 'pref' : 'req'; continue; }
      labelPref = pref;
    }
    if (!m && BOILER.test(text)) { if (section) zone = 'end'; section = null; continue; }
    if (text.length > 420 && m) text = (text.match(/^.{20,300}?[.;](?=\s)/)?.[0] ?? text.slice(0, 300)).trim();
    // A bullet list that opens with who may apply is the list of asks, heading or not (Amazon's postings).
    if (section === null && m && LIST_OPENER.test(text) && !never(text) && !PERK.test(text)) { section = 'req'; zone = 'none'; }
    if (section === null) {
      // Lines with no list over them that say who may apply: bullets in any part, short prose on papers.
      const first = m ? text : (text.match(/^.{15,200}?[.!](?=\s|$)/)?.[0] ?? text);
      if (first.length >= 15 && first.length <= 300 && (m ? zone === 'none' && STRONG_GATE.test(first) || PAPERS.test(first) : PAPERS.test(first)) && !never(first) && !PERK.test(first)) found.push({ text: tidy(first), kind: 'gate' });
      continue;
    }
    if (!m && text.length > 220) continue;
    if (/^(?:you(?:'|’)?ll|you will|we|our|this (?:role|internship))\b/i.test(text)) continue;
    if ((m ? text.length < 3 || !/[a-z]{2}/i.test(text) || /^(?:none|n\/a|tbd|yes|no)$/i.test(text) || /^\(.*\)$/.test(text) : text.length < 15) || never(text)) continue;
    const elig = ELIGIBILITY.test(text);
    if (NOT_A_DUTY.test(text) && !elig) continue;
    if (verbLed(text) && !CONCRETE.test(text) && !elig) continue;
    for (const part of text.split(GLUED).reduce<string[]>((acc, p) => { const last = acc[acc.length - 1]; if (last !== undefined && /^\([^)]*\)$/.test(last)) acc[acc.length - 1] = `${last} ${p}`; else acc.push(p); return acc; }, [])) {
      if (part.length < 3 || never(part)) continue;
      const asks = (section === 'gate' && !HARD.test(part) && !isSoft(part)) || (FIELDS.test(part) && FIELD_WORD.test(part) && part.split(/,|;| or /).length >= 3) ? [{ text: tidy(part), kind: 'gate' as const }] : split(part, section === 'pref' || labelPref);
      found.push(...asks);
    }
  }
  if (!found.some((a) => a.kind === 'must' || a.kind === 'nice')) {
    // No list under a heading we know: take the bullets that name a concrete skill or experience,
    // then plain sentences that plainly ask ("Experience with Yardi preferred.", "CPA is a plus.").
    let skipping = false;
    for (const line of lines) {
      const m = BULLET.exec(line);
      if (m && !skipping) {
        const text = m[1]!.trim();
        if (text.length >= 15 && text.length <= 420 && CONCRETE.test(text) && !never(text) && !NOT_A_DUTY.test(text)
          && !verbLed(text) && !/^(?:you(?:'|’)?ll|you will|we|our|gain|receive|access|support|assist)\b/i.test(text) && !/^\w+ing\b/i.test(text)) found.push({ text: tidy(text), kind: kindOf(text, false) });
      } else if (!m && line.length < 70 && !/[.!?]$/.test(line)) skipping = END_H.test(line);
      else if (!m && !skipping) {
        for (const s of line.split(/(?<=[.!?])\s+(?=[A-Z])/)) {
          const text = s.trim();
          if (text.length < 8 || text.length > 260 || never(text) || /^(?:you(?:'|’)?ll|you will|we|our|this|the (?:role|intern|position))\b/i.test(text)) continue;
          if (PLAIN_ASK.test(text) && !NOT_A_DUTY.test(text.replace(/\b(?:GPA|enrolled|pursuing|eligib\w+)\b/gi, ''))) found.push({ text: tidy(text), kind: kindOf(text, false) });
        }
      }
    }
  }
  const seen = new Set<string>();
  return found.filter((a) => { const k = a.text.toLowerCase(); if (!k || seen.has(k)) return false; seen.add(k); return true; }).slice(0, 40);
}

/** A sentence that asks for something even with no heading over it. */
const PLAIN_ASK = /\b(?:experience (?:with|in|using)|proficien(?:t|cy) (?:in|with)|knowledge of|familiarity with|(?:is|are) (?:required|preferred|a plus|a must)|(?:required|preferred)\.?$|a plus\.?$|degree in|(?:bachelor|master)(?:'|’)?s (?:degree|in)|currently (?:enrolled|pursuing)|must (?:have|be|hold|possess))\b/i;

const tidy = (text: string): string => text.replace(/\s*\((?:preferred|a plus|nice to have|bonus)\)\s*/gi, ' ').replace(/^[-–—•*\s]+/, '').replace(/[;,.]\s*$/, '').trim();
