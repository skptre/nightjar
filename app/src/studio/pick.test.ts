import { describe, expect, it } from 'vitest';
import { pickPage, settle, share, worth, type Bullet, type Desk } from './pick';

const b = (id: string, draft: number, at: number, text: string, tells: string[] = [], shows: string[] = [], hints: string[] = []): Bullet => ({ id, job: 'j', draft, at, text, tells, shows, hints });
const told = ['a', 'b', 'c'].map((id) => ({ id, job: 'j', text: id, worth: 3 }));
const desk = (bullets: Bullet[], was = ['Helped at the shop']): Desk => ({ bullets, told, needs: new Map([['n', 3]]), jobs: [{ id: 'j', was }], lists: [] });
const ids = (d: Desk, most?: number): string[] => (pickPage(d, most).get('j') ?? []).map((x) => x.id);

describe('picking the page', () => {
  it('takes the best parts of every draft and never ends below the best one', () => {
    const d = desk([b('p1', 0, 0, 'Fixed the label printer for the crew', ['a']), b('q1', 1, 0, 'Wrote a closing checklist still in use', ['b'], ['n']), b('q2', 1, 1, 'Stocked shelves')]);
    expect(ids(d)).toEqual(['q1', 'p1']);
    for (const n of [0, 1]) expect(worth(pickPage(d), d)).toBeGreaterThanOrEqual(worth(new Map([['j', d.bullets.filter((x) => x.draft === n)]]), d));
  });
  it('doesn’t tell one story twice', () => { expect(ids(desk([b('p1', 0, 0, 'Fixed the label printer for the crew', ['a']), b('q1', 1, 0, 'Repaired the crew’s label printer', ['a'])]))).toHaveLength(1); });
  it('would rather tell a story whole than hint at it', () => { expect(ids(desk([b('p1', 0, 0, 'Fixed a printer', [], [], ['a']), b('q1', 1, 0, 'Fixed a printer, ending daily jams', ['a'])]))).toEqual(['q1']); });
  it('keeps as many bullets as the job had, and no more than fit', () => {
    const all = [b('p1', 0, 0, 'Fixed the label printer', ['a']), b('p2', 0, 1, 'Trained five cashiers', ['b']), b('p3', 0, 2, 'Counted stock at night', ['c'])];
    expect(ids(desk(all), 2)).toHaveLength(2);
    expect(ids(desk([all[0]!, b('q', 1, 0, 'Swept floors')], ['One line', 'Another line']))).toHaveLength(2);
  });
  it('doesn’t lose that it was a team', () => { expect(ids(desk([b('p1', 0, 0, 'Built the arm', ['a']), b('q1', 1, 0, 'Built the arm with a team of four', ['a'])], ['Built an arm with a team of four']))).toEqual(['q1']); });
});
it('shares bullets out over the lines they are most like', () => {
  expect(share(['Built a maze robot', 'Traced a loose wire', 'Tested the robot weekly'], ['Built a robot for mazes', 'Tested robot'])).toEqual([['Built a maze robot'], ['Traced a loose wire', 'Tested the robot weekly']]);
  expect(share(['One'], ['a', 'b'])).toBeNull();
});

it('keeps every rewrite on the line it rewrites', () => {
  const lines = [['Made an app for shift swaps at the dining hall.'], ['Moved the menu site to a new server.'], ['Partnered with staff to sort bug reports.']];
  // Best first is another order than the page has.
  expect(settle(['Moved the menu site to a new server.', 'Sorted bug reports with staff.', 'Built a shift swap app for the dining hall.'], lines)).toEqual([['Built a shift swap app for the dining hall.'], ['Moved the menu site to a new server.'], ['Sorted bug reports with staff.']]);
  // One more than there are lines goes under the one it is closest to.
  expect(settle(['Cut menu site costs with the new server.', ...lines.flat()], lines)).toEqual([lines[0], [lines[1]![0], 'Cut menu site costs with the new server.'], lines[2]]);
  // Two that stay on one line can't leave another empty.
  expect(settle(['a one', 'b two'], [['a one', 'b two'], ['c three']])).toBeNull();
});
