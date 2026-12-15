import { artifactHtml, splitArtifacts } from '../src/lib/artifacts';

test('splits complete artifacts out of markdown', () => {
  const text = [
    'Here you go:',
    '```html',
    '<!doctype html><html><head><title>Clock</title></head><body>hi</body></html>',
    '```',
    'And a snippet:',
    '```html',
    '<div>not a page</div>',
    '```',
    '```jsx',
    'export default function TodoApp() { return <p>x</p>; }',
    '```',
  ].join('\n');
  const s = splitArtifacts(text);
  expect(s.map((x) => ('md' in x ? 'md' : x.artifact.kind))).toEqual(['md', 'html', 'md', 'react']);
  expect(s[1]).toMatchObject({ artifact: { title: 'Clock', lang: 'html' } });
  expect(s[2]).toMatchObject({ md: expect.stringContaining('<div>not a page</div>') });
  expect(s[3]).toMatchObject({ artifact: { title: 'Todo App' } });
});

test('unclosed fences stay markdown; tags and titles are honored', () => {
  expect(splitArtifacts('```html\n<html><body>')).toEqual([{ md: '```html\n<html><body>' }]);
  const [a] = splitArtifacts('```html artifact title="Snake"\n<canvas></canvas>\n```');
  expect(a).toEqual({ artifact: expect.objectContaining({ kind: 'html', title: 'Snake' }) });
});

test('html gets the CSP after <head>, react code cannot close its script tag', () => {
  const html = artifactHtml({ kind: 'html', lang: 'html', title: '', code: '<!doctype html><html><head><title>x</title></head></html>' });
  expect(html.indexOf('Content-Security-Policy')).toBeGreaterThan(html.indexOf('<head>'));
  const react = artifactHtml({ kind: 'react', lang: 'jsx', title: '', code: 'const s = "</script>"; export default () => s;' });
  expect(react).not.toContain('"</script>"');
});
