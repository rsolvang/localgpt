import { bytesToB64, extForMime, kindForFile, looksBinary, nameForFile, scanPlan, transcribeTimeout, whisperName } from '../src/lib/extract';

test('kinds', () => {
  expect(kindForFile('a.PDF', 'application/octet-stream')).toBe('pdf');
  expect(kindForFile('r.docx', '')).toBe('docx');
  expect(kindForFile('main.rs', '')).toBe('text');
  expect(kindForFile('notes', 'text/plain')).toBe('text');
  expect(kindForFile('x.bin', 'application/octet-stream')).toBe('unsupported');
});

test('audio by mime or extension, whatever the sender claims', () => {
  for (const ext of 'm4a mp4 aac mp3 wav ogg opus flac amr 3gp webm wma aiff caf'.split(' ')) expect(kindForFile(`Rec.${ext.toUpperCase()}`, '')).toBe('audio');
  expect(kindForFile('Recording.m4a', 'video/mp4')).toBe('audio');
  expect(kindForFile('Recording.m4a', 'application/octet-stream')).toBe('audio');
  expect(kindForFile('1234', 'audio/x-m4a')).toBe('audio');
  expect(kindForFile('voice', 'Audio/AAC')).toBe('audio');
  expect(kindForFile('x', 'application/ogg')).toBe('audio');
  expect(kindForFile('clip.mov', 'video/quicktime')).toBe('unsupported');
});

test('names for shared files', () => {
  expect(nameForFile('Recording.m4a', 'audio/mp4')).toBe('Recording.m4a');
  expect(nameForFile('12345', 'audio/mp4')).toBe('12345.m4a');
  expect(nameForFile('unknown', 'audio/x-m4a')).toBe('unknown.m4a');
  expect(nameForFile(null, 'application/pdf')).toBe('shared.pdf');
  expect(nameForFile('Memo 2024.01.02', 'audio/mpeg')).toBe('Memo 2024.01.02.mp3');
  expect(nameForFile('report.pdf', 'application/octet-stream')).toBe('report.pdf');
  expect(nameForFile('photo.heic', 'image/heic')).toBe('photo.heic');
  expect(nameForFile('blob', '*/*')).toBe('blob.bin');
  expect(extForMime('audio/ogg; codecs=opus')).toBe('ogg');
  expect(extForMime('audio/vnd.wave')).toBe('wav');
});

test('whisper upload names use extensions OpenAI-style servers accept', () => {
  expect(whisperName('a.opus')).toBe('a.ogg');
  expect(whisperName('b.3gp')).toBe('b.mp4');
  expect(whisperName('c.m4a')).toBe('c.m4a');
  expect(whisperName('noext')).toBe('noext');
});

test('transcription timeout grows with file size', () => {
  expect(transcribeTimeout(0)).toBe(90000);
  expect(transcribeTimeout(10 * 1048576)).toBe(600000);
  expect(transcribeTimeout(1e9)).toBe(30 * 60000);
});

test('scan plan: text PDFs need no renders, scanned ones render blank pages', () => {
  const text = 'x'.repeat(40);
  expect(scanPlan([text, text], 5)).toBeNull();
  expect(scanPlan([], 5)).toBeNull();
  expect(scanPlan(['', ' ', '\n', '', '', '', ''], 5)).toEqual([1, 2, 3, 4, 5]);
  expect(scanPlan(['', text, '', ''], 5)).toEqual([1, 3, 4]);
});

test('bytes to base64 matches Buffer across chunk boundaries', () => {
  const b = new Uint8Array(0x8000 * 2 + 7).map((_, i) => (i * 31) & 255);
  expect(bytesToB64(b)).toBe(Buffer.from(b).toString('base64'));
  expect(bytesToB64(new Uint8Array())).toBe('');
});

test('rejects binary text', () => {
  expect(looksBinary('ab\u0000cd')).toBe(true);
  expect(looksBinary('héllo\n')).toBe(false);
});
