import { describe, expect, it } from 'vitest';
import { readAsks } from './asks';

const POSTING = `About us
We build rockets.
Requirements
- Currently pursuing a BS in Mechanical or Aerospace Engineering
- Experience with SolidWorks or CATIA
- Strong communication skills
- Familiarity with GD&T and tolerance stack-ups
Preferred Qualifications
- Experience with FEA tools such as Ansys
- Participation in a rocketry or Formula SAE team
Benefits
- 401K retirement plan with company matching program
- Eleven paid holidays
Equal opportunity employer. We do not discriminate.`;

describe('readAsks', () => {
  const asks = readAsks(POSTING);
  it('keeps every ask, required and preferred apart', () => {
    expect(asks.filter((a) => a.kind === 'must').map((a) => a.text)).toEqual(['Experience with SolidWorks or CATIA', 'Familiarity with GD&T and tolerance stack-ups']);
    expect(asks.filter((a) => a.kind === 'nice').map((a) => a.text)).toEqual(['Experience with FEA tools such as Ansys', 'Participation in a rocketry or Formula SAE team']);
  });
  it('marks eligibility and qualities nobody can show on a page', () => {
    expect(asks.find((a) => a.text.startsWith('Currently pursuing'))?.kind).toBe('gate');
    expect(asks.find((a) => a.text.startsWith('Strong communication'))?.kind).toBe('soft');
  });
  it('leaves out perks and legal text', () => {
    expect(asks.some((a) => /401K|holidays|discriminate/i.test(a.text))).toBe(false);
  });
  it('reads nothing from nothing', () => {
    expect(readAsks(null)).toEqual([]);
    expect(readAsks('We are a great company. Apply today!')).toEqual([]);
  });
});

// Real postings' shapes (shortened) that the first reading got wrong; checked by hand in the Dec 29 audit.
const kinds = (text: string) => Object.fromEntries(readAsks(text).map((a) => [a.text, a.kind]));

describe('readAsks on real-world postings', () => {
  it('reads "We prefer:" style headings as preferred and "Additional Requirements" as required', () => {
    const k = kinds(`Qualifications We Prefer:
- Basic experience with DOORS, JIRA, JAMA, and data capture tools
What We Prefer:
- Engineer in Training (EIT) certification
Additional Requirements
- Must be willing to work extended hours and weekends as needed`);
    expect(k['Basic experience with DOORS, JIRA, JAMA, and data capture tools']).toBe('nice');
    expect(k['Engineer in Training (EIT) certification']).toBe('nice');
    expect(k['Must be willing to work extended hours and weekends as needed']).toBe('gate');
  });

  it('marks "desirable", "is ideal", "a strong asset" and "preffered" as preferred, but not when also required', () => {
    const k = kinds(`Requirements
- Experience with machining processes is desirable
- Experience with Python, R, dbt, Snowflake is ideal
- Prior internship or case competition experience is a strong asset
- Understanding of Functional Safety (ISO 26262) principles, preffered
- Thorough experience with Python (required) and C++ (desired)`);
    expect(Object.values(k).slice(0, 4)).toEqual(['nice', 'nice', 'nice', 'nice']);
    expect(k['Thorough experience with Python (required) and C++ (desired)']).toBe('must');
  });

  it('splits a line that holds a required and a preferred ask', () => {
    const k = kinds(`Required Skills and Experience:
- Proficiency in Microsoft Excel and PowerPoint; familiarity with financial modeling or industry research platforms a plus
- Comfortable using Microsoft Excel, PowerPoint, Word, and Teams. Experience with Power BI or Tableau is helpful but not required.`);
    expect(k['Proficiency in Microsoft Excel and PowerPoint']).toBe('must');
    expect(k['familiarity with financial modeling or industry research platforms a plus']).toBe('nice');
    expect(k['Comfortable using Microsoft Excel, PowerPoint, Word, and Teams']).toBe('must');
    expect(k['Experience with Power BI or Tableau is helpful but not required']).toBe('nice');
  });

  it('keeps skill lines that look like duties or perks to the old rules', () => {
    const k = kinds(`Qualifications
- Working towards a degree in mechanical engineering or similar discipline is required.
- Maintain a minimum 3.0 cumulative GPA
- Building Information Modeling (BIM): Autodesk Revit, Civil 3D, and Navisworks
- Experience using a vector network analyzer, spectrum analyzer, or oscilloscope
- Experience capturing schematics using a CAD tool (Eagle, Mentor Graphics, etc.)
- 3-5 years’ experience in Corporate Finance, Private and/or Public Equity Investing
- Matlab
Bonus: Familiarity with B2B SaaS or AI technologies`);
    expect(k['Working towards a degree in mechanical engineering or similar discipline is required']).toBe('gate');
    expect(k['Maintain a minimum 3.0 cumulative GPA']).toBe('gate');
    expect(k['Building Information Modeling (BIM): Autodesk Revit, Civil 3D, and Navisworks']).toBe('must');
    expect(k['Experience using a vector network analyzer, spectrum analyzer, or oscilloscope']).toBe('must');
    expect(k['Experience capturing schematics using a CAD tool (Eagle, Mentor Graphics, etc)']).toBe('must');
    expect(k['3-5 years’ experience in Corporate Finance, Private and/or Public Equity Investing']).toBe('must');
    expect(k.Matlab).toBe('must');
    expect(k['Familiarity with B2B SaaS or AI technologies']).toBe('nice');
  });

  it('marks place, hours, standing and service as eligibility', () => {
    const k = kinds(`Minimum Qualifications
- Junior or Senior standing in a 4-year Mechanical Engineering program
- Completed at least 2 years of course work in current program
- Willing to work from Tukwila, Washington
- Able to work onsite in Palo Alto, CA
- Active-duty service member approved to participate in the SkillBridge program
- Age 18 or older at the start of the internship
- Current enrollment in a Mechanical Engineering degree-seeking program at the Bachelor’s level
- Experience with motion control, motor drivers, or servo systems
- Interest in brand partnerships, sponsorships, sports, or gaming`);
    for (const t of ['Junior or Senior standing in a 4-year Mechanical Engineering program', 'Completed at least 2 years of course work in current program', 'Willing to work from Tukwila, Washington', 'Able to work onsite in Palo Alto, CA', 'Active-duty service member approved to participate in the SkillBridge program', 'Age 18 or older at the start of the internship', 'Current enrollment in a Mechanical Engineering degree-seeking program at the Bachelor’s level']) expect(k[t]).toBe('gate');
    expect(k['Experience with motion control, motor drivers, or servo systems']).toBe('must');
    expect(k['Interest in brand partnerships, sponsorships, sports, or gaming']).toBe('soft');
  });

  it('marks team, communication and interest lines as qualities, and keeps tool lines as skills', () => {
    const k = kinds(`Requirements
- Ability to work in a highly collaborative team environment
- Strong verbal and written communication skills in English
- Ability to manage multiple priorities and meet project deadlines
- You’re collaborative, building relationships and openly welcoming approaches
- Passion for solving problems by leveraging data
- Comfortable working with the Linux OS and embedded development environments
- Participation in a rocketry or Formula SAE team
- Exposure to magnetic recording, HDD systems, or digital communications channels`);
    expect(k['Ability to work in a highly collaborative team environment']).toBe('soft');
    expect(k['Strong verbal and written communication skills in English']).toBe('soft');
    expect(k['Ability to manage multiple priorities and meet project deadlines']).toBe('soft');
    expect(k['You’re collaborative, building relationships and openly welcoming approaches']).toBe('soft');
    expect(k['Passion for solving problems by leveraging data']).toBe('soft');
    expect(k['Comfortable working with the Linux OS and embedded development environments']).toBe('must');
    expect(k['Participation in a rocketry or Formula SAE team']).toBe('must');
    expect(k['Exposure to magnetic recording, HDD systems, or digital communications channels']).toBe('must');
  });

  it('leaves out program perks, company slogans, legal notices and application steps under any heading', () => {
    const asks = readAsks(`What you'll experience:
- Hardware Testing: Assist in executing verification test procedures.
What you bring to the table:
- Experience with Python
Why Join Nidec?
- Gain real-world audit and accounting experience
About Entrust
- Flexibility: Life is all about balance. We offer flexible options that fit your lifestyle.
Additional Information
All your information will be kept confidential according to EEO guidelines.
For Los Angeles County (unincorporated) Candidates:
1. Interacting and occasionally having unsupervised contact with internal/external clients and/or colleagues;
3. Exercising sound judgment.
To apply
- Transcript – may be unofficial
- Thoughtful responses to our application questions
This posting is expected to remain open for at least seven days after it was posted on December 9, 2026.`);
    expect(asks.map((a) => a.text)).toEqual(['Experience with Python']);
  });

  it('reads a list whose heading ends in a question mark, or that has no heading but opens with who may apply', () => {
    const rbc = readAsks(`WHAT DO YOU NEED TO SUCCEED?
- Proficient with the use of Microsoft Word, Excel, PowerPoint and Outlook
- Technical knowledge of programming/coding languages preferred
WHAT’S IN IT FOR YOU?
- Direct exposure and hands-on experience including opportunities to do challenging work`);
    expect(rbc).toEqual([{ text: 'Proficient with the use of Microsoft Word, Excel, PowerPoint and Outlook', kind: 'must' }, { text: 'Technical knowledge of programming/coding languages preferred', kind: 'nice' }]);
    const amazon = kinds(`A day in the life
You will work on site with the team.

- Are 18 years of age or older
- Currently enrolled in a bachelor’s degree program with a graduation date between December 2027 and June 2028
- Experience with analytics or CRM tools such as Excel, SQL, or HubSpot`);
    expect(amazon['Are 18 years of age or older']).toBe('gate');
    expect(amazon['Experience with analytics or CRM tools such as Excel, SQL, or HubSpot']).toBe('must');
  });

  it('joins hard-wrapped lines and splits glued ones', () => {
    const k = kinds(`Qualifications
- You have strong programming skills, with experience in at least one language such as
Python, C++, Go, or Rust.
- Experience with deep learning frameworks Intent to return to degree program after the internship`);
    expect(k['You have strong programming skills, with experience in at least one language such as Python, C++, Go, or Rust']).toBe('must');
    expect(k['Experience with deep learning frameworks']).toBe('must');
    expect(k['Intent to return to degree program after the internship']).toBe('gate');
  });

  it('finds asks written as plain sentences when there is no list at all', () => {
    const k = kinds(`We are a property management firm in Austin. The intern will help our accounting team close the books each month.
Experience with Yardi preferred. CPA is a plus. Candidates must have a degree in accounting or finance. We offer a fun culture.`);
    expect(k['Experience with Yardi preferred']).toBe('nice');
    expect(k['CPA is a plus']).toBe('nice');
    expect(k['Candidates must have a degree in accounting or finance']).toBe('gate');
    expect(Object.keys(k)).toHaveLength(3);
  });
});
