import { privateMessages, resolvePrivateReferences } from '../src/lib/privateContext';
import { PrivateSession } from '../src/lib/privateSession';
import type { PrivateEntry } from '../src/lib/privateVault';

const entry: PrivateEntry = { id: 'private', kind: 'chat', title: 'Private', text: '', references: [], updatedAt: 1, messages: [{ role: 'user', content: 'Help me reflect' }] };
test('includes only supplied references and forbids memory writes', () => {
  const messages = privateMessages(entry, [{ kind: 'private', id: 'm', title: 'Preference', text: 'Likes quiet places' }], '', 8192);
  expect(messages[0].content).toContain('Likes quiet places');
  expect(messages[0].content).toContain('no memory-writing tools');
  expect(messages[1]).toEqual(entry.messages[0]);
});
test('bounds reference text and retains the newest user turn within a small window', () => {
  const messages = privateMessages({ ...entry, messages: [{ role: 'user', content: 'old'.repeat(5000) }, { role: 'assistant', content: 'reply'.repeat(5000) }, ...entry.messages] }, [{ kind: 'private', id: 'c', title: 'Long', text: 'x'.repeat(50000) }], '', 2048);
  expect(messages.at(-1)).toEqual(entry.messages[0]);
  expect(JSON.stringify(messages).length).toBeLessThan(5000);
});

test('both preview and model context require authentication before reading a private reference', async () => {
  const ref = { kind: 'private' as const, id: 'other' };
  const read = jest.fn(async () => ({ ...ref, title: 'Other chat', text: 'A private detail' }));
  const authenticate = jest.fn(async () => false);
  expect(await resolvePrivateReferences([ref], authenticate, read, () => true)).toBeNull();
  expect(read).not.toHaveBeenCalled();
  authenticate.mockResolvedValue(true);
  const references = await resolvePrivateReferences([ref], authenticate, read, () => true);
  expect(references?.[0].text).toBe('A private detail');
  expect(privateMessages(entry, references!, '', 8192)[0].content).toContain('A private detail');
  expect(authenticate).toHaveBeenCalledTimes(2);
});

test('a late successful biometric result cannot read references after locking or clearing', async () => {
  const session = new PrivateSession();
  const lease = session.capture();
  let finish!: (value: boolean) => void;
  const authenticate = () => new Promise<boolean>((resolve) => { finish = resolve; });
  const read = jest.fn(async () => null);
  const request = resolvePrivateReferences([{ kind: 'private', id: 'other' }], authenticate, read, () => session.valid(lease));
  session.invalidate();
  finish(true);
  expect(await request).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

test('public and memory references are ignored, including links saved by older builds', async () => {
  const ref = { kind: 'memory' as const, id: 'm' };
  const authenticate = jest.fn(async () => true);
  const read = jest.fn(async () => ({ ...ref, title: 'Preference', text: 'Public memory sentinel' }));
  const result = await resolvePrivateReferences([ref], authenticate, read, () => true);
  expect(result).toEqual([]); expect(read).not.toHaveBeenCalled();
  expect(authenticate).not.toHaveBeenCalled();
  expect(privateMessages(entry, [{ ...ref, title: 'Preference', text: 'Public memory sentinel' }], '', 8192)[0].content).not.toContain('Public memory sentinel');
});
