import { describe, expect, it } from 'vitest';
import { classifyCategory } from './category-classifier';
import { matchesRoleSelection } from './role-taxonomy';

describe('work and field classification', () => {
  it('does not interpret employer recruiting prose inside Job Description as intern duties', () => {
    const text = 'Job Description\n\nExample is recruiting for Design and Development Co-ops.\n\nOur strength in healthcare innovation empowers us to build solutions.';
    expect(classifyCategory('Summer Intern', text)).toMatchObject({ category: 'other', domain_tags: [] });
  });
  it('keeps hardware-in-the-loop software work in SWE', () => {
    expect(classifyCategory('Software Engineer Intern - Hardware in the Loop', null).category_tags).toEqual(['swe']);
    expect(classifyCategory('Hardware Engineer Intern - Hardware in the Loop', null).category_tags).toEqual(['hardware']);
  });
  it('files an account manager under sales, however technical the product', () => {
    const duties = 'Responsibilities\n- Design and build software-driven data center networking hardware solutions with customers\n- Develop software demos';
    expect(classifyCategory('Intern - Associate Account Manager', duties, undefined, { department: 'Sales' }).category_tags).toEqual(['sales']);
    expect(classifyCategory('Summer Associate Intern', duties, undefined, { department: 'Sales' }).category_tags).toEqual(['sales']);
    expect(classifyCategory('Safety Intern', null, 'AI/ML/Data').category).toBe('other');
  });
  it('does not create an operations profession from the use of a mechanical design', () => {
    const text = 'Responsibilities\n\nCreate mechanical designs for spacecraft launch operations.';
    expect(classifyCategory('Summer Intern', text).category_tags).toEqual(['mechE']);
  });
  it('ignores the recruiting team an internship is filed under', () => {
    for (const department of ['Emerging Talent', 'Human Resources', 'University Recruiting', 'Talent Community']) {
      expect(classifyCategory('Payment Risk Intern', null, undefined, { department }).category_tags).toEqual(['other']);
    }
    expect(classifyCategory('Human Resource Intern', null).category_tags).toEqual(['people']);
  });
  it.each([
    ['Personal Trainer Internship', 'Conduct research on exercise plans.\n\nResearch client goals.'],
    ['Landscape Architecture Intern', 'Develop software models of the site.\n\nPrepare civil drawings with software.'],
    ['Customer Experience Associate', 'Use software tools to help customers.'],
    ['Leadership Intern', 'Ensure compliance with company policy.'],
  ])('does not label %s from a passing word in its duties', (title, duties) => {
    expect(classifyCategory(title, `Responsibilities\n\n${duties}`).category_tags).toEqual(['other']);
  });
  it.each([
    ['Data Science Intern', ['data-ml']],
    ['Software Engineer Intern, Robotics', ['swe']],
    ['Robotics Intern', ['mechE']],
    ['Manufacturing Intern', ['mechE']],
    ['Applied Science Internship - Student Science Recruiting', ['data-ml']],
    ['Intern - Environmental (Summer 2027)', ['civil']],
    ['Environmental, Health & Safety Intern', ['other']],
  ])('labels %s by the job it names', (title, tags) => {
    expect(classifyCategory(title, null).category_tags).toEqual(tags);
  });
  it('leaves broad design and laboratory activities unresolved without occupational evidence', () => {
    const text = 'Responsibilities\n\nPerform testing and validation to support product design.\n\nAssist in developing laboratory testing.';
    expect(classifyCategory('Summer Intern', text).category).toBe('other');
  });
  it('does not turn preferred skills or employer prose into duties after section extraction', () => {
    expect(classifyCategory('Summer Intern', 'Preferred qualifications\n\nBuild software with Python.').category).toBe('other');
    expect(classifyCategory('Summer Intern', 'About us\n\nBuild software for aerospace customers.').category).toBe('other');
    expect(classifyCategory('Summer Intern', 'Responsibilities\n\nBuild avionics software.'))
      .toMatchObject({ category: 'swe', domain_tags: ['aerospace'], confidence: 'medium' });
  });
  it('keeps avionics software out of core aerospace engineering', () => {
    const role = classifyCategory('Avionics Software Engineer Intern', null);
    expect(role.category_tags).toEqual(['swe']);
    expect(role.domain_tags).toContain('aerospace');
    expect(matchesRoleSelection(role.category_tags, role.domain_tags, new Set(['aero']), new Set())).toBe(false);
    expect(matchesRoleSelection(role.category_tags, role.domain_tags, new Set(['swe']), new Set(['aerospace']))).toBe(true);
    expect(matchesRoleSelection(role.category_tags, role.domain_tags, new Set(['swe']), new Set(['quant']))).toBe(false);
  });

  it('distinguishes quant developers from quant researchers without losing their field', () => {
    const dev = classifyCategory('Quantitative Developer Intern', null);
    const research = classifyCategory('Quantitative Research Intern', null);
    expect(dev.category_tags).toEqual(['swe']);
    expect(research.category_tags).toEqual(['quant']);
    for (const role of [dev, research]) {
      expect(matchesRoleSelection(role.category_tags, role.domain_tags, new Set(), new Set(['quant']))).toBe(true);
    }
    expect(matchesRoleSelection(research.category_tags, research.domain_tags, new Set(['swe']), new Set(['quant']))).toBe(false);
  });

  it.each([
    ['Software Engineer (Flight Systems) Intern', 'swe', 'aerospace'],
    ['FPGA Engineer - High Frequency Trading Intern', 'hardware', 'quant'],
    ['Mechanical Engineer - Spacecraft Intern', 'mechE', 'aerospace'],
    ['Robotics Software Engineer Intern', 'swe', 'robotics'],
    ['Financial Analyst - Aerospace Intern', 'finance', 'aerospace'],
  ])('separates function and domain in %s', (title, category, domain) => {
    const result = classifyCategory(title, null);
    expect(result.category).toBe(category);
    expect(result.domain_tags).toContain(domain);
  });

  it.each([
    ['Product Management Intern', 'product'],
    ['Information Technology Intern', 'it'],
    ['Marketing Strategy Intern', 'marketing'],
    ['Talent and Recruiting Intern', 'people'],
    ['Contracts Intern - Deals', 'legal'],
    ['Back-End Engineer Intern', 'swe'],
    ['Data Analysis Intern', 'data-ml'],
    ['Technology Consulting Intern', 'consulting'],
    ['Software Engineering Intern', 'swe'],
    ['Gas Turbine Products Engineering Intern', 'mechE'],
  ])('uses independent title evidence for %s despite incorrect source metadata', (title, category) => {
    expect(classifyCategory(title, null, 'AI/ML/Data').category).toBe(category);
  });

  it('does not infer work from boilerplate or lists of acceptable majors', () => {
    const result = classifyCategory('Mechanical Engineering Intern',
      'We are a software company serving aerospace and finance. Applicants may study computer science, electrical engineering or mechanical engineering.');
    expect(result.category_tags).toEqual(['mechE']);
    expect(result.domain_tags).toEqual([]);
  });

  it('uses responsibility evidence for a vague title', () => {
    const result = classifyCategory('Summer Intern',
      'Responsibilities: You will develop flight software for spacecraft.');
    expect(result.category_tags).toEqual(['swe']);
    expect(result.domain_tags).toContain('aerospace');
    expect(result.confidence).toBe('medium');
    expect(result.evidence.some(e => e.source === 'description' && e.text.includes('flight software'))).toBe(true);
  });

  it('does not guess SWE for ambiguous systems, QA, or applications engineering', () => {
    for (const title of ['Systems Engineering Intern', 'Quality Assurance Intern', 'Applications Engineer Intern']) {
      expect(classifyCategory(title, null).category).toBe('other');
    }
  });

  it('matches alternatives within an axis and requires both axes', () => {
    expect(matchesRoleSelection(['hardware'], ['quant'], new Set(['swe', 'hardware']), new Set(['aerospace', 'quant']))).toBe(true);
    expect(matchesRoleSelection(['swe'], [], new Set(['swe']), new Set(['quant']))).toBe(false);
    expect(matchesRoleSelection(['other'], [], new Set(), new Set())).toBe(true);
  });

  it('uses source Quant as field evidence for an explicitly named software role', () => {
    const result = classifyCategory('Software Engineer Intern', null, 'Quant');
    expect(result.category_tags).toEqual(['swe']);
    expect(result.domain_tags).toContain('quant');
    expect(result.evidence).toContainEqual(expect.objectContaining({ axis: 'field', value: 'quant', source: 'source-category' }));
  });

  it.each(['Trading Intern', 'Quantitative Research Intern', 'Quantitative Analyst Intern'])('includes %s when browsing the Quant field', title => {
    expect(classifyCategory(title, null).domain_tags).toContain('quant');
  });

  it('uses a structured department to disambiguate a generic title', () => {
    expect(classifyCategory('Intern', null, undefined, { department: 'Software Engineering - Avionics' }))
      .toMatchObject({ category: 'swe', domain_tags: ['aerospace'], confidence: 'medium' });
  });

  it('does not let a fallback override a standalone title discipline', () => {
    expect(classifyCategory('Aerospace Intern', null, 'Software').category).toBe('aero');
  });

  it.each(['Software Engineering Program Manager Intern', 'Software Engineering Recruiter Intern'])('does not confuse the team with the work in %s', title => {
    expect(classifyCategory(title, null).category_tags).not.toContain('swe');
  });

  it('does not infer a job function from the subject of research', () => {
    expect(classifyCategory('UX Research Intern', null).category_tags).toEqual(['design']);
    expect(classifyCategory('Equity Research Intern', null).category_tags).toEqual(['finance']);
  });

  it.each([
    'We build software for aerospace customers.',
    'Our team develops software for quantitative trading.',
    'You will not develop software or flight systems.',
  ])('does not treat employer activity or negated duties as role evidence: %s', description => {
    expect(classifyCategory('Summer Intern', description).category).toBe('other');
    expect(classifyCategory('Summer Intern', description).domain_tags).toEqual([]);
  });
});
