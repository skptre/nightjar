import { describe, expect, it } from 'vitest';
import { formatLocation, locationMatches, locationSummary, postingLocations } from './location';

// Real strings from the live feed.
describe('formatLocation', () => {
  it.each([
    ['2200 Ross Ave, Suite 2550, Dallas, TX 75201', 'Dallas, TX'],
    ['777 Main St., Suite 1900, Fort Worth, Texas 76102', 'Fort Worth, TX'],
    ['1111 Metropolitan Avenue, Suite 250, \u200bCharlotte, North Carolina 28204', 'Charlotte, NC'],
    ['1902 Miller Trunk Hwy, Duluth,MN 55811-1810', 'Duluth, MN'],
    ['1001 13th St S, Virginia,MN 55792-3254', 'Virginia, MN'],
    ['6105 Tennyson Pkwy, Suite 300, Plano TX 75024', 'Plano, TX'],
    ['175 W. Jackson Blvd Chicago, IL 60604', 'Chicago, IL'],
    ['Seattle 400 Dexter - WA - US', 'Seattle, WA'],
    ['201 Spear Street, San Francisco, CA, USA', 'San Francisco, CA'],
  ])('drops the street address: %s', (raw, expected) => expect(formatLocation(raw)).toBe(expected));

  it.each([
    ['Los Angeles, CA', 'Los Angeles, CA'],
    ['Austin, Texas, United States', 'Austin, TX'],
    ['New York, New York, USA, United States', 'New York, NY'],
    ['New York, United States', 'New York, NY'],
    ['Washington, District of Columbia, United States', 'Washington, DC'],
    ['San Antonio, TEXAS, us', 'San Antonio, TX'],
    ['El Cajon CA, USA', 'El Cajon, CA'],
    ['US, MA, Chelmsford, Elizabeth', 'Chelmsford, MA'],
    ['United States, Washington, Redmond', 'Redmond, WA'],
    ['Raleigh, US, North Carolina', 'Raleigh, NC'],
    ['USA - New Jersey - Rahway', 'Rahway, NJ'],
    ['USA-MI-Ann Arbor-KLA', 'Ann Arbor, MI'],
    ['USA HI Schofield', 'Schofield, HI'],
    ['USA_NC_Holly Springs_161 Tradition Trail, United States of America', 'Holly Springs, NC'],
    ['USA MD Windsor Mill  - 2270 Rolling Run Dr (MDS070)', 'Windsor Mill, MD'],
    ['United States-California-Manhattan Beach', 'Manhattan Beach, CA'],
    ['CA - Irvine', 'Irvine, CA'],
    ['Cambridge Crossing - MA - US', 'Cambridge Crossing, MA'],
    ['Arlington County, Arlington, VA', 'Arlington, VA'],
    ['North America/USA/Missouri/St. Louis - CCP, MO', 'St. Louis, MO'],
    ['Melville_NY, United States of America', 'Melville, NY'],
  ])('reads every order and separator the same way: %s', (raw, expected) => expect(formatLocation(raw)).toBe(expected));

  it.each([
    ['(USA) IA FORT DODGE 00886 WM SUPERCENTER', 'Fort Dodge, IA'],
    ['(USA) Hula Building Bentonville AR Home Office', 'Bentonville, AR'],
    ['(USA) WASHINGTON DC GOVERNMENT AFFAIRS DC WASHINGTON Home Office', 'Washington, DC'],
    ['US-IA-CEDAR RAPIDS-131 ~ 5450 C Ave NE ~ BLDG 131', 'Cedar Rapids, IA'],
    ['US-TX-MCKINNEY-513PW ~ 2501 W University Dr ~ PW BLDG', 'McKinney, TX'],
    ['Boise, ID - Main Site', 'Boise, ID'],
    ['Louisville, CO (Taylor) - CO_CL1', 'Louisville, CO'],
    ['East Brunswick (NJ233)', 'East Brunswick, NJ'],
    ['Boston (1001 Boylston Street)', 'Boston, MA'],
    ['San Francisco Office', 'San Francisco, CA'],
  ])('drops site and store codes: %s', (raw, expected) => expect(formatLocation(raw)).toBe(expected));

  it.each(['Red Bank, NJ', 'Farmers Branch, TX', 'Federal Way, WA', 'Sioux Center, IA', 'Peru, IN', 'Kansas City, MO', 'King of Prussia, PA', 'Winston-Salem, NC'])(
    'keeps real towns that look like something else: %s', (place) => expect(formatLocation(place)).toBe(place));

  it.each([
    ['Toronto, ON, Canada', 'Toronto, Canada'],
    ['London, England, United Kingdom', 'London, United Kingdom'],
    ['Madrid, MD, es', 'Madrid, Spain'],
    ['Freiburg im Breisgau, Germany', 'Freiburg im Breisgau, Germany'],
    ['Remote in USA', 'Remote'],
    ['Remote - Virginia', 'Remote, VA'],
    ['Remote in Germany', 'Remote, Germany'],
    ['Florida, United States', 'Florida'],
    ['Office - USA - CA - Headquarters', 'California'],
    ['United States', 'United States'],
    ['Utica', 'Utica'],
  ])('handles other countries, remote, and missing cities without guessing: %s', (raw, expected) => expect(formatLocation(raw)).toBe(expected));

  it.each(['Corporate', 'Interns', 'DNP-BoB', ''])('is empty for a label that is not a place: "%s"', (raw) => expect(formatLocation(raw)).toBe(''));
});

it('lists each place once, splitting fields that hold several', () => {
  expect(postingLocations(['New York, NY', 'New York, New York, United States', 'Boston, MA'])).toEqual(['New York, NY', 'Boston, MA']);
  expect(postingLocations(['Alameda, CA, Albuquerque, NM or Oak Ridge, TN'])).toEqual(['Alameda, CA', 'Albuquerque, NM', 'Oak Ridge, TN']);
  expect(postingLocations(['Austin, Texas, United States; San Jose, California, United States'])).toEqual(['Austin, TX', 'San Jose, CA']);
  expect(postingLocations(['United States', 'Denver, CO - US'])).toEqual(['Denver, CO']);
});

it('summarizes additional locations', () => {
  expect(locationSummary(['San Francisco, CA', 'New York, NY'])).toBe('San Francisco, CA +1');
  expect(locationSummary([], 'Remote in USA')).toBe('Remote');
  expect(locationSummary(['Corporate'])).toBe('Not listed');
  expect(locationSummary([])).toBe('Not listed');
});

it('filters by city, state code, state name or the original wording', () => {
  const dallas = ['2200 Ross Ave, Suite 2550, Dallas, TX 75201'];
  for (const query of ['dallas', 'TX', 'Texas', 'Dallas, TX', 'dallas, texas', '75201', '']) expect(locationMatches(query, dallas)).toBe(true);
  expect(locationMatches('TX', ['Office - USA - TX'])).toBe(true);
  expect(locationMatches('Boston', dallas)).toBe(false);
  expect(locationMatches('remote', [], 'Remote in USA')).toBe(true);
});
