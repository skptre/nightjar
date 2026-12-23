// A small CSV reader for files people bring from elsewhere: Excel, Google Sheets,
// Numbers and other trackers. It copes with quotes, line breaks inside cells, the
// semicolons and tabs some regions use, and files that aren't UTF-8.

/** Text of a file, whatever a spreadsheet saved it as. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, ''); }
  // Older Excel saves "CSV" in the Windows alphabet, where é is a single byte.
  catch { return new TextDecoder('windows-1252').decode(bytes); }
}

/** The separator that splits the header into the most cells, ignoring anything in quotes. */
function separatorOf(text: string): string {
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    else if (!quoted && (char === '\n' || char === '\r')) break;
    else if (!quoted && char in counts) counts[char]!++;
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]![0];
}

export function parseCsv(input: string): string[][] {
  // Excel can put the separator on a line of its own before the header.
  const declared = /^sep=(.)\r?\n/i.exec(input);
  const text = declared ? input.slice(declared[0].length) : input;
  const separator = declared?.[1] ?? separatorOf(text);
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  const endCell = (): void => { row.push(cell); cell = ''; };
  const endRow = (): void => { endCell(); if (row.some((value) => value.trim())) rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (char === '"' && !cell.trim()) { cell = ''; quoted = true; }
    else if (char === separator) endCell();
    else if (char === '\n' || char === '\r') { if (char === '\r' && text[i + 1] === '\n') i++; endRow(); }
    else cell += char;
  }
  if (cell || row.length) endRow();
  return rows;
}
