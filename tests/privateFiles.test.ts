import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Attachment } from '../src/lib/db';
let mockRoot: string;
jest.mock('expo-file-system', () => {
  const fs = require('node:fs'); const path = require('node:path');
  const resolve = (parts: any[]) => path.join(...parts.map((p) => (typeof p === 'string' ? p : p.uri).replace(/^file:\/\//, '')));
  class Directory {
    uri: string;
    constructor(...parts: any[]) { this.uri = 'file://' + resolve(parts); }
    get exists() { return fs.existsSync(this.uri.slice(7)); }
    create() { fs.mkdirSync(this.uri.slice(7), { recursive: true }); }
    delete() { fs.rmSync(this.uri.slice(7), { recursive: true }); }
  }
  class File {
    uri: string;
    constructor(...parts: any[]) { this.uri = 'file://' + resolve(parts); }
    get exists() { return fs.existsSync(this.uri.slice(7)); }
    copy(dest: File) { fs.copyFileSync(this.uri.slice(7), dest.uri.slice(7)); }
    delete() { fs.unlinkSync(this.uri.slice(7)); }
  }
  return { Directory, File, Paths: { get document() { return 'file://' + mockRoot; } } };
});
// eslint-disable-next-line import/first
import { clearPrivateFiles, privateDrafts, privateFile } from '../src/lib/privateFiles';
beforeEach(() => { mockRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'localgpt-private-files-')); fs.mkdirSync(path.join(mockRoot, 'normal')); });
afterEach(() => fs.rmSync(mockRoot, { recursive: true, force: true }));
const file = (id: string): Attachment => {
  const uri = 'file://' + path.join(mockRoot, 'normal', id + '.txt');
  fs.writeFileSync(new URL(uri), 'private output');
  return { id, messageId: 'message', kind: 'document', name: id + '.txt', mime: 'text/plain', size: 14, uri };
};
test('private tool files move into private storage; deleting one chat retains other chats and normal files', () => {
  const normal = file('normal');
  const a = privateFile('a', file('a'), () => true); const b = privateFile('b', file('b'), () => true);
  expect(fs.existsSync(path.join(mockRoot, 'normal', 'a.txt'))).toBe(false);
  clearPrivateFiles('a');
  expect(fs.existsSync(new URL(a.uri))).toBe(false);
  expect(fs.existsSync(new URL(b.uri))).toBe(true);
  expect(fs.existsSync(new URL(normal.uri))).toBe(true);
  clearPrivateFiles(); expect(fs.existsSync(new URL(b.uri))).toBe(false);
});
test('draft copies preserve the original for retries, and closed sessions cannot leave new tool output', () => {
  const input = file('input');
  const draft = { ...input, status: 'ready' as const };
  const staged = privateDrafts('a', [draft])[0];
  expect(fs.readFileSync(new URL(staged.uri), 'utf8')).toBe('private output');
  expect(fs.existsSync(new URL(input.uri))).toBe(true);
  expect(privateDrafts('a', [draft])[0].uri).toBe(staged.uri);
  const output = file('output'); let passes = 0;
  expect(() => privateFile('a', output, () => ++passes === 1)).toThrow('closed');
  expect(fs.existsSync(new URL(output.uri))).toBe(false);
  expect(fs.existsSync(path.join(mockRoot, 'private-attachments', 'a', 'output.txt'))).toBe(false);
});
