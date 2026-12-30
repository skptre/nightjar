import { extractEvidence } from '../details/sections';
import type { CategoryResult, CategoryValue } from './types';
import { normalizeCategoryValue } from './types';
import { CLASSIFICATION_VERSION, type DomainValue, type EvidenceSource, type RoleEvidence } from './role-taxonomy';
import vocabulary from './role-rules.json';
import rules from './rules.json';

export interface RoleContext {
  company?: string;
  department?: string;
  occupational_category?: string;
}
interface Match {
  category: CategoryValue;
  rule: string;
  priority: number;
  source: EvidenceSource;
  text: string;
  start: number;
  end: number;
}

function normalize(text: string): string {
  // Preserve parenthetical specialties, normalize punctuation and Unicode dashes.
  return text.normalize('NFKC').toLowerCase().replace(/&/g, ' and ')
    .replace(/[^a-z0-9+#]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function expression(text: string): RegExp {
  return new RegExp(`\\b${normalize(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g');
}
const compiledRules = vocabulary.flatMap(group => group.phrases.map(phrase => ({
  category: group.category as CategoryValue,
  rule: phrase.text,
  priority: phrase.priority,
  pattern: expression(phrase.text),
})));

const domainRules: ReadonlyArray<{ value: DomainValue; pattern: RegExp }> = [
  { value: 'aerospace', pattern: /\b(aerospace|aeronautic\w*|aerodynamic\w*|avionics|spacecraft|satellites?|orbital|astrodynamics|flight|launch vehicle|launch and test|launch test|rocket\w*|gnc|propulsion)\b/ },
  { value: 'quant', pattern: /\b(quant(?:itative)?|systematic trading|algorithmic trading|high frequency trading|hft|market mak(?:ing|er)|trading (?:systems|technology|infrastructure|desk)|trader|strats|alpha research|derivatives pricing|options pricing)\b/ },
  { value: 'finance', pattern: /\b(financ(?:e|ial)|banking|bank|investment|asset management|wealth|credit|insurance|treasury|actuarial|trading)\b/ },
  { value: 'robotics', pattern: /\b(robot(?:ics|ic)?|robots|mechatronics|autonomous systems)\b/ },
  { value: 'semiconductors', pattern: /\b(semiconductor\w*|silicon|asic|fpga|vlsi|rtl|chip design|physical design|design verification)\b/ },
  { value: 'healthcare', pattern: /\b(healthcare|health care|medical|biomedical|biotech\w*|pharma\w*|clinical|patient|life sciences|genomics|bioinformatics)\b/ },
  { value: 'energy', pattern: /\b(energy|oil and gas|petroleum|solar|wind turbine|nuclear|renewable|electric grid|gas turbine)\b/ },
  { value: 'automotive', pattern: /\b(automotive|automobile|autonomous driving|self driving|electric vehicle|powertrain)\b/ },
];

const SUBJECTS = new Set(['ai', 'ai intern', 'ai internship', 'agentic', 'agentic ai', 'robotics', 'environmental', 'structural', 'manufacturing',
  'wireless', 'spacecraft', 'satellite', 'satellites', 'ground systems', 'cpu', 'gpu', 'financial', 'quantitative', 'brand', 'cyber', 'gis',
  'construction', 'bim']);

// Words that look like civil engineering but name something else: civil liberties and
// civil rights are law, network traffic engineering is networking, structural IO is
// economics, an ESG or sustainability role is not environmental engineering.
const CIVIL_NOT_ENGINEERING = /^ (?:liberties|liberty|rights|right|litigation|law|lawsuits?|society|service|services|servant|affairs|aviation|air|space|procedure|justice|courts?|division|war|unrest|discourse|engagement|dialogue|disobedience|union|claims|trial|penalt\w*)\b/;
const NETWORK_TRAFFIC = /\b(?:network|networking|internet|sdn|bandwidth|cdn|packet|routing|mpls|bgp|data center|ip|edge)\b/;
const NOT_STRUCTURAL_ENGINEERING = /\bstructural (?:io|industrial organization|econom\w*|estimation|biolog\w*|bioinformatics|chemistry|genomic\w*|variants?|equations?|causal|break)\b|\beconom\w*\b/;
const NOT_ENVIRONMENTAL_ENGINEERING = /\benvironmental (?:and )?social\b|\besg\b|\bsustainability\b/;

function notCivil(match: Match, normalized: string): boolean {
  if (match.category !== 'civil') return false;
  if (match.rule === 'civil') return CIVIL_NOT_ENGINEERING.test(normalized.slice(match.end));
  if (/^traffic engineer/.test(match.rule)) return NETWORK_TRAFFIC.test(normalized);
  if (match.rule === 'structural') return NOT_STRUCTURAL_ENGINEERING.test(normalized);
  if (match.rule === 'environmental') return NOT_ENVIRONMENTAL_ENGINEERING.test(normalized);
  if (/^transportation intern/.test(match.rule)) return /\bclean transportation\b/.test(normalized);
  return false;
}

function findRoles(text: string, source: EvidenceSource): Match[] {
  const normalized = normalize(text);
  const matches: Match[] = [];
  for (const rule of compiledRules) {
    rule.pattern.lastIndex = 0;
    for (const hit of normalized.matchAll(rule.pattern)) {
      matches.push({ category: rule.category, rule: rule.rule, priority: rule.priority,
        source, text, start: hit.index, end: hit.index + hit[0].length });
    }
  }
  // A phrase owns its span: 'product design' isn't product management; 'equity
  // research' isn't a generic research role. Separate nonoverlapping roles survive.
  const specific = matches.filter(match => !notCivil(match, normalized)).filter((match, _, kept) => !kept.some(other =>
    other !== match && other.start <= match.start && other.end >= match.end
    && other.end - other.start > match.end - match.start));
  // Research titles must retain their specialization even when a generic phrase
  // overlaps only part of it ('equity research' + 'research intern').
  const specializedResearch = /\b(equity research|ux research|user experience research|quantitative research|quant research)\b/.test(normalized);
  let resolved = specific.filter(match => !(specializedResearch && match.category === 'research')).filter(match => !(match.rule === 'assurance intern' && /quality assurance/.test(normalized)));
  // "Data Science Intern" is not a science internship on top of a data one, nor is
  // a university recruiting tag or "Future Talent Program" an HR job.
  if (resolved.some(match => match.rule !== 'science intern')) resolved = resolved.filter(match => match.rule !== 'science intern');
  if (source === 'title') {
    if (/\b(?:talent (?:program|pipeline|community)|(?:university|campus|student science|early career) recruiting|quantum computing)\b/.test(normalized)) {
      resolved = resolved.filter(match => !['talent', 'recruiting', 'computing'].includes(match.rule));
    }
    if (/\bsafety\b/.test(normalized)) resolved = resolved.filter(match => !['environmental', 'construction'].includes(match.rule));
    // A subject says what the job is about, not what the job is: "Software Engineer,
    // Robotics" is a software job. It only counts when nothing says more.
    if (resolved.some(match => !SUBJECTS.has(match.rule) && match.category !== 'research')) {
      resolved = resolved.filter(match => !SUBJECTS.has(match.rule));
    }
    if (resolved.some(match => match.category === 'research')) resolved = resolved.filter(match => !['structural', 'environmental'].includes(match.rule));
  }
  // These activities alone don't establish a profession in a duties paragraph.
  if (source === 'description') {
    resolved = resolved.filter(match => !['operations', 'laboratory', 'product design'].includes(match.rule));
  }
  if (resolved.some(match => match.category === 'quant')) {
    resolved = resolved.filter(match => match.category !== 'research');
  }
  const businessHead = resolved.some(match => /(?:program|project) manage(?:r|ment)|recruit(?:er|ing|ment)|product manage(?:r|ment)/.test(match.rule));
  if (businessHead) resolved = resolved.filter(match => !['swe', 'hardware', 'mechE', 'ECE', 'aero'].includes(match.category));
  const hasSoftware = resolved.some(match => match.category === 'swe');
  if (hasSoftware) {
    resolved = resolved.filter(match => !['quant', 'aero'].includes(match.category));
    if (/\bhardware in (?:the )?loop\b/.test(normalized)) {
      resolved = resolved.filter(match => match.rule !== 'hardware');
    }
  }
  // These modifiers describe the application of an explicitly named job.
  if (resolved.some(match => !['quant', 'aero', 'research'].includes(match.category))) {
    resolved = resolved.filter(match => !(match.category === 'quant' && /trading|finance/.test(match.rule)));
  }
  if (resolved.some(match => ['product', 'marketing', 'sales', 'people', 'legal'].includes(match.category))) {
    resolved = resolved.filter(match => !['software', 'hardware', 'mechanical', 'electrical', 'electronics'].includes(match.rule));
  }
  return resolved.sort((a, b) => b.priority - a.priority || (b.end - b.start) - (a.end - a.start) || a.start - b.start);
}

// Only job-duty sentences may supplement a title. Company descriptions, degree
// lists, qualifications, and collaboration partners are not the candidate's work.
function dutySentences(description: string | null): string[] {
  if (!description) return [];
  const plain = description.replace(/<[^>]*>/g, '\n');
  return extractEvidence(plain).filter(p => p.section === 'responsibilities')
    .flatMap(p => p.text.split(/[\n.!?;]+/)).map(text => text.trim()).filter(text => {
    if (/\b(?:we (?:build|develop|design|serve|provide)|our team|will not|won't|does not)\b/i.test(text)) return false;
    if (/\b(qualifications?|requirements?|degree|major(?:s|ing)?|bachelor|master|phd|experience (?:in|with)|familiarity|knowledge of|equal opportunity|we are|our company|work (?:with|alongside)|collaborat\w*|partner with)\b/i.test(text)) return false;
    // A Job Description heading also contains employer prose. Require the candidate
    // or an imperative action as the subject, not just an action word anywhere.
    if (!/^(?:[-•*]\s*)?(?:opportunities to|you(?:'ll| will)|your (?:responsibilities|duties)\b|as\b[^.!?]*\byou(?:'ll| will)|(?:this|the) (?:role|position)\b|(?:develop|build|design|implement|train|analy[sz]e|research|test|maintain|support|create|conduct|perform|optimi[sz]e|work|assist|contribute|manage|monitor|drive|ensure|generate|issue|help|learn|gain|participate)\b)/i.test(text)) return false;
    return /\b(?:you will|you'll|work on|responsibilit\w*|duties|(?:develop|build|design|implement|train|analy[sz]e|research|test|maintain|support|create|conduct|perform|optimi[sz]e)(?:ing)?)\b/i.test(text);
  });
}

// Explicit self-description supplies employer field only, never candidate duties.
// Keep this distinct in evidence so consumers can distinguish employer context
// from work directly involving the domain. Customer lists don't establish it.
function employerFields(description: string | null, company?: string): Array<{text:string;source:EvidenceSource}> {
  if (!description) return [];
  return extractEvidence(description).filter(p => p.section === 'company' || p.section === 'other')
    .flatMap(p => p.text.split(/(?<=[.!?])\s+/)).filter(text => {
      let normalized = normalize(text);
      if (company && normalized.startsWith(`${normalize(company)} is `)) {
        normalized = `we are ${normalized.slice(normalize(company).length + 4)}`;
      }
      return /^(?:we are|our company is) (?:an? |the )?(?:leading |global )?(?:aerospace|quantitative trading|systematic trading|semiconductor|biotechnology|pharmaceutical|automotive|renewable energy|financial services) (?:company|firm|manufacturer|organization)\b/i.test(normalized)
        && !/\b(?:not|customers?|clients?|partners?|serving)\b/i.test(normalized);
    })
    .map(text => ({ text, source: 'employer' as const }));
}

// Jobs outside every role here. Duties would only mislabel them: a trainer who
// "researches" exercises isn't a researcher.
const OTHER_OCCUPATION = /\b(?:landscape architect\w*|landscape design\w*|interior (?:design|architect)\w*|architectural|architecture (?:intern|and|planning)|personal train\w*|photograph\w*|stylist|makeup|mechanic|press operator|technician|store (?:executive|leadership|manager)|area manager|merchandis\w*|surveyor|teacher|teaching|tutor|editor|volunteer|journalis\w*|newsroom|news|ehs|health (?:and )?safety|safety|culinary|hospitality|box office|athlete)\b/;

// Words that turn up in any job's duties ("conduct research", "software tools",
// "ensure compliance"). One mention is no evidence; two separate duties are.
const EVERYDAY = new Set(['hardware', 'software', 'computing', 'compliance', 'finance', 'financial', 'marketing', 'sales', 'accounting',
  'analytics', 'statistics', 'data analysis', 'data quality', 'data management', 'data visualization', 'data governance', 'data integration',
  'mechanical', 'electrical', 'electronics', 'optical', 'thermal', 'chemical', 'civil', 'investment', 'investments', 'talent', 'communications',
  'legal', 'contracts', 'logistics', 'inventory', 'sourcing', 'purchasing', 'procurement', 'supply chain', 'scientific', 'physics', 'chemistry',
  'biology', 'molecular', 'insurance', 'banking', 'tax', 'audit', 'auditing', 'advisory', 'consulting', 'valuation', 'trading', 'chip', 'silicon',
  'semiconductor', 'genai', 'gen ai', 'generative ai', 'llm', 'llms', 'large language model', 'large language models', 'artificial intelligence', 'nlp',
  'project management', 'project manager', 'program management', 'program manager', 'product management', 'product manager', 'business development',
  'social media', 'human resources', 'recruiting', 'recruitment', 'user experience', 'user interface', 'information technology', 'information systems',
  'salesforce', 'sap', 'public policy', 'software engineer', 'data scientist', 'risk management', 'customer support', 'publicity', 'designer',
  'manufacturing', 'materials science', 'tooling', 'wireless', 'transportation', 'traffic', 'highway', 'environmental', 'structural', 'quantitative', 'brand', 'partnerships',
  'gis', 'bim', 'roadway']);
// Making the thing is the job; using it isn't.
const MAKES_IT = /\b(?:develop|build|design|implement|writ|creat|program|cod)(?:e|es|ing|s)?\b(?: [a-z0-9+#]+){0,4} (?:software|hardware|firmware|mechanical|electrical)\b/;
// Adjectives as often as professions: "structural and thermal analyses" and
// "environmental test fixtures" are mechanical work, "construction" is anything built,
// and making maps "using GIS" is a tool, not the job.
const NEVER_FROM_DUTIES = new Set(['ai', 'spacecraft', 'satellite', 'satellites', 'ground systems', 'agentic', 'research', 'robotics', 'cyber', 'cpu', 'gpu', 'bridge', 'soc', 'analog',
  'structural', 'environmental', 'construction', 'surveyor', 'gis']);

/** Roles the duties really describe: at most the two best supported, and nothing for a stray word. */
function rolesFromDuties(duties: string[]): Match[] {
  const byRole = new Map<CategoryValue, { score: number; matches: Match[] }>();
  for (const duty of duties) {
    const makesIt = MAKES_IT.test(normalize(duty));
    const inDuty = new Map<CategoryValue, Match>();
    for (const match of findRoles(duty, 'description')) {
      if (NEVER_FROM_DUTIES.has(match.rule)) continue;
      const best = inDuty.get(match.category);
      if (!best || (EVERYDAY.has(best.rule) && !EVERYDAY.has(match.rule))) inDuty.set(match.category, match);
    }
    for (const [category, match] of inDuty) {
      const entry = byRole.get(category) ?? { score: 0, matches: [] };
      entry.score += EVERYDAY.has(match.rule) && !(makesIt && ['swe', 'hardware', 'mechE', 'ECE'].includes(category)) ? 1 : 2;
      entry.matches.push(match);
      byRole.set(category, entry);
    }
  }
  const ranked = [...byRole.values()].filter(entry => entry.score >= 2).sort((a, b) => b.score - a.score);
  return ranked.filter(entry => entry.score * 3 >= ranked[0]!.score * 2).slice(0, 2).flatMap(entry => entry.matches);
}

function roleEvidence(match: Match): RoleEvidence {
  return { axis: 'role', value: match.category, source: match.source, text: match.text, rule: match.rule };
}

// "Intern Engineer" at a design firm names no discipline; the degree it asks for does.
// Only when civil (or one of its branches) is the sole engineering field the posting
// mentions: a list of majors or an electrical/mechanical mention leaves it unresolved.
const CIVIL_DISCIPLINE = /\b(?:civil (?:engineering|engineer|3d|and environmental)|geotechnical|structural engineering|transportation engineering|environmental engineering|water resources|construction management|surveying)\b/;
const OTHER_DISCIPLINE = /\b(?:(?:mechanical|electrical|chemical|computer|industrial|aerospace|software|biomedical|systems|manufacturing|materials|nuclear|petroleum|mining|electronics?|process|fire protection) engineering|computer science|mechanical|electrical)\b/;
function civilByDiscipline(title: string, description: string | null): Match | null {
  if (!description) return null;
  const normalizedTitle = normalize(title);
  if (!/\bengineer(?:ing|s)?\b/.test(normalizedTitle) || OTHER_OCCUPATION.test(normalizedTitle)) return null;
  const plain = description.replace(/<[^>]*>/g, '\n');
  const text = normalize(plain);
  const hit = CIVIL_DISCIPLINE.exec(text);
  if (!hit || OTHER_DISCIPLINE.test(text)) return null;
  const sentence = plain.split(/(?<=[.!?])\s+|\n+/).find(part => CIVIL_DISCIPLINE.test(normalize(part))) ?? hit[0];
  return { category: 'civil', rule: hit[0], priority: 0, source: 'description', text: sentence.trim(), start: 0, end: 0 };
}

const NOT_FROM_LIST = /\b(?:safety intern|teaching|teacher|tutor|hospitality)\b/;
const BUSINESS_TEAMS = new Set<CategoryValue>(['sales', 'marketing', 'legal']);

export function classifyCategory(
  title: string,
  description: string | null,
  simplifyCategory?: string,
  context: RoleContext = {},
): CategoryResult {
  const duties = dutySentences(description);
  const titleMatches = findRoles(title, 'title');
  if (!titleMatches.length) {
    const standalone = /\b(?:aerospace|avionics|quant|quantitative)\b/.exec(normalize(title));
    if (standalone) titleMatches.push({category: /quant/.test(standalone[0]) ? 'quant' : 'aero',
      rule: standalone[0], priority: 0, source: 'title', text: title,
      start: standalone.index, end: standalone.index + standalone[0].length});
  }
  const occupationMatches = context.occupational_category ? findRoles(context.occupational_category, 'occupation') : [];
  // Internships are often filed under the recruiting team, which says nothing about the work.
  const departmentMatches = context.department ? findRoles(context.department, 'department').filter(match => !['people', 'operations'].includes(match.category)) : [];
  const dutyMatches = OTHER_OCCUPATION.test(normalize(title)) ? [] : rolesFromDuties(duties);
  // A sales team's duties talk about the technology it sells. When the employer files the
  // job under a business team, that outweighs technical words in the duties.
  const businessTeam = departmentMatches.length > 0 && departmentMatches.every(match => BUSINESS_TEAMS.has(match.category));
  let matches = titleMatches.length ? titleMatches
    : occupationMatches.length ? occupationMatches
      : dutyMatches.length && !(businessTeam && dutyMatches[0]!.category !== departmentMatches[0]!.category) ? dutyMatches : departmentMatches;
  // A generic research title leaves its specialization to explicit duties.
  if (titleMatches.length && titleMatches.every(match => match.category === 'research')) {
    const specialized = dutyMatches.filter(match => !['research', 'other'].includes(match.category));
    if (specialized.length) matches = specialized;
  }
  if (!matches.length) {
    const civil = civilByDiscipline(title, description);
    if (civil) matches = [civil];
  }
  const categoryMap: Record<string, string> = rules.simplify_category_map;
  const sourceKey = Object.keys(categoryMap).find(key => normalize(key) === normalize(simplifyCategory ?? ''));
  const mapped = sourceKey ? normalizeCategoryValue(categoryMap[sourceKey]) : null;
  const warnings: string[] = [];
  if (simplifyCategory && !mapped) warnings.push(`Unmapped source category: ${simplifyCategory}`);
  if (mapped && matches.length && !matches.some(match => match.category === mapped)) warnings.push(`Source category disagrees: ${simplifyCategory}`);
  // A community list files a "Safety Intern" under data as readily as under engineering.
  if (!matches.length && mapped && mapped !== 'other' && !NOT_FROM_LIST.test(normalize(title))) {
    matches = [{category:mapped, rule:`simplify:${simplifyCategory}`, priority:0, source:'source-category', text:simplifyCategory!, start:0, end:0}];
  }
  const evidence = matches.map(roleEvidence);
  // Domain evidence needs posting context, never a hardcoded employer list.
  const domainInputs: Array<{text:string;source:EvidenceSource}> = [
    {text:title,source:'title'}, ...duties.map(text => ({text,source:'description' as const})),
    ...(context.department ? [{text:context.department,source:'department' as const}] : []),
    ...employerFields(description, context.company),
  ];
  const domainTags: DomainValue[] = [];
  for (const rule of domainRules) {
    const input = domainInputs.find(input => {
      const text = normalize(input.text);
      if (rule.value === 'aerospace' && /\bflight (?:tickets?|bookings?|discounts?|benefits?)\b/.test(text)) {
        return rule.pattern.test(text.replace(/\bflight (?:tickets?|bookings?|discounts?|benefits?)\b/g, ''));
      }
      return rule.pattern.test(text);
    });
    if (input) {
      domainTags.push(rule.value);
      evidence.push({axis:'field',value:rule.value,source:input.source,text:input.text,rule:normalize(input.text).match(rule.pattern)![0]});
    }
  }
  if (mapped === 'quant') {
    if (!domainTags.includes('quant')) domainTags.push('quant');
    evidence.push({axis:'field',value:'quant',source:'source-category',text:simplifyCategory!,rule:`simplify:${simplifyCategory}`});
  }
  if (!domainTags.includes('quant')) {
    const quantRole = matches.find(match => match.category === 'quant');
    if (quantRole) {
      domainTags.push('quant');
      evidence.push({...roleEvidence(quantRole), axis:'field', value:'quant'});
    }
  }
  const primary = matches[0];
  const tags = [...new Set(matches.map(match => match.category))];
  return {
    version: CLASSIFICATION_VERSION,
    category: primary?.category ?? 'other',
    category_tags: tags.length ? tags : ['other'],
    domain_tags: domainTags,
    confidence: !primary ? 'unknown' : primary.source === 'title' ? 'high' : primary.source === 'source-category' ? 'low' : 'medium',
    evidence, warnings,
    matched_rule: primary?.rule ?? null,
    matched_in: primary?.source === 'title' || primary?.source === 'description' ? primary.source : null,
  };
}
