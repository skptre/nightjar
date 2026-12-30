import { describe, expect, it } from 'vitest';
import type { Ask } from './asks';
import { copies, evidenceFromText, onScale, scoreFit, type Evidence } from './fit-score';

const must = (text: string): Ask => ({ text, kind: 'must' });
const nice = (text: string): Ask => ({ text, kind: 'nice' });
const RESUME = `Experience
Robotics Lab, Research Assistant
• Built a navigation stack in C++ and ROS 2 for a maze robot
• Wrote Python scripts to clean sensor data from 40 test runs
• Led a team of 4 through a semester design project
Skills
Languages: Python, C++, SQL, JavaScript
Tools: Git, Linux, Docker`;
const lines = evidenceFromText(RESUME);

describe('evidenceFromText', () => {
  it('marks where each line sits', () => {
    expect(lines.find((l) => l.text.startsWith('Built'))?.where).toBe('work');
    expect(lines.find((l) => l.text.startsWith('Languages'))?.where).toBe('list');
  });
  it('reads the same however the page is spaced and bulleted', () => {
    const other = evidenceFromText(RESUME.replace(/•/g, '▪').replace(/ /g, '  ').replace(/\n/g, '\n\n'));
    expect(other.map((l) => [l.text.replace(/\s+/g, ' '), l.where])).toEqual(lines.map((l) => [l.text, l.where]));
  });
});

describe('scoreFit without a model', () => {
  it('counts a tool done in work fully, one only listed less', () => {
    const fit = scoreFit([must('Experience with C++'), must('Experience with Docker')], lines);
    expect(fit.asks[0]!.level).toBe('shown');
    expect(fit.asks[1]!.level).toBe('listed');
    expect(fit.asks[0]!.credit).toBeGreaterThan(fit.asks[1]!.credit);
  });
  it('takes any one of a choice, but every one of a list', () => {
    expect(scoreFit([must('Python, Java or Go')], lines).asks[0]!.credit).toBe(1);
    expect(scoreFit([must('Experience with Python and Kubernetes')], lines).asks[0]!.credit).toBeLessThan(0.65);
  });
  it('shows a quality by what someone did, without scoring it', () => {
    const with_ = scoreFit([must('Experience with Rust'), must('Demonstrated leadership experience')], lines);
    expect(with_.asks[1]!.level).not.toBe('missing');
    const without = scoreFit([must('Experience with Rust')], lines);
    expect(with_.asked).toBeLessThanOrEqual(without.asked!);
  });
  it('leaves eligibility and soft asks out of the score', () => {
    const fit = scoreFit([must('Experience with Python'), { text: 'Must be a US citizen', kind: 'gate' }, { text: 'Team player', kind: 'soft' }], lines);
    expect(fit.counted).toBe(1);
  });
  it('gives no score when there is nothing to check and no model', () => {
    expect(scoreFit([], lines).score).toBeNull();
  });
  it('does not let one met ask make a perfect fit', () => {
    expect(scoreFit([must('Experience with Python')], lines).asked).toBeLessThan(80);
  });
  it('scores lower when the proof is taken out', () => {
    const asks = [must('Experience with ROS'), must('Experience with Python'), nice('Experience with Docker')];
    const fewer: Evidence[] = lines.filter((l) => !/ROS|Python/.test(l.text));
    expect(scoreFit(asks, fewer).score!).toBeLessThan(scoreFit(asks, lines).score!);
  });
});

describe('a resume that copies the posting', () => {
  it('spots a line that repeats an ask', () => {
    expect(copies('Experience with embedded systems and RTOS development', 'Experience with embedded systems and RTOS development')).toBe(true);
    expect(copies('Experience with embedded systems', 'Built firmware for a drone flight controller')).toBe(false);
  });
  it('gives pasted asks no more than a list would', () => {
    const asks = [must('Hands-on experience with Kubernetes clusters'), must('Experience with Terraform and AWS')];
    const pasted = evidenceFromText(`${RESUME}\n• Hands-on experience with Kubernetes clusters\n• Experience with Terraform and AWS`);
    expect(scoreFit(asks, pasted).asks.every((a) => a.level !== 'shown')).toBe(true);
  });
});

describe('onScale', () => {
  it('keeps order and puts the bands where people read them', () => {
    expect(onScale(0)).toBe(0);
    expect(onScale(47)).toBe(70);
    expect(onScale(39)).toBe(50);
    expect(onScale(30)).toBeLessThan(onScale(31));
    expect(onScale(100)).toBe(100);
  });
});

describe('a posting with nothing to check', () => {
  it('can be a good match from background alone, never a strong one', () => {
    const v = (x: number): Float32Array => { const a = new Float32Array(4); a[0] = x; a[1] = Math.sqrt(1 - x * x); return a; };
    const fit = scoreFit([], lines, { asks: [], lines: lines.map(() => v(1)), title: v(1), posting: v(1) });
    expect(fit.background).toBe(100);
    expect(fit.score).toBe(59);
  });
});

describe('what can count as shown', () => {
  it('a job title alone is partly at most', () => {
    const head = evidenceFromText('Experience\nRobotics Lab, Research Assistant\n• Wrote Python scripts');
    const fit = scoreFit([must('Experience with robotics research')], head);
    expect(fit.asks[0]!.level).not.toBe('shown');
  });
  it('a posting with one or two asks can be good, not strong', () => {
    expect(scoreFit([must('Experience with Python')], lines).score!).toBeLessThanOrEqual(69);
  });
});
