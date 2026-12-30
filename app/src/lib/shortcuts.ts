const mac = /mac/i.test(navigator.platform || navigator.userAgent);
const MOD = mac ? '⌘' : 'Ctrl';

export interface ShortcutGroup { label: string; keys: [string[], string][] }
/** Everything the keyboard can do, as Settings and the "?" guide show it. */
export const SHORTCUTS: ShortcutGroup[] = [
  { label: 'Anywhere', keys: [
    [['/'], 'Search'], [[MOD, 'K'], 'Search, even while typing'], [[MOD, '1'], 'Home'], [[MOD, '2'], 'Jobs'], [[MOD, '3'], 'Studio'], [[MOD, '4'], 'Tracker'], [[MOD, ','], 'Settings'],
    [[MOD, 'Z'], 'Undo the last thing'], [[MOD, '+'], 'Larger text'], [[MOD, '–'], 'Smaller text'], [['Esc'], 'Close'], [['?'], 'Show this list'],
  ] },
  { label: 'In Jobs', keys: [
    [['↑', '↓'], 'Move through jobs'], [['Enter'], 'Read the full description'], [['←', '→'], 'Previous or next posting while reading'],
    [['S'], 'Save, or take a save back'], [['O'], 'Open the application page'], [['T'], 'Tailor your resume to it'], [['A'], 'Mark as applied'], [['X'], 'Not interested'],
  ] },
  { label: 'While tailoring', keys: [
    [['Enter'], 'Hurry the reading along, or answer a question'], [['1', '–', '9'], 'Pick an answer'], [['A'], 'Keep every change'],
    [['S'], 'Save the PDF'], [['O'], 'Open the application page'], [['N'], 'Next job'],
  ] },
];

export function isTyping(el: Element | null = document.activeElement): boolean {
  return Boolean(el && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || (el as HTMLElement).isContentEditable));
}
export const withMod = (e: KeyboardEvent): boolean => (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey;
