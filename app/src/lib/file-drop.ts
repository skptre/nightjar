/**
 * Files dropped on the window. The app turns off the system's own drag and drop (tauri.conf.json), so a
 * drop reaches the page, and a drop nothing takes would make the window open the file itself, showing
 * its raw text in place of the app. Every drop stops here: a part of a page that takes files (Studio's
 * resume area) handles its own first; a tracker file dropped anywhere else goes to the Tracker's import.
 */

/** What the Tracker's import reads, or explains how to turn into something it reads (spreadsheets, zips). */
export const TRACKER_FILE = /\.(csv|tsv|txt|json|xlsx?|numbers|ods|zip)$/i;

const EVENT = 'nightjar:tracker-file';
let waiting: File | null = null;

/** Hands a dropped tracker file to the Tracker, which may not be open yet. */
export function sendTrackerFile(file: File): void {
  waiting = file;
  window.dispatchEvent(new Event(EVENT));
}

/** The dropped tracker file waiting to be imported, once. */
export function takeTrackerFile(): File | null {
  const file = waiting;
  waiting = null;
  return file;
}

/** Calls back whenever a tracker file is dropped. */
export function onTrackerFile(listener: () => void): () => void {
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}

const hasFiles = (event: DragEvent): boolean => [...(event.dataTransfer?.types ?? [])].includes('Files');

/**
 * Catches every file drop on the window. `onFile` gets a drop nothing else took.
 * Returns the function that removes the listeners.
 */
export function catchFileDrops(onFile: (file: File) => void): () => void {
  const over = (event: DragEvent): void => { if (hasFiles(event)) event.preventDefault(); };
  const drop = (event: DragEvent): void => {
    if (!hasFiles(event)) return;
    const taken = event.defaultPrevented;
    event.preventDefault();
    const file = event.dataTransfer?.files[0];
    if (!taken && file) onFile(file);
  };
  window.addEventListener('dragover', over);
  window.addEventListener('drop', drop);
  return () => { window.removeEventListener('dragover', over); window.removeEventListener('drop', drop); };
}
