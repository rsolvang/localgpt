import JSZip from 'jszip';

import { docxToText } from '../src/lib/docx';

async function makeDocx(body: string) {
  const z = new JSZip();
  z.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`);
  return z.generateAsync({ type: 'base64' });
}

test('paragraphs, tabs, breaks, entities', async () => {
  const b64 = await makeDocx(
    '<w:p><w:r><w:t>Hello</w:t></w:r><w:r><w:tab/><w:t xml:space="preserve"> &amp; world</w:t></w:r></w:p><w:p><w:r><w:t>Line</w:t><w:br/><w:t>two</w:t></w:r></w:p>',
  );
  expect(await docxToText(b64)).toBe('Hello\t & world\nLine\ntwo');
});

test('reads raw bytes as well as base64', async () => {
  const b64 = await makeDocx('<w:p><w:r><w:t>Bytes</w:t></w:r></w:p>');
  expect(await docxToText(new Uint8Array(Buffer.from(b64, 'base64')))).toBe('Bytes');
});

test('empty docx gives empty string', async () => {
  expect(await docxToText(await makeDocx(''))).toBe('');
});

test('non-docx zip throws readable error', async () => {
  const z = new JSZip();
  z.file('a.txt', 'x');
  await expect(docxToText(await z.generateAsync({ type: 'base64' }))).rejects.toThrow("Can't read this file");
});

test('garbage base64 throws readable error', async () => {
  await expect(docxToText('bm90IGEgemlw')).rejects.toThrow("Can't read this file");
});
