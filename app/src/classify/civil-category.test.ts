import { describe, expect, it } from 'vitest';
import { classifyCategory } from './category-classifier';

// Real titles from the feed (Dec 2026) that were filed under civil engineering, or missed.
describe('civil engineering label', () => {
  it.each([
    ['Software Engineer, Internship - Privacy & Civil Liberties Engineering', ['swe']],
    ['Software Engineer, New Grad - Privacy & Civil Liberties Engineering', ['swe']],
    ['Civil Rights Policy Intern', ['other']],
    ['PhD Economics Intern - Structural IO, Summer 2027', ['other']],
    ['Undergraduate Summer Intern - Structural Biology and ADC Bioanalysis', ['research']],
    ['Environmental & Social Responsibility / Sustainability Internship', ['other']],
    ['Environmental, Social, and Governance Co-op - Social', ['other']],
    ['Construction Safety Intern - AECOM Hunt', ['other']],
    ['Clean Transportation Intern - Remote, US', ['other']],
    ['Power Platform Business Solutions Intern', ['other']],
  ])('does not call %s civil', (title, tags) => {
    expect(classifyCategory(title, null).category_tags).toEqual(tags);
  });

  it('does not read network traffic engineering as road traffic', () => {
    const duties = 'Responsibilities\n\n- Conduct development and research work on Network Traffic Engineering platforms to optimize global traffic control and network bandwidth management';
    expect(classifyCategory('Research Intern - SDN Traffic Intelligence & Control', duties).category_tags).not.toContain('civil');
    expect(classifyCategory('Summer Intern', duties).category_tags).not.toContain('civil');
  });

  it('does not read structural or environmental test work as civil', () => {
    const duties = 'Responsibilities\n\n- Support structural and thermal analyses to verify durability, strength, and temperature-control performance\n'
      + '- Design and develop environmental test fixtures (vibration, temperature, and other environmental conditions)';
    expect(classifyCategory('2027 Electromechanical Engineer Intern - Rolling Meadows IL', duties).category_tags).not.toContain('civil');
  });

  it('does not let a perception job become civil because it detects roads', () => {
    const duties = 'Responsibilities\n\nYou will have the opportunity to work on advanced 2D image and 3D point cloud models for object and panoptic detection, focusing on urban and roadway features such as traffic lights, utility poles, curbs.';
    expect(classifyCategory('Perception Intern', duties).category_tags).not.toContain('civil');
  });

  it.each([
    'GIS Intern',
    'GIS Co-op (Real Estate)',
    'GIS Analyst Intern',
    'Geographical Information System Intern',
    'Geographic Information Systems Intern - GIS, Utilities',
  ])('files the mapping job %s under data, not civil', title => {
    expect(classifyCategory(title, null).category_tags).toEqual(['data-ml']);
  });

  it('keeps civil when a GIS title also names environmental work', () => {
    expect(classifyCategory('Environmental GIS Intern', null).category_tags).toContain('civil');
  });

  it.each([
    'Civil Engineering Intern',
    'Student Engineering Intern (Civil)',
    'New Graduate Engineer, Civil/Structural (Starship)',
    'Civil Site Design Engineers',
    'Intern Structural/Architectural Engineer - Summer 2027',
    'Structural Dam Safety Engineer Intern',
    'Traffic Engineer Intern',
    'Intern Engineer: Highway and Traffic - Summer 2027',
    'Intern Engineer: Bridge Design - Summer 2027',
    'Intern Engineer: Bridge Inspection - Summer 2027',
    'Intern Bridge/Structure Engineer (Summer 2027)',
    'Construction Engineering & Inspection Intern (Co-Op)',
    'Construction Project Manager Intern or Co-Op (Summer 2027)',
    'Construction Superintendent Intern (Summer 2027)',
    'Construction Manager Intern Spring and Summer 2027 (Bellevue, WA)',
    'Pre-Construction Manager Lifecycle Intern Spring and Summer 2027 (Bellevue, WA)',
    'New Grad Construction Rep I - Summer 2027',
    'Intern Engineer - Construction - Summer 2027',
    'FAYETTEVILLE - Transportation, Internship',
    'Transportation Intern Engineer - Summer 2027',
    'Transportation Design Intern - Texas (Summer 2027)',
    'Transit Planning Intern (Summer 2027)',
    'HOUSTON - Survey, Internship',
    'Intern/Co-op - Land Survey (Summer 2027)',
    'Water/Wastewater Engineering Intern',
    'HOUSTON - Hydrology and Hydraulics, Internship',
    'BIM Intern - Hiring Event with AECOM - Philadelphia',
    'Intern/Co-op - Environmental Permitting & Compliance (Summer 2027)',
  ])('labels %s civil', title => {
    expect(classifyCategory(title, null).category_tags).toContain('civil');
  });

  it('reads the discipline of a generic engineer title from the only degree it asks for', () => {
    const description = 'Qualifications\n\nPursuing a Bachelor\'s degree in Civil Engineering. Working toward the EIT.';
    expect(classifyCategory('Intern Engineer - Summer 2027', description)).toMatchObject({ category: 'civil', matched_rule: 'civil engineering' });
    expect(classifyCategory('New Grad Engineer I - Summer 2027', description).category).toBe('civil');
  });

  it('does not pick civil out of a list of engineering majors or for a non-engineering title', () => {
    const list = 'Qualifications\n\nPursuing a degree in Civil, Mechanical, or Electrical Engineering, or Civil Engineering.';
    expect(classifyCategory('Intern Engineer - Summer 2027', list).category).toBe('other');
    const civilOnly = 'Qualifications\n\nPursuing a degree in Civil Engineering.';
    expect(classifyCategory('Summer Intern', civilOnly).category).toBe('other');
    expect(classifyCategory('Intern - EHS Engineer - Spring or Summer 2027', civilOnly).category).toBe('other');
  });
});
