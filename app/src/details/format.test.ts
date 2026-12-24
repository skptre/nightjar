import { describe, expect, it } from 'vitest';
import { formatDescription, buildHighlights, isReadable, pruneHeadings } from './format';

const cats = (blocks: ReturnType<typeof formatDescription>): string[] => blocks.map(b => b.category);
const text = (blocks: ReturnType<typeof formatDescription>): string =>
  blocks.map(b => b.text ?? (b.items ?? []).join(' | ')).join('\n');

describe('formatDescription', () => {
  it('groups bullets separated by blank lines into a single list', () => {
    const blocks = formatDescription('Responsibilities\n\n- One\n\n- Two\n\n- Three');
    const lists = blocks.filter(b => b.kind === 'list');
    expect(lists).toHaveLength(1);
    expect(lists[0]!.items).toEqual(['One', 'Two', 'Three']);
  });

  it('strips the "Read more" acquisition artifact and bare URLs', () => {
    const blocks = formatDescription('We build drones. Read more Read more\n\nSee https://example.com/apply for details.');
    expect(text(blocks)).not.toMatch(/read more/i);
    expect(text(blocks)).not.toMatch(/https?:\/\//);
  });

  it('detects unmarked headings that precede content', () => {
    const blocks = formatDescription('About the role\n\nWe need an intern.\n\nBasic Qualifications\n\n- A degree');
    expect(blocks[0]).toMatchObject({ kind: 'heading', text: 'About the role' });
    expect(blocks.filter(b => b.kind === 'heading').map(b => b.text)).toContain('Basic Qualifications');
  });

  it('drops a stray empty bullet marker', () => {
    const blocks = formatDescription('Basic Qualifications\n\n-\n\n- Real requirement');
    const list = blocks.find(b => b.kind === 'list');
    expect(list!.items).toEqual(['Real requirement']);
  });
});

describe('buildHighlights', () => {
  const SKYDIO = `Skydio is the world leader in autonomous flight.\n\nAbout the role\n\nSkydio is looking for an intern to join the Hardware team.\n\nHow you'll make an impact\n\n- Support hardware programs\n\n- Maintain schedules\n\nWhat makes you a good fit\n\n- Pursuing a bachelor's or master's degree in engineering`;

  const SIERRA = `About us\n\nAt Sierra, we're building a platform for customer experiences with AI.\n\nAs a Software Engineer Intern, you'll work directly on production AI agents.\n\nWhat you'll bring\n\n- Pursuing a degree in computer science\n\nIntern qualifications\n\n- The intern program is open to students graduating December 2027 - June 2028\n\nOur values\n\n- Trust: we build trust with our customers`;

  it('keeps role, responsibilities and qualifications; drops company marketing', () => {
    const hl = buildHighlights(formatDescription(SKYDIO));
    expect(cats(hl.blocks)).not.toContain('company');
    expect(hl.blocks.some(b => b.category === 'role')).toBe(true);
    expect(hl.blocks.some(b => b.category === 'responsibilities')).toBe(true);
    expect(hl.blocks.some(b => b.category === 'qualifications')).toBe(true);
    expect(hl.qualificationsMissing).toBe(false);
  });

  it('recovers an unlabeled role paragraph and preserves the graduation line verbatim while dropping values', () => {
    const hl = buildHighlights(formatDescription(SIERRA));
    expect(hl.blocks[0]).toMatchObject({ kind: 'heading', category: 'role' });
    expect(text(hl.blocks)).toContain("you'll work directly on production AI agents");
    expect(text(hl.blocks)).toContain('graduating December 2027 - June 2028');
    expect(text(hl.blocks)).not.toMatch(/we build trust/i);
  });

  it('flags qualifications as missing when no requirements section exists', () => {
    const hl = buildHighlights(formatDescription('About the role\n\nYou will build things.\n\nResponsibilities\n\n- Do work'));
    expect(hl.qualificationsMissing).toBe(true);
  });

  it('returns empty highlights for short unstructured text so the UI can fall back to full', () => {
    const hl = buildHighlights(formatDescription('Build aircraft engines.'));
    expect(hl.blocks).toHaveLength(0);
  });

  it('drops SMS/text-messaging consent boilerplate while keeping real qualifications', () => {
    const ASTRANIS = [
      'Qualifications',
      '',
      "- Currently pursuing a B.S. in either mechanical, aerospace, or an equivalent technical degree",
      '- Experience with SolidWorks',
      '- Experience with GD&T and engineering drawings',
      '- When you opt in to receive SMS messages from Astranis Space Technologies Corp., we may send you messages related to your job application',
      '- You can cancel the SMS service at any time by replying with any of the following industry standard keywords:',
      '- STOP',
      '- STOPALL',
      '- OPTOUT',
      '- CANCEL',
      '- END',
      '- QUIT',
      '- UNSUBSCRIBE',
      '- REVOKE',
      '- For help, reply HELP or contact us at EMAIL or PHONE NUMBER',
      '- Carriers are not liable for delayed or undelivered messages.',
      '- Message and data rates may apply. Message frequency may vary. Contact your wireless provider for details.',
      '- For more information on how we handle your data, please review our Privacy Policy at:',
    ].join('\n');
    const hl = buildHighlights(formatDescription(ASTRANIS));
    const body = text(hl.blocks);
    expect(body).toContain('SolidWorks');
    expect(body).toContain('GD&T');
    expect(body).not.toMatch(/SMS/i);
    expect(body).not.toMatch(/opt in/i);
    expect(body).not.toMatch(/UNSUBSCRIBE/);
    expect(body).not.toMatch(/data rates/i);
    expect(body).not.toMatch(/privacy policy/i);
    expect(body).not.toMatch(/carriers are not liable/i);
  });

  it('raises an auth flag only for a real requirement, not EEO boilerplate', () => {
    const eeo = buildHighlights(formatDescription("Qualifications\n\n- A degree\n\nWe hire without regard to race, gender, or citizenship."));
    expect(eeo.authFlag).toBeNull();
    const itar = buildHighlights(formatDescription('Qualifications\n\n- A degree\n\nThis role is subject to ITAR; must be a U.S. citizen.'));
    expect(itar.authFlag).not.toBeNull();
  });
});

describe('isReadable', () => {
  const clean = 'About us\n\n' + 'We build tools for teams. '.repeat(40) + '\n\nDuties\n- Build\n- Test\n\n';
  it('accepts normal text and rejects text that is mostly walls or giant bullets', () => {
    expect(isReadable(formatDescription('About\n\nWe build things.\n\n- One\n- Two'))).toBe(true);
    expect(isReadable(formatDescription('word '.repeat(300)))).toBe(false);
    expect(isReadable(formatDescription('Duties\n- ' + 'word '.repeat(150)))).toBe(false);
    expect(isReadable([])).toBe(false);
  });

  it('keeps a clean post that has one long block in it', () => {
    const text = clean.repeat(3) + 'Benefits\n- ' + 'You may be eligible for bonuses and more. '.repeat(16);
    expect(isReadable(formatDescription(text))).toBe(true);
  });
});

describe('what counts as a heading', () => {
  const headings = (raw: string): string[] =>
    formatDescription(raw).filter(b => b.kind === 'heading').map(b => b.text ?? '');

  it('treats "Label: value" lines as fields, not section titles', () => {
    expect(headings('Location: Bland, Virginia\n\nJob ID: R0143634\n\nWe build things.')).toEqual([]);
  });

  it('accepts short titles, including ones written with trailing dots', () => {
    expect(headings('Position Summary...\n\nWe build things.\n\nResponsibilities:\n- Build')).toEqual([
      'Position Summary', 'Responsibilities',
    ]);
  });

  it('keeps long lead-in sentences that end in a colon as text', () => {
    expect(headings('Additional compensation for certain positions may also include:\n- Regional pay')).toEqual([]);
  });

  it('never makes a list of subjects or a run-on lead-in into a title', () => {
    expect(headings('Mathematics, Computer Science, Biology, Chemistry, or Physics\nMore text.')).toEqual([]);
    expect(headings('This internship supports multiple technical tracks, including\nRobotics and AI.')).toEqual([]);
  });

  it('drops a bracketed tag at the start of a title', () => {
    expect(headings('【For Pay Transparency】Compensation Description (Hourly) - Campus Intern\nThe pay is $40/hr.'))
      .toEqual(['Compensation Description (Hourly) - Campus Intern']);
  });

  it('never makes an address or a long line with a section word into a title', () => {
    expect(headings('2500 TIFFIN AVE, FINDLAY, OH 45840\nUnited States')).toEqual([]);
    expect(headings('Have an interest in sales and the ability to demonstrate leadership skills\nMore text.')).toEqual([]);
  });

  it('drops sentences that only pointed at a link, and leftover markup', () => {
    const text = (value: string): string => JSON.stringify(formatDescription(value));
    const cleaned = text('We build robots.\n\n###\n\n* * *\n\n.\n\nTo learn about your right to work click here.\n\nApply today. Learn more at https://example.com/jobs.\n\nPowered by SmartRecruiters - Candidate Privacy Policy');
    for (const gone of ['###', '* *', 'click here', 'Learn more', 'Powered by']) expect(cleaned).not.toContain(gone);
    expect(cleaned).toContain('We build robots.');
    expect(cleaned).toContain('Apply today.');
  });

  it('keeps real sentences that end in "here"', () => {
    const cleaned = JSON.stringify(formatDescription('You are welcome here.\n\nYour ideas matter here.'));
    expect(cleaned).toContain('You are welcome here.');
    expect(cleaned).toContain('Your ideas matter here.');
  });
});

it('drops fields nobody filled in, along with their headings', () => {
  const block = (kind: 'heading' | 'paragraph' | 'list', value: string | string[]) => ({ kind, category: 'other', ...(Array.isArray(value) ? { items: value } : { text: value }) }) as Parameters<typeof pruneHeadings>[0][number];
  expect(pruneHeadings([block('heading', 'Travel'), block('paragraph', 'UNAVAILABLE'), block('heading', 'Skills'), block('list', ['undefined', 'Python', 'N/A']),
    block('heading', 'Shift'), block('list', ['n/a'])])).toEqual([block('heading', 'Skills'), block('list', ['Python'])]);
});
