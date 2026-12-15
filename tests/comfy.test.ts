import { EDIT_DENOISE, MAX_REFS, editSize, foldEvent, generateImage, kleinEditWorkflow, toBase64, zImageWorkflow, type ImageProgress } from '../src/lib/comfy';

const start: ImageProgress = { stage: 'queued', step: 0, steps: 8 };

test('folds a job’s WebSocket events into stages and steps', () => {
  let p = start;
  const feed = (type: string, data: object) => {
    const n = foldEvent(p, 'job', { type, data: { prompt_id: 'job', ...data } });
    if (n) p = n;
    return n;
  };
  feed('execution_start', {});
  expect(p.stage).toBe('loading');
  feed('executing', { node: '1' });
  expect(p.stage).toBe('loading');
  feed('executing', { node: '8' });
  feed('progress', { node: '8', value: 3, max: 8 });
  expect(p).toMatchObject({ stage: 'creating', step: 3, steps: 8 });
  feed('executing', { node: '9' });
  expect(p.stage).toBe('finishing');
  expect(feed('execution_success', {})).toMatchObject({ done: true });
});

test('ignores other jobs and reports errors', () => {
  expect(foldEvent(start, 'job', { type: 'progress', data: { prompt_id: 'other', node: '8', value: 1, max: 8 } })).toBeNull();
  expect(foldEvent(start, 'job', { type: 'execution_error', data: { prompt_id: 'job', exception_message: ' CUDA out of memory\n' } })).toMatchObject({ error: 'CUDA out of memory' });
});

test('toBase64 matches Buffer for every padding case', () => {
  for (const n of [0, 1, 2, 3, 4, 5, 300]) {
    const b = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) & 255);
    expect(toBase64(b)).toBe(Buffer.from(b).toString('base64'));
  }
});

test('workflow carries the prompt and the aspect’s size', () => {
  const wf: any = zImageWorkflow('a fox', 'landscape', 7);
  expect(wf['5'].inputs.text).toBe('a fox');
  expect(wf['7'].inputs).toMatchObject({ width: 1216, height: 832 });
  expect(wf['8'].inputs.seed).toBe(7);
});

test('an edit starts the sampler from the uploaded image, sized ~1MP in multiples of 16', () => {
  const wf: any = zImageWorkflow('make it night', 'square', 7, 'src.png');
  expect(wf['11'].inputs.image).toBe('src.png');
  expect(wf['7']).toMatchObject({ class_type: 'VAEEncode', inputs: { pixels: ['11', 0] } });
  expect(wf['8'].inputs.denoise).toBe(EDIT_DENOISE.moderate);
  expect((zImageWorkflow('x', 'square', 7, 'src.png', 'subtle') as any)['8'].inputs.denoise).toBe(EDIT_DENOISE.subtle);
  expect((zImageWorkflow('x', 'square', 7, 'src.png', 'bogus') as any)['8'].inputs.denoise).toBe(EDIT_DENOISE.moderate);
  expect(zImageWorkflow('x', 'square', 7)['11' as never]).toBeUndefined();
  const [w, h] = editSize(4032, 3024);
  expect([w % 16, h % 16]).toEqual([0, 0]);
  expect(Math.abs(w / h - 4 / 3)).toBeLessThan(0.02);
  expect(Math.abs(w * h - 1024 * 1024)).toBeLessThan(40_000);
});

test('a klein edit conditions on every reference instead of starting from one', () => {
  const wf: any = kleinEditWorkflow('put the person from image 1 into image 2', 7, ['a.png', 'b.png'], [1024, 768]);
  expect([wf['11'].inputs.image, wf['12'].inputs.image]).toEqual(['a.png', 'b.png']);
  // references chain on both sides of the guider; sampling starts from an empty latent at the output size
  expect(wf['4'].inputs).toMatchObject({ positive: ['31', 0], negative: ['41', 0] });
  expect(wf['31'].inputs).toEqual({ conditioning: ['30', 0], latent: ['21', 0] });
  expect(wf['30'].inputs).toEqual({ conditioning: ['5', 0], latent: ['20', 0] });
  expect(wf['7']).toMatchObject({ class_type: 'EmptyFlux2LatentImage', inputs: { width: 1024, height: 768 } });
  expect(wf['8'].class_type).toBe('SamplerCustomAdvanced');
  expect(Object.values(kleinEditWorkflow('x', 7, ['a', 'b', 'c', 'd'], [16, 16])).filter((n: any) => n.class_type === 'LoadImage')).toHaveLength(MAX_REFS);
});

test('stopping a job frees the GPU: the job is dropped from the queue and interrupted', async () => {
  const calls: { url: string; body?: any }[] = [];
  const realFetch = global.fetch;
  global.fetch = jest.fn(async (url: any, init?: any) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : undefined });
    const json = String(url).endsWith('/prompt') ? { prompt_id: 'p1' } : {}; // history: still running
    return { ok: true, status: 200, json: async () => json } as any;
  }) as any;
  try {
    const ac = new AbortController();
    const run = generateImage('http://comfy', { prompt: 'fox' }, 'm', ac.signal);
    await new Promise((r) => setTimeout(r, 1700)); // past the socket wait and the first history poll
    ac.abort();
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls.find((c) => c.url.endsWith('/prompt'))?.body).toMatchObject({ extra_data: { preview_method: 'latent2rgb' } });
    expect(calls).toContainEqual({ url: 'http://comfy/queue', body: { delete: ['p1'] } });
    expect(calls).toContainEqual({ url: 'http://comfy/interrupt', body: { prompt_id: 'p1' } });
  } finally {
    global.fetch = realFetch;
  }
}, 10000);

test('a dropped history connection retries the original image job without cancelling or submitting again', async () => {
  const realFetch = global.fetch;
  let polls = 0;
  global.fetch = jest.fn(async (url: any) => {
    if (String(url).endsWith('/prompt')) return { ok: true, json: async () => ({ prompt_id: 'original' }) } as any;
    if (String(url).includes('/history/')) {
      if (++polls === 1) throw new TypeError('Network request failed');
      return { ok: true, json: async () => ({ original: { status: { status_str: 'error', messages: [['execution_error', { exception_message: 'test end' }]] } } }) } as any;
    }
    return { ok: true, json: async () => ({}) } as any;
  }) as any;
  try {
    await expect(generateImage('http://comfy', { prompt: 'fox' }, 'm', new AbortController().signal)).rejects.toThrow('test end');
    expect(polls).toBe(2);
    expect((global.fetch as jest.Mock).mock.calls.filter(([u]) => String(u).endsWith('/prompt'))).toHaveLength(1);
  } finally { global.fetch = realFetch; }
}, 10000);
