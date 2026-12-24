import { isTauri } from '@/lib/platform';

/** Asks where to put the PDF. Returns the name it was saved under, or null when they changed their mind. */
export async function savePdf(name: string, bytes: Uint8Array): Promise<string | null> {
  if (isTauri()) {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<string | null>('studio_save_pdf', { name, bytes: Array.from(bytes) });
  }
  const url = URL.createObjectURL(new Blob([bytes.slice()], { type: 'application/pdf' })), a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return name;
}

/** Recruiters see this name, so it leads with the person. */
export function pdfName(person: string, company = ''): string {
  const clean = (s: string): string => s.replace(/[/\\:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return `${[`${clean(person)} Resume`.trim(), clean(company)].filter(Boolean).join(' - ').slice(0, 110)}.pdf`;
}
