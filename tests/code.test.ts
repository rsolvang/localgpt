import { runTurn } from '../src/lib/agent';
import { CODE_TOOL, clip, codeResult, parseCodeArgs, runCode, type CodeRun } from '../src/lib/code';
import { systemPrompt } from '../src/lib/context';

jest.mock('expo-file-system', () => ({ File: class {}, Directory: class {}, Paths: {} }));

const ac = () => new AbortController();
const att = (name: string, size: number) => ({ id: name, messageId: 'u', kind: 'document' as const, name, mime: 'text/csv', size, uri: `file:///a/${name}` });
const json = (body: any, status = 200) => ({ ok: status < 400, status, json: async () => body });
const state = (v: number, status: string, extra: object = {}) => ({ id: 'e1', version: v, status, language: 'python', output: [], images: [], files: [], notes: [], ms: null, ended: false, ...extra });

test('the tool says when to use it and what it has', () => {
  const d = CODE_TOOL.function.description;
  expect(d).toMatch(/persistent/);
  expect(d).toMatch(/attached files are in the working directory/);
  expect(d).toMatch(/exact arithmetic/);
  expect(d).toMatch(/making files/);
});

test('system prompt: run_code guidance only when the sandbox is on, and html previews point to it', () => {
  const on = systemPrompt({ custom: '', date: new Date(), searchEnabled: false, codeEnabled: true, call: false });
  expect(on).toMatch(/run_code tool/);
  expect(on).toMatch(/without being asked/);
  expect(on).toMatch(/to compute something, analyze data or make a file, use run_code instead/);
  const off = systemPrompt({ custom: '', date: new Date(), searchEnabled: false, call: false });
  expect(off).not.toMatch(/run_code/);
});

test('arguments: JSON, truncated JSON and bare code', () => {
  expect(parseCodeArgs(JSON.stringify({ code: 'print(1)', language: 'bash', timeout: 5 }))).toEqual({ code: 'print(1)', language: 'bash', timeout: 5 });
  expect(parseCodeArgs('{"language":"py","code":"a = \\"x\\"\\nprint(a)')).toEqual({ code: 'a = "x"\nprint(a)', language: 'python' });
  expect(parseCodeArgs('print(2)')).toEqual({ code: 'print(2)', language: 'python' });
});

test('long output keeps its start and end for the model', () => {
  const s = 'a'.repeat(6000) + 'b'.repeat(5000) + 'END';
  const c = clip(s);
  expect(c.length).toBeLessThan(9000);
  expect(c.startsWith('aaa')).toBe(true);
  expect(c.endsWith('END')).toBe(true);
  expect(c).toMatch(/characters cut/);
});

test('result text for the model', () => {
  const run: CodeRun = { language: 'python', code: '', status: 'done', output: [{ type: 'stdout', text: '42\n' }], files: [{ name: 'out.xlsx', size: 2048, mime: 'x' }], notes: [], uploaded: ['data.csv'], ms: 1200 };
  const r = codeResult(run, 1);
  expect(r).toMatch(/Ran successfully in 1.2 s/);
  expect(r).toMatch(/data.csv/);
  expect(r).toMatch(/Output:\n42/);
  expect(r).toMatch(/1 chart\/image shown/);
  expect(r).toMatch(/out.xlsx \(2 KB\)/);
  expect(codeResult({ ...run, status: 'error' }, 0)).toMatch(/Fix the problem and run again/);
});

test('runCode: uploads only new files, follows the run, downloads what it made', async () => {
  const polls = [state(1, 'running', { output: [{ type: 'stdout', text: 'hi\n' }] }), new Error('dropped'), state(3, 'done', { ended: true, ms: 50, output: [{ type: 'stdout', text: 'hi\n' }], images: [{ name: '.out/e1-1.png', width: 10, height: 8 }], files: [{ name: 'out.csv', size: 3, mime: 'text/csv' }] })];
  const urls: string[] = [];
  const fetchImpl = jest.fn(async (url: string) => {
    urls.push(url);
    if (url.endsWith('/files')) return json([{ name: 'old.csv', size: 5 }]);
    if (url.endsWith('/exec')) return json({ id: 'e1' });
    const p = polls.shift();
    if (p instanceof Error) throw p;
    return json(p);
  }) as any;
  const upload = jest.fn(async () => {});
  const save = jest.fn(async (url: string) => ({ uri: `file:///saved/${url.split('/').pop()}`, size: 3 }));
  const seen: CodeRun[] = [];
  const r = await runCode('http://box:9200/', 'chat1', { code: 'print("hi")', language: 'python' }, 'm1', [att('old.csv', 5), att('new.csv', 9)], ac().signal, (x) => seen.push(x), {
    fetchImpl,
    upload,
    save,
    retryMs: 1,
  });
  expect(upload).toHaveBeenCalledTimes(1);
  expect((upload.mock.calls[0] as any[])[2]).toBe('new.csv');
  expect((upload.mock.calls[0] as any[])[0]).toBe('http://box:9200/sessions/chat1/files');
  expect(urls[0]).toBe('http://box:9200/sessions/chat1/files');
  expect(seen.map((s) => s.status)).toEqual(['starting', 'queued', 'running', 'done']);
  expect(r.run.uploaded).toEqual(['new.csv']);
  expect(r.attachments.map((a) => [a.kind, a.meta?.code])).toEqual([
    ['image', { chart: true }],
    ['document', { file: 'out.csv' }],
  ]);
  expect(r.run.charts).toEqual([r.attachments[0].id]);
  expect(r.run.files[0].attachmentId).toBe(r.attachments[1].id);
  expect(r.result).toMatch(/Ran successfully/);
});

test('runCode: aborting stops the run on the sandbox', async () => {
  const c = ac();
  const urls: string[] = [];
  const fetchImpl = jest.fn(async (url: string, init?: any) => {
    urls.push(url);
    if (url.endsWith('/exec')) return json({ id: 'e1' });
    if (url.endsWith('/stop')) return json({ ok: true });
    c.abort();
    throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  }) as any;
  await expect(runCode('http://box:9200', 's', { code: 'x', language: 'python' }, 'm', [], c.signal, () => {}, { fetchImpl })).rejects.toMatchObject({ name: 'AbortError' });
  expect(urls).toContain('http://box:9200/exec/e1/stop');
});

test('runCode: an unreachable sandbox is a clear error', async () => {
  const fetchImpl = jest.fn(async () => {
    throw new TypeError('Network request failed');
  }) as any;
  await expect(runCode('http://box:9200', 's', { code: 'x', language: 'python' }, 'm', [], ac().signal, () => {}, { fetchImpl })).rejects.toThrow("Can't reach the code sandbox");
});

function scripted(...rounds: any[][]) {
  let i = 0;
  const seen: any[] = [];
  const stream = async function* (msgs: any, tools: any) {
    seen.push({ msgs: [...msgs], tools });
    for (const e of rounds[i++] ?? []) yield e;
  };
  return { stream, seen };
}
const done = { type: 'done', finishReason: 'stop' };
const codeCall = (args: object) => ({ type: 'tool_calls', calls: [{ id: 'c', type: 'function', function: { name: 'run_code', arguments: JSON.stringify(args) } }] });

test('agent: run_code shows a live run, stores it on the tool call and puts its charts in the reply', async () => {
  const { stream, seen } = scripted([{ type: 'content', text: 'Let me compute.' }, codeCall({ code: 'print(6*7)' }), done], [{ type: 'content', text: '42.' }, done]);
  const run: CodeRun = { language: 'python', code: 'print(6*7)', status: 'done', output: [{ type: 'stdout', text: '42\n' }], files: [], notes: [], uploaded: [], ms: 5, charts: ['img'] };
  const img = { id: 'img', messageId: 'm', kind: 'image' as const, name: 'a.png', mime: 'image/png', size: 1, uri: 'file:///a.png', meta: { code: { chart: true } } };
  const code = jest.fn(async (_a: any, _s: any, onProgress: any) => {
    onProgress({ ...run, status: 'running', output: [] });
    return { result: 'Ran successfully.\n\nOutput:\n42', run, attachments: [img] };
  });
  const phases: string[] = [];
  const jobs: any[] = [];
  const r = await runTurn({ messages: [], deps: { stream, search: null, code }, signal: ac().signal, onUpdate: (u) => (phases.push(u.phase), u.codeJob && jobs.push(u.codeJob)) });
  expect(seen[0].tools.map((t: any) => t.function.name)).toEqual(['run_code']);
  expect(code.mock.calls[0][0]).toEqual({ code: 'print(6*7)', language: 'python' });
  expect(phases).toContain('coding');
  expect(jobs.map((j) => j.status)).toEqual(['starting', 'running']);
  expect(r.rounds[0].calls[0]).toMatchObject({ name: 'run_code', result: expect.stringMatching(/Output:\n42/), code: { status: 'done', at: 'Let me compute.'.length } });
  expect(r.images[0].meta).toMatchObject({ at: 'Let me compute.'.length, code: { chart: true } });
  expect(seen[1].msgs.at(-1)).toMatchObject({ role: 'tool', content: expect.stringMatching(/42/) });
  expect(r).toMatchObject({ status: 'done', content: 'Let me compute.\n\n42.' });
});

test('agent: a sandbox failure goes to the model and shows as a failed run', async () => {
  const { stream } = scripted([codeCall({ code: 'x' }), done], [{ type: 'content', text: 'Sorry.' }, done]);
  const code = jest.fn(async () => {
    throw new Error("Can't reach the code sandbox");
  });
  const r = await runTurn({ messages: [], deps: { stream, search: null, code }, signal: ac().signal, onUpdate: () => {} });
  expect(r.rounds[0].calls[0].result).toMatch(/Can't reach the code sandbox. Tell the user briefly/);
  expect(r.rounds[0].calls[0].code).toMatchObject({ status: 'error' });
});

test('a dropped result download retries the same file without re-executing code', async () => {
  const fetchImpl = jest.fn(async (url: string) => url.endsWith('/exec') ? json({ id: 'e1' }) : json(state(1, 'done', { ended: true, files: [{ name: 'report.csv', mime: 'text/csv', size: 3 }] }))) as any;
  const save = jest.fn().mockRejectedValueOnce(new TypeError('Network request failed')).mockResolvedValue({ uri: 'file:///report.csv', size: 3 });
  const result = await runCode('http://box:9200', 'chat', { code: 'make_report()', language: 'python' }, 'm', [], ac().signal, () => {}, { fetchImpl, save, retryMs: 0 });
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[0][0]).toBe(save.mock.calls[1][0]);
  expect((fetchImpl as jest.Mock).mock.calls.filter(([url]) => String(url).endsWith('/exec'))).toHaveLength(1);
  expect(result.attachments).toHaveLength(1);
});
