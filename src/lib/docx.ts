import JSZip from 'jszip';

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Plain text from a .docx (bytes, or base64): one line per paragraph, tabs and line breaks preserved. */
export async function docxToText(data: Uint8Array | string) {
  let xml: string | undefined;
  try {
    // raw bytes skip a JS-side base64 decode of the whole file (slow on Hermes for docx with images)
    xml = await (await JSZip.loadAsync(data, { base64: typeof data === 'string' })).file('word/document.xml')?.async('string');
  } catch {}
  if (xml === undefined) throw new Error("Can't read this file");
  return xml
    .split(/<\/w:p>/)
    .map((p) =>
      p
        .replace(/<w:tab\/>/g, '\t')
        .replace(/<w:br\/>/g, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => ENT[e])
        .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)),
    )
    .join('\n')
    .replace(/^\n+|\n+$/g, '');
}
