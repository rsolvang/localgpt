export const TEXT_EXT = new Set(
  'txt md markdown csv tsv json yaml yml xml html css js jsx ts tsx py rb go rs java kt swift c h cpp hpp cs php sh sql toml ini log tex'.split(' '),
);
/** Audio, plus containers that are usually voice notes or recordings (mp4, 3gp, webm): all go to Whisper. */
export const AUDIO_EXT = new Set('m4a m4b mp4 aac mp3 mpga mpeg wav wave ogg oga opus flac amr awb 3gp 3gpp 3ga webm weba wma aif aiff aifc caf mka'.split(' '));

export type FileKind = 'text' | 'docx' | 'pdf' | 'audio' | 'unsupported';

const extOf = (name: string) => (name.includes('.') ? name.split('.').pop()!.toLowerCase() : '');

export function kindForFile(name: string, mime: string): FileKind {
  const ext = extOf(name);
  mime = mime.toLowerCase();
  if (ext === 'pdf' || mime === 'application/pdf') return 'pdf';
  if (ext === 'docx' || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'docx';
  if (AUDIO_EXT.has(ext) || mime.startsWith('audio/') || mime === 'application/ogg') return 'audio';
  if (TEXT_EXT.has(ext) || mime.startsWith('text/')) return 'text';
  return 'unsupported';
}

const MIME_EXT: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/mp4a-latm': 'm4a',
  'audio/aac': 'aac',
  'audio/x-aac': 'aac',
  'audio/ogg': 'ogg',
  'application/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/vnd.wave': 'wav',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/amr': 'amr',
  'audio/amr-wb': 'awb',
  'audio/3gpp': '3gp',
  'audio/webm': 'webm',
  'audio/x-ms-wma': 'wma',
  'audio/aiff': 'aiff',
  'audio/x-aiff': 'aiff',
  'audio/x-caf': 'caf',
  'video/mp4': 'mp4',
  'video/3gpp': '3gp',
  'video/webm': 'webm',
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/json': 'json',
  'text/plain': 'txt',
  'application/octet-stream': 'bin',
};

export const extForMime = (mime: string) => {
  const m = mime.toLowerCase().split(';')[0].trim();
  const sub = m.split('/')[1]?.split('+')[0] ?? '';
  return MIME_EXT[m] ?? (/^[a-z0-9.-]+$/.test(sub) ? sub : 'bin');
};

/** Shared content:// files often have no (or a bogus) extension: derive one from the mime so the kind and upload name are right. */
export function nameForFile(name: string | null | undefined, mime: string) {
  const base = name?.trim() || 'shared';
  const ext = extOf(base);
  const want = extForMime(mime);
  if (ext && (ext === want || kindForFile(base, '') !== 'unsupported' || want === 'bin')) return base;
  return `${base}.${want}`;
}

const WHISPER_EXT: Record<string, string> = { opus: 'ogg', m4b: 'm4a', '3gp': 'mp4', '3gpp': 'mp4', '3ga': 'mp4', wave: 'wav', weba: 'webm', aif: 'aiff', aifc: 'aiff' };

/** Upload name for Whisper: OpenAI-style servers check the extension, so use the closest one they accept for the same container. */
export function whisperName(name: string) {
  const ext = extOf(name);
  return WHISPER_EXT[ext] ? `${name.slice(0, -ext.length)}${WHISPER_EXT[ext]}` : name;
}

/** Whisper time for a file: long recordings need far more than a dictation clip (90 s, +1 min per MB, max 30 min). */
export const transcribeTimeout = (bytes: number) => Math.min(30 * 60000, Math.max(90000, (bytes / 1048576) * 60000));

const hasText = (t: string) => t.replace(/\s/g, '').length >= 20;

/** Pages (1-based) to render as images when a PDF has no usable text layer, or null if it has text. */
export function scanPlan(pages: string[], max: number): number[] | null {
  if (!pages.length || pages.join('').replace(/\s/g, '').length >= 20 * Math.max(1, pages.length)) return null;
  const blank = pages.flatMap((t, i) => (hasText(t) ? [] : [i + 1]));
  return (blank.length ? blank : pages.map((_, i) => i + 1)).slice(0, max);
}

export function bytesToB64(b: Uint8Array) {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000) as unknown as number[]);
  return btoa(s);
}

export const looksBinary = (s: string) => s.slice(0, 4096).includes('\u0000');
