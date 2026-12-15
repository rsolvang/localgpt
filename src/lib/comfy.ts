import { retryRead, waitForRetry, withRequestDeadline } from './networkWork';
import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

import { attachmentDir } from './attachments';
import type { Attachment } from './db';
import { newId } from './ids';
import { timeoutSignal, trimUrl, type ToolDef } from './llm';

export const IMAGE_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'generate_image',
    description:
      'Create an image from a text description; it is shown to the user automatically. To change the latest image in the chat (one the user attached or one you made), set edit to true and say what to change and what must stay the same. When the user attached several images they are all passed along as image 1, image 2… in the order attached, so the prompt can combine them ("put the person from image 1 into the scene of image 2").',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          description: 'Vivid, specific English description: subject, setting, style or medium, lighting, mood, composition. Put any text that should appear in the image in quotes.',
        },
        aspect: { type: 'string', enum: ['square', 'portrait', 'landscape'], description: 'portrait for people, phone wallpapers and posters; landscape for scenery and banners' },
        edit: { type: 'boolean', description: 'true to start from the latest image in the chat and keep its composition (aspect is then ignored)' },
        change: {
          type: 'string',
          enum: ['subtle', 'moderate', 'major'],
          description: 'with edit, on servers without an edit model: how far to move from the image. subtle for touch-ups and lighting, moderate for restyling, major to reimagine it loosely',
        },
      },
      required: ['prompt'],
    },
  },
};

export const SIZES = { square: [1024, 1024], portrait: [832, 1216], landscape: [1216, 832] } as const;
export type Aspect = keyof typeof SIZES;
export const toAspect = (a?: string): Aspect => (a && a in SIZES ? (a as Aspect) : 'square');

const STEPS = 8;
const KLEIN_STEPS = 4;
export const KLEIN = 'flux-2-klein-4b.safetensors';
export const MAX_REFS = 3;
const LOADERS = new Set(['1', '2', '3', '11', '12', '13']);
const SAMPLER = '8';
const SAVE = '10';
/** img2img strength, for servers without FLUX.2 klein: img2img keeps layout and colors but can't follow edit instructions */
export const EDIT_DENOISE = { subtle: 0.35, moderate: 0.5, major: 0.7 } as const;
export type Change = keyof typeof EDIT_DENOISE;
const toChange = (c?: string): Change => (c && c in EDIT_DENOISE ? (c as Change) : 'moderate');

/**
 * Z-Image Turbo, as set up in ComfyUI on the server (API-format graph). With `source` (an image uploaded to
 * ComfyUI's input folder) it's img2img: the sampler starts from that image instead of empty latent noise.
 */
export function zImageWorkflow(prompt: string, aspect: Aspect, seed: number, source?: string, change?: string) {
  const [width, height] = SIZES[aspect];
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: 'z_image_turbo_bf16.safetensors', weight_dtype: 'default' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_4b.safetensors', type: 'lumina2', device: 'default' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: 'ae.safetensors' } },
    '4': { class_type: 'ModelSamplingAuraFlow', inputs: { shift: 3, model: ['1', 0] } },
    '5': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['2', 0] } },
    '6': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['5', 0] } },
    '7': source
      ? { class_type: 'VAEEncode', inputs: { pixels: ['11', 0], vae: ['3', 0] } }
      : { class_type: 'EmptySD3LatentImage', inputs: { width, height, batch_size: 1 } },
    ...(source && { '11': { class_type: 'LoadImage', inputs: { image: source } } }),
    [SAMPLER]: {
      class_type: 'KSampler',
      inputs: { seed, steps: STEPS, cfg: 1, sampler_name: 'res_multistep', scheduler: 'simple', denoise: source ? EDIT_DENOISE[toChange(change)] : 1, model: ['4', 0], positive: ['5', 0], negative: ['6', 0], latent_image: ['7', 0] },
    },
    '9': { class_type: 'VAEDecode', inputs: { samples: [SAMPLER, 0], vae: ['3', 0] } },
    [SAVE]: { class_type: 'SaveImage', inputs: { filename_prefix: 'localgpt', images: ['9', 0] } },
  };
}

type Node = { class_type: string; inputs: Record<string, unknown> };

/**
 * FLUX.2 klein 4B edit (ComfyUI's "Image Edit (Flux.2 Klein 4B Distilled)" template as an API graph). The sources
 * condition the sampler through ReferenceLatent instead of seeding it, so it follows instructions and keeps identity,
 * and can combine up to MAX_REFS images. Output is `size`, the first source's edit size.
 */
export function kleinEditWorkflow(prompt: string, seed: number, sources: string[], [width, height]: readonly [number, number]) {
  const g: Record<string, Node> = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: KLEIN, weight_dtype: 'default' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen_3_4b.safetensors', type: 'flux2', device: 'default' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: 'flux2-vae.safetensors' } },
    '5': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['2', 0] } },
    '6': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['5', 0] } },
  };
  let pos: [string, number] = ['5', 0];
  let neg: [string, number] = ['6', 0];
  sources.slice(0, MAX_REFS).forEach((image, i) => {
    const [load, enc, p, n] = [11, 20, 30, 40].map((base) => String(base + i));
    g[load] = { class_type: 'LoadImage', inputs: { image } };
    g[enc] = { class_type: 'VAEEncode', inputs: { pixels: [load, 0], vae: ['3', 0] } };
    g[p] = { class_type: 'ReferenceLatent', inputs: { conditioning: pos, latent: [enc, 0] } };
    g[n] = { class_type: 'ReferenceLatent', inputs: { conditioning: neg, latent: [enc, 0] } };
    pos = [p, 0];
    neg = [n, 0];
  });
  return {
    ...g,
    '4': { class_type: 'CFGGuider', inputs: { model: ['1', 0], positive: pos, negative: neg, cfg: 1 } },
    '7': { class_type: 'EmptyFlux2LatentImage', inputs: { width, height, batch_size: 1 } },
    '14': { class_type: 'RandomNoise', inputs: { noise_seed: seed } },
    '15': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
    '16': { class_type: 'Flux2Scheduler', inputs: { steps: KLEIN_STEPS, width, height } },
    [SAMPLER]: { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['14', 0], guider: ['4', 0], sampler: ['15', 0], sigmas: ['16', 0], latent_image: ['7', 0] } },
    '9': { class_type: 'VAEDecode', inputs: { samples: [SAMPLER, 0], vae: ['3', 0] } },
    [SAVE]: { class_type: 'SaveImage', inputs: { filename_prefix: 'localgpt', images: ['9', 0] } },
  };
}

async function hasKlein(base: string, signal: AbortSignal) {
  try {
    const r = await fetch(`${base}/models/diffusion_models`, { signal });
    return r.ok && ((await r.json()) as string[]).includes(KLEIN);
  } catch (e) {
    if (signal.aborted) throw e;
    return false;
  }
}

export type ImageStage = 'queued' | 'loading' | 'creating' | 'finishing';
export interface ImageProgress {
  stage: ImageStage;
  step: number;
  steps: number;
  /** low-res JPEG of the image so far, as a data URI */
  preview?: string;
  /** output size when it isn't the aspect's (edits keep the source's shape) */
  size?: [number, number];
}

/**
 * Folds one ComfyUI WebSocket event into the progress of job `id`. Returns the new progress, or null when the
 * event is about another job or changes nothing visible. `done`/`error` report the end of the job.
 */
export function foldEvent(p: ImageProgress, id: string, m: { type: string; data?: any }): (ImageProgress & { done?: true; error?: string }) | null {
  const d = m.data ?? {};
  if (d.prompt_id && d.prompt_id !== id) return null;
  switch (m.type) {
    case 'execution_start':
      return { ...p, stage: 'loading' };
    case 'executing':
      if (d.node === SAMPLER) return { ...p, stage: 'creating' };
      if (d.node && !LOADERS.has(d.node) && p.stage === 'creating') return { ...p, stage: 'finishing' };
      return null;
    case 'progress':
      return d.node === SAMPLER ? { ...p, stage: 'creating', step: d.value, steps: d.max } : null;
    case 'execution_success':
      return { ...p, done: true };
    case 'execution_error':
      return { ...p, error: String(d.exception_message ?? 'unknown error').trim() };
    case 'execution_interrupted':
      return { ...p, error: 'interrupted on the server' };
    default:
      return null;
  }
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** Base64 of `b` (Hermes has no Buffer; btoa would need a binary string first, which is slower). */
export function toBase64(b: Uint8Array) {
  let out = '';
  let i = 0;
  for (; i + 2 < b.length; i += 3) {
    const n = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2];
    out += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  if (i < b.length) {
    const n = (b[i] << 16) | ((b[i + 1] ?? 0) << 8);
    out += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < b.length ? B64[(n >> 6) & 63] : '=') + '=';
  }
  return out;
}

const abortError = () => Object.assign(new Error('Aborted'), { name: 'AbortError' });
const MAX_WAIT_MS = 5 * 60_000;

/** Output size for an edit: about one megapixel in the source's shape, sides a multiple of 16 as the model needs. */
export function editSize(w: number, h: number): [number, number] {
  const k = Math.sqrt((1024 * 1024) / (w * h));
  return [Math.max(16, Math.round((w * k) / 16) * 16), Math.max(16, Math.round((h * k) / 16) * 16)];
}

/** Resizes a local image to its edit size and puts it in ComfyUI's input folder; returns the LoadImage name and size. */
async function uploadSource(base: string, uri: string, signal: AbortSignal) {
  const probe = await ImageManipulator.manipulate(uri).renderAsync();
  const [width, height] = editSize(probe.width, probe.height);
  const img = await (await ImageManipulator.manipulate(uri).resize({ width, height }).renderAsync()).saveAsync({ format: SaveFormat.PNG });
  const form = new FormData();
  // global fetch is expo/fetch: it takes expo-file-system Files (Blobs), not RN's {uri,name,type} parts
  form.append('image', new File(img.uri) as unknown as Blob, `localgpt-${newId()}.png`);
  form.append('overwrite', 'true');
  const r = await fetch(`${base}/upload/image`, { method: 'POST', body: form, signal });
  if (!r.ok) throw new Error(`ComfyUI rejected the source image (HTTP ${r.status})`);
  const j: { name: string; subfolder?: string } = await r.json();
  return { name: j.subfolder ? `${j.subfolder}/${j.name}` : j.name, size: [width, height] as [number, number] };
}

/**
 * Queues a job on ComfyUI and saves the result as an image attachment of `messageId`. Progress and live previews
 * come over ComfyUI's WebSocket; completion is confirmed through /history, so a dropped socket only costs previews.
 * With `args.sources` (local image URIs) the job edits them instead of starting from scratch: FLUX.2 klein when the
 * server has it (all sources as references), otherwise Z-Image img2img on the first one.
 */
export async function generateImage(
  baseUrl: string,
  args: { prompt: string; aspect?: string; sources?: string[]; change?: string },
  messageId: string,
  signal: AbortSignal,
  onProgress?: (p: ImageProgress) => void,
): Promise<Attachment> {
  const base = trimUrl(baseUrl);
  const aspect = toAspect(args.aspect);
  const clientId = newId();
  const seed = Math.floor(Math.random() * 2 ** 48);
  const klein = !!args.sources?.length && (await hasKlein(base, signal));
  const uris = args.sources?.slice(0, klein ? MAX_REFS : 1) ?? [];
  const srcs = await Promise.all(uris.map((u) => uploadSource(base, u, signal)));
  const src = srcs[0];
  const workflow = klein
    ? kleinEditWorkflow(args.prompt, seed, srcs.map((s) => s.name), src.size)
    : zImageWorkflow(args.prompt, aspect, seed, src?.name, args.change);
  let p: ImageProgress = { stage: 'queued', step: 0, steps: klein ? KLEIN_STEPS : STEPS, size: src?.size };
  if (src) onProgress?.(p);
  let id = '';
  let failure: string | undefined;
  let kick: () => void = () => {};
  const early: { type: string; data?: any }[] = []; // events that arrive before /prompt has returned the job id

  const ws = openSocket(`${base.replace(/^http/, 'ws')}/ws?clientId=${clientId}`);
  const onEvent = (m: { type: string; data?: any }) => {
    if (!id) return void early.push(m);
    const next = foldEvent(p, id, m);
    if (!next) return;
    const { done, error, ...rest } = next;
    p = rest;
    if (error) failure = error;
    onProgress?.(p);
    if (done || error) kick();
  };
  if (ws) {
    ws.onmessage = (e: WebSocketMessageEvent) => {
      if (typeof e.data === 'string') {
        try {
          onEvent(JSON.parse(e.data));
        } catch {}
        return;
      }
      // binary frame: 4-byte event type (1 = preview), 4-byte image format (1 = JPEG), then the image
      const buf = new Uint8Array(e.data as ArrayBuffer);
      if (!id || buf.length < 9 || new DataView(buf.buffer, buf.byteOffset).getUint32(0) !== 1) return;
      p = { ...p, preview: `data:image/jpeg;base64,${toBase64(buf.subarray(8))}` };
      onProgress?.(p);
    };
    await new Promise<void>((res) => {
      ws.onopen = ws.onerror = () => res();
      setTimeout(res, 1500); // never let a slow socket hold up the job
    });
  }

  try {
    const r = await fetch(`${base}/prompt`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: workflow,
        client_id: clientId,
        extra_data: { preview_method: 'latent2rgb' },
      }),
    });
    if (!r.ok) throw new Error(`ComfyUI rejected the job (HTTP ${r.status})`);
    id = (await r.json()).prompt_id;
    onProgress?.(p);
    early.splice(0).forEach(onEvent);

    const deadline = Date.now() + MAX_WAIT_MS;
    for (;;) {
      if (signal.aborted) throw abortError();
      if (failure) throw new Error(`Image generation failed: ${failure}`);
      let h: any;
      try {
        h = await withRequestDeadline(15000, signal, async (requestSignal) => {
          const response = await fetch(`${base}/history/${id}`, { signal: requestSignal });
          if (!response.ok) throw Object.assign(new Error(`Image status failed (HTTP ${response.status})`), { status: response.status });
          return (await response.json())[id];
        });
      } catch (e) {
        if (signal.aborted) throw abortError();
        const status = (e as { status?: number }).status;
        if (status && status < 500 && status !== 408 && status !== 429) throw e;
        if (Date.now() > deadline) throw new Error('Lost the connection to image generation');
        await waitForRetry(1000, signal);
        continue;
      }
      if (h?.status?.status_str === 'error') {
        const err = h.status.messages?.find((m: any) => m[0] === 'execution_error')?.[1];
        throw new Error(`Image generation failed${err?.exception_message ? `: ${err.exception_message.trim()}` : ''}`);
      }
      const img = h?.outputs?.[SAVE]?.images?.[0];
      if (img) return await retryRead(() => withRequestDeadline(120000, signal, (s) => save(base, img, messageId, src?.size ?? SIZES[aspect], args.prompt, s)), signal);
      if (Date.now() > deadline) throw new Error('Image generation timed out');
      // wait for the socket to report the end of the job, or poll again in a second
      await new Promise<void>((res, rej) => {
        const finish = () => { clearTimeout(t); signal.removeEventListener('abort', onAbort); res(); };
        const onAbort = () => { clearTimeout(t); signal.removeEventListener('abort', onAbort); rej(abortError()); };
        const t = setTimeout(finish, 1000);
        kick = finish;
        if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true });
      });
    }
  } catch (e) {
    if (id) {
      // free the GPU: drop the job if it's still queued, stop it if it's running
      const post = (path: string, body: object) =>
        fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
      post('/queue', { delete: [id] });
      post('/interrupt', { prompt_id: id });
    }
    throw e;
  } finally {
    ws?.close();
  }
}

function openSocket(url: string): WebSocket | null {
  try {
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    return ws;
  } catch {
    return null;
  }
}

async function save(
  base: string,
  img: { filename: string; subfolder: string; type: string },
  messageId: string,
  [width, height]: readonly [number, number],
  prompt: string,
  signal: AbortSignal,
): Promise<Attachment> {
  const q = new URLSearchParams({ filename: img.filename, subfolder: img.subfolder, type: img.type });
  const r = await fetch(`${base}/view?${q}`, { signal });
  if (!r.ok) throw Object.assign(new Error(`Couldn't download the image (HTTP ${r.status})`), { status: r.status });
  const id = newId();
  const f = new File(attachmentDir(), `${id}.png`);
  f.create({ overwrite: true });
  f.write(new Uint8Array(await r.arrayBuffer()));
  return { id, messageId, kind: 'image', name: `${id}.png`, mime: 'image/png', size: f.size ?? 0, uri: f.uri, width, height, meta: { prompt } };
}

/** Settings test: the server is reachable and has the Z-Image model. */
export async function checkComfy(baseUrl: string) {
  const r = await fetch(`${trimUrl(baseUrl)}/models/diffusion_models`, { signal: timeoutSignal(8000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const models: string[] = await r.json();
  if (!models.includes('z_image_turbo_bf16.safetensors')) throw new Error('Z-Image Turbo (z_image_turbo_bf16) isn’t installed on this server');
}
