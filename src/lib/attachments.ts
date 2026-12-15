import { keepWorkRunning, withBackgroundWork } from './chatBackground';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';

import type { PdfApi } from '../pdf/PdfWorker';
import { fitDocument } from './context';
import type { Attachment } from './db';
import { docxToText } from './docx';
import { kindForFile, looksBinary, scanPlan } from './extract';
import { newId } from './ids';

export const MAX_IMAGES = 8;
const MAX_BYTES = 25 * 1024 * 1024;
const MAX_EDGE = 1568;

export interface Draft {
  id: string;
  kind: 'image' | 'document';
  name: string;
  mime: string;
  size: number;
  uri: string;
  width?: number;
  height?: number;
  status: 'processing' | 'ready' | 'error';
  error?: string;
  text?: string;
  meta?: Attachment['meta'];
  /** Page renders for scanned PDFs; sent as images. */
  extraImages?: Draft[];
  /** What a processing draft is doing right now, e.g. 'Reading page 3 of 40'. */
  progress?: string;
}

export function attachmentDir() {
  const d = new Directory(Paths.document, 'attachments');
  if (!d.exists) d.create({ intermediates: true });
  return d;
}

export async function normalizeImage(uri: string, name: string): Promise<Draft> {
  return withBackgroundWork('Preparing image', () => normalizeImageImpl(uri, name));
}

async function normalizeImageImpl(uri: string, name: string): Promise<Draft> {
  const probe = await ImageManipulator.manipulate(uri).renderAsync();
  const scale = Math.min(1, MAX_EDGE / Math.max(probe.width, probe.height));
  const img =
    scale < 1
      ? await ImageManipulator.manipulate(uri)
          .resize({ width: Math.round(probe.width * scale) })
          .renderAsync()
      : probe;
  const saved = await img.saveAsync({ compress: 0.85, format: SaveFormat.JPEG });
  const id = newId();
  const dest = new File(attachmentDir(), `${id}.jpg`);
  await new File(saved.uri).move(dest);
  return {
    id,
    kind: 'image',
    name: name.replace(/\.[^.]+$/, '') + '.jpg',
    mime: 'image/jpeg',
    size: dest.size ?? 0,
    uri: dest.uri,
    width: saved.width,
    height: saved.height,
    status: 'ready',
  };
}

export async function pickImages(source: 'camera' | 'library', remaining: number): Promise<Draft[]> {
  if (remaining <= 0) return [];
  if (source === 'camera') {
    const p = await ImagePicker.requestCameraPermissionsAsync();
    if (!p.granted) throw new Error('Camera permission denied');
  }
  const opts: ImagePicker.ImagePickerOptions = {
    mediaTypes: ['images'],
    quality: 1,
    allowsMultipleSelection: source === 'library',
    selectionLimit: remaining,
    orderedSelection: true,
  };
  const r = source === 'camera' ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
  if (r.canceled) return [];
  return Promise.all(r.assets.slice(0, remaining).map((a) => normalizeImage(a.uri, a.fileName ?? 'photo.jpg')));
}

/** A file from the picker or a share, before it becomes a draft (documents) or a transcript (audio). */
export interface Incoming {
  uri: string;
  name: string;
  mime: string;
  size: number;
}

export async function pickFiles(): Promise<Incoming[]> {
  const r = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true, type: '*/*' });
  if (r.canceled) return [];
  return r.assets.map((a) => ({ uri: a.uri, name: a.name, mime: a.mimeType ?? '', size: a.size ?? 0 }));
}

const bare = (uri: string) => uri.replace(/^file:\/*/, '/');
/** Picker and share copies already live in our cache: moving them is a rename, copying would duplicate up to 25 MB. */
export const inCache = (uri: string) => uri.startsWith('file:') && bare(uri).startsWith(bare(Paths.cache.uri));

async function adopt(uri: string, dest: File) {
  const src = new File(uri);
  if (inCache(uri)) await src.move(dest);
  else await src.copy(dest);
  return dest;
}

/** A document draft to show right away; processDocument copies it into app storage and reads it. */
export function stageDocument(f: Incoming): Draft {
  const kind = kindForFile(f.name, f.mime);
  const tooBig = f.size > MAX_BYTES;
  return {
    id: newId(),
    kind: 'document',
    name: f.name,
    mime: f.mime || 'application/octet-stream',
    size: f.size,
    uri: f.uri,
    status: tooBig || kind === 'unsupported' ? 'error' : 'processing',
    error: tooBig ? 'Larger than 25 MB' : kind === 'unsupported' ? 'Unsupported file type' : undefined,
  };
}

const MAX_SCAN_PAGES = 5;

/** Imports a document. Keep complete text transcripts for recall; prompt fitting happens
 * when a reply is requested. PDFs still extract a bounded set of pages on mobile.
 * Never throws: failures become an error draft.
 */
export async function processDocument(
  d: Draft,
  budgetTokens: number,
  pdf: PdfApi,
  opts: { vision?: boolean; onProgress?: (p: string) => void } = {},
): Promise<Draft> {
  const release = keepWorkRunning('Reading document');
  const ext = d.name.includes('.') ? d.name.split('.').pop() : 'bin';
  let f: File | undefined;
  const saved: File[] = [];
  try {
    f = await adopt(d.uri, new File(attachmentDir(), `${d.id}.${ext}`));
    const size = f.size ?? d.size;
    if (size > MAX_BYTES) throw new Error('Larger than 25 MB');
    const base: Draft = { ...d, uri: f.uri, size, progress: undefined };
    const kind = kindForFile(d.name, d.mime);
    if (kind === 'text') {
      const t = await f.text();
      if (looksBinary(t)) throw new Error("This file isn't text");
      const fit = fitDocument(t, null, budgetTokens);
      return { ...base, status: 'ready', text: t, meta: { truncated: fit.truncated } };
    }
    if (kind === 'docx') {
      const text = await docxToText(await f.bytes());
      const fit = fitDocument(text, null, budgetTokens);
      return { ...base, status: 'ready', text, meta: { truncated: fit.truncated } };
    }
    const say = opts.onProgress ?? (() => {});
    const big = size > 2 * 1024 * 1024;
    return await pdf.withDoc(
      f.uri,
      async (doc) => {
        // fitDocument keeps leading pages only, so pages past the budget are never read
        const pages = await doc.text(budgetTokens * 4, (n) => say(`Reading page ${n} of ${doc.numPages}`));
        const plan = scanPlan(pages, MAX_SCAN_PAGES);
        if (!plan) {
          const padded = pages.concat(Array(doc.numPages - pages.length).fill(''));
          const fit = fitDocument(pages.join('\n\n'), padded, budgetTokens);
          return { ...base, status: 'ready', text: fit.text, meta: { pages: doc.numPages, truncated: fit.truncated, includedPages: fit.includedPages } };
        }
        if (opts.vision === false) throw new Error("Scanned PDF: this model can't read page images");
        const extraImages: Draft[] = [];
        say(`Scanning page 1 of ${plan.length}`);
        await doc.render(plan, (img) => {
          const out = new File(attachmentDir(), `${d.id}-p${img.page}.jpg`);
          out.create({ overwrite: true });
          out.write(img.b64, { encoding: 'base64' });
          saved.push(out);
          extraImages.push({
            id: newId(),
            kind: 'image',
            name: `${d.name.replace(/\.[^.]+$/, '')} p${img.page}.jpg`,
            mime: 'image/jpeg',
            size: out.size ?? 0,
            uri: out.uri,
            width: img.width,
            height: img.height,
            status: 'ready',
          });
          if (extraImages.length < plan.length) say(`Scanning page ${extraImages.length + 1} of ${plan.length}`);
        });
        return {
          ...base,
          status: 'ready',
          text: `(scanned PDF — ${extraImages.length === doc.numPages ? 'all' : `${extraImages.length} of ${doc.numPages}`} page images attached)`,
          meta: { pages: doc.numPages, scanned: true },
          extraImages,
        };
      },
      big ? (frac) => say(`Loading ${Math.round(frac * 100)}%`) : undefined,
    );
  } catch (e: any) {
    deleteAttachmentFiles([...(f ? [f.uri] : []), ...saved.map((x) => x.uri)]);
    return { ...d, status: 'error', progress: undefined, error: e?.message || "Can't read this file" };
  } finally { release(); }
}

export const readImageDataUri = async (a: { uri: string }) => `data:image/jpeg;base64,${await new File(a.uri).base64()}`;

export function deleteAttachmentFiles(uris: string[]) {
  for (const u of uris) {
    try {
      new File(u).delete();
    } catch {}
  }
}
