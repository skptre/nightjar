import { afterEach, describe, expect, it, vi } from 'vitest';
import { catchFileDrops, onTrackerFile, sendTrackerFile, takeTrackerFile, TRACKER_FILE } from './file-drop';

/** jsdom has no DragEvent, so a plain event carrying what a file drag carries. */
function drag(type: 'dragover' | 'drop', files: File[], taken = false): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files } });
  if (taken) event.preventDefault();
  return event;
}

let stop: (() => void) | undefined;
afterEach(() => { stop?.(); stop = undefined; takeTrackerFile(); });

describe('catchFileDrops', () => {
  it('never lets the window open a dropped file', () => {
    stop = catchFileDrops(() => undefined);
    const over = drag('dragover', []), drop = drag('drop', [new File(['a,b'], 'jobs.csv')]);
    window.dispatchEvent(over); window.dispatchEvent(drop);
    expect(over.defaultPrevented).toBe(true);
    expect(drop.defaultPrevented).toBe(true);
  });

  it('passes on a drop nothing else took, and leaves one a page took', () => {
    const got = vi.fn();
    stop = catchFileDrops(got);
    const file = new File(['a,b'], 'jobs.csv');
    window.dispatchEvent(drag('drop', [file], true));
    expect(got).not.toHaveBeenCalled();
    window.dispatchEvent(drag('drop', [file]));
    expect(got).toHaveBeenCalledWith(file);
  });

  it('ignores drags that carry no files, such as text', () => {
    const got = vi.fn();
    stop = catchFileDrops(got);
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { types: ['text/plain'], files: [] } });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(got).not.toHaveBeenCalled();
  });
});

describe('tracker files', () => {
  it('knows what the import takes or explains', () => {
    for (const name of ['jobs.csv', 'Jobs.TSV', 'export.json', 'tracker.xlsx', 'huntr.zip']) expect(TRACKER_FILE.test(name)).toBe(true);
    for (const name of ['resume.pdf', 'resume.docx', 'photo.png']) expect(TRACKER_FILE.test(name)).toBe(false);
  });

  it('waits for the Tracker, and is taken once', () => {
    const heard = vi.fn();
    const off = onTrackerFile(heard);
    const file = new File(['a,b'], 'jobs.csv');
    sendTrackerFile(file);
    off();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(takeTrackerFile()).toBe(file);
    expect(takeTrackerFile()).toBeNull();
  });
});
