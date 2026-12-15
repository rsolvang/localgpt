// package exports only an `import` condition, which jest's resolver doesn't pick
import remend from '../node_modules/remend/dist/index.js';
import { linkCitations, linkifyMarkdown, normalizeHref, unescapeAutolinks } from '../src/lib/citations';

describe('linkifyMarkdown', () => {
  test('wraps bare scheme URLs as autolinks', () => {
    expect(linkifyMarkdown('see https://example.com now')).toBe('see <https://example.com> now');
    expect(linkifyMarkdown('https://example.com')).toBe('<https://example.com>');
    expect(linkifyMarkdown('HTTP://EXAMPLE.COM/A')).toBe('<HTTP://EXAMPLE.COM/A>');
  });

  test('URLs md4c permissive autolinks reject', () => {
    for (const url of [
      'http://localhost:3000/api',
      'http://192.168.1.5:8188/view?filename=a.png',
      'https://medium.com/@user/post-1',
      'https://www.google.com/maps/@25.2,55.3,15z',
      'https://en.wikipedia.org/wiki/Foo_(bar)',
      'https://x.com/search?q=hello%20world&src=typed',
      'https://x.com/login?next=/home',
      'https://example.com/page#:~:text=hi',
      'https://x.com/a~b',
    ])
      expect(linkifyMarkdown(`go ${url} ok`)).toBe(`go <${url}> ok`);
  });

  test('strips trailing punctuation and emphasis markers', () => {
    expect(linkifyMarkdown('Visit https://example.com.')).toBe('Visit <https://example.com>.');
    expect(linkifyMarkdown('a https://example.com/x, b')).toBe('a <https://example.com/x>, b');
    expect(linkifyMarkdown('is it https://example.com?')).toBe('is it <https://example.com>?');
    expect(linkifyMarkdown('Site: https://example.com: done')).toBe('Site: <https://example.com>: done');
    expect(linkifyMarkdown('**https://example.com**')).toBe('**<https://example.com>**');
    expect(linkifyMarkdown('_https://example.com_')).toBe('_<https://example.com>_');
    expect(linkifyMarkdown('~~https://example.com~~')).toBe('~~<https://example.com>~~');
  });

  test('balances parentheses', () => {
    expect(linkifyMarkdown('(see https://example.com/a)')).toBe('(see <https://example.com/a>)');
    expect(linkifyMarkdown('(https://en.wikipedia.org/wiki/Foo_(bar))')).toBe('(<https://en.wikipedia.org/wiki/Foo_(bar)>)');
    expect(linkifyMarkdown('(https://en.wikipedia.org/wiki/Foo_(bar)).')).toBe('(<https://en.wikipedia.org/wiki/Foo_(bar)>).');
  });

  test('stops at quotes, brackets, pipes and CJK punctuation', () => {
    expect(linkifyMarkdown('"https://example.com"')).toBe('"<https://example.com>"');
    expect(linkifyMarkdown("'https://example.com'")).toBe("'<https://example.com>'");
    expect(linkifyMarkdown('“https://example.com”')).toBe('“<https://example.com>”');
    expect(linkifyMarkdown('[https://example.com]')).toBe('[<https://example.com>]');
    expect(linkifyMarkdown('| https://example.com | x |')).toBe('| <https://example.com> | x |');
    expect(linkifyMarkdown('网址https://example.com。下一个')).toBe('网址<https://example.com>。下一个');
    expect(linkifyMarkdown('see https://example.com…')).toBe('see <https://example.com>…');
  });

  test('www. links get an https href and escaped label', () => {
    expect(linkifyMarkdown('go to www.example.com.')).toBe('go to [www.example.com](<https://www.example.com>).');
    expect(linkifyMarkdown('www.example.com/a_b_c')).toBe('[www.example.com/a\\_b\\_c](<https://www.example.com/a_b_c>)');
    expect(linkifyMarkdown('www.example')).toBe('www.example');
    expect(linkifyMarkdown('www.')).toBe('www.');
  });

  test('works inside lists, headings, blockquotes and tables', () => {
    expect(linkifyMarkdown('- https://a.com\n1. https://b.com\n# https://c.com\n> https://d.com')).toBe(
      '- <https://a.com>\n1. <https://b.com>\n# <https://c.com>\n> <https://d.com>',
    );
    expect(linkifyMarkdown('| a | b |\n|---|---|\n| x | https://x.com/a |')).toBe('| a | b |\n|---|---|\n| x | <https://x.com/a> |');
  });

  test('leaves existing links, autolinks, images and reference definitions alone', () => {
    for (const md of [
      '[docs](https://example.com)',
      '[https://example.com](https://example.com)',
      '[see https://a.com](https://a.com "title")',
      '[wiki](https://en.wikipedia.org/wiki/Foo_(bar))',
      '[Report [1]](https://example.com)',
      '![img](https://example.com/a.png)',
      '<https://example.com>',
      '<mailto:me@example.com>',
      'text\n[ref]: https://example.com',
      '[a](chat:abc123)',
    ])
      expect(linkifyMarkdown(md)).toBe(md);
  });

  test('skips code fences and non-URL code spans', () => {
    const fenced = '```bash\ncurl https://example.com/api\n```';
    expect(linkifyMarkdown(fenced)).toBe(fenced);
    expect(linkifyMarkdown('~~~\nhttps://example.com\n~~~')).toBe('~~~\nhttps://example.com\n~~~');
    expect(linkifyMarkdown('```\nhttps://open.example.com')).toBe('```\nhttps://open.example.com');
    expect(linkifyMarkdown('run `curl https://example.com`')).toBe('run `curl https://example.com`');
    expect(linkifyMarkdown('``a https://example.com``')).toBe('``a https://example.com``');
    expect(linkifyMarkdown('```js\nx\n```\nsee https://a.com')).toBe('```js\nx\n```\nsee <https://a.com>');
  });

  test('a code span that is just a URL becomes a link', () => {
    expect(linkifyMarkdown('open `https://example.com/a_b`')).toBe('open [`https://example.com/a_b`](<https://example.com/a_b>)');
    expect(linkifyMarkdown('`www.example.com`')).toBe('[`www.example.com`](<https://www.example.com>)');
    expect(linkifyMarkdown('`https://example.com.`')).toBe('`https://example.com.`');
  });

  test('does not match inside words, emails or other URLs', () => {
    expect(linkifyMarkdown('xhttps://example.com')).toBe('xhttps://example.com');
    expect(linkifyMarkdown('me@www.example.com')).toBe('me@www.example.com');
    expect(linkifyMarkdown('foo.www.example.com')).toBe('foo.www.example.com');
    expect(linkifyMarkdown('https://')).toBe('https://');
    expect(linkifyMarkdown('no links here')).toBe('no links here');
  });

  test('multiple URLs in one line', () => {
    expect(linkifyMarkdown('https://a.com and https://b.com/x.')).toBe('<https://a.com> and <https://b.com/x>.');
  });

  test('survives remend while streaming', () => {
    const stream = (md: string) => unescapeAutolinks(remend(linkifyMarkdown(md)));
    expect(stream('see https://x.com/a~b and 20~25')).toBe('see <https://x.com/a~b> and 20\\~25');
    expect(stream('see https://x.com/a_b **bold')).toBe('see <https://x.com/a_b> **bold**');
    expect(stream('see www.x.com/a_b and')).toBe('see [www.x.com/a\\_b](<https://www.x.com/a_b>) and');
    expect(stream('see www.x.com/~a~b and')).toBe('see [www.x.com/\\~a\\~b](<https://www.x.com/~a~b>) and');
    expect(stream('open `https://x.com/a_b`')).toBe('open [`https://x.com/a_b`](<https://x.com/a_b>)');
    expect(stream('half https://x.com/pa')).toBe('half <https://x.com/pa>');
    expect(stream('see [docs](https://x.co')).toBe('see [docs](streamdown:incomplete-link)');
    expect(stream('see [docs](<https://x.co')).toBe('see [docs](streamdown:incomplete-link)');
    expect(linkifyMarkdown('see <https://x.co')).toBe('see <https://x.co');
  });
});

describe('normalizeHref', () => {
  test('keeps schemes, lowercasing them', () => {
    expect(normalizeHref('https://example.com/A')).toBe('https://example.com/A');
    expect(normalizeHref('HTTPS://example.com')).toBe('https://example.com');
    expect(normalizeHref('mailto:me@example.com')).toBe('mailto:me@example.com');
    expect(normalizeHref('tel:+971500000000')).toBe('tel:+971500000000');
  });

  test('adds a scheme to scheme-less hosts', () => {
    expect(normalizeHref('example.com')).toBe('https://example.com');
    expect(normalizeHref(' www.example.com/a?b=1 ')).toBe('https://www.example.com/a?b=1');
    expect(normalizeHref('example.com:8080/x')).toBe('https://example.com:8080/x');
    expect(normalizeHref('//cdn.example.com/x.js')).toBe('https://cdn.example.com/x.js');
    expect(normalizeHref('localhost:3000')).toBe('http://localhost:3000');
    expect(normalizeHref('192.168.1.5:8188/view')).toBe('http://192.168.1.5:8188/view');
    expect(normalizeHref('printer.local')).toBe('http://printer.local');
    expect(normalizeHref('me@example.com')).toBe('mailto:me@example.com');
  });

  test('nothing to open', () => {
    expect(normalizeHref('')).toBeNull();
    expect(normalizeHref('#section')).toBeNull();
    expect(normalizeHref('/relative/path')).toBeNull();
    expect(normalizeHref('README')).toBeNull();
    expect(normalizeHref('some text')).toBeNull();
  });
});

describe('linkCitations', () => {
  test('links bare citations in range', () => {
    expect(linkCitations('fact [1][2] and [9]', 2)).toBe('fact \u200A[\u2009¹\u2009](cite:1)\u200A[\u2009²\u2009](cite:2) and [9]');
  });

  test('leaves citation-looking brackets inside links, autolinks and code alone', () => {
    for (const md of ['[Report [1]](https://example.com)', '[1](https://example.com)', '<https://example.com/a[1]>', '`arr[1]`', '[1]: https://example.com'])
      expect(linkCitations(md, 3)).toBe(md);
  });

  test('composes with linkify', () => {
    expect(linkCitations(linkifyMarkdown('see https://example.com [1].'), 1)).toBe('see <https://example.com> \u200A[\u2009¹\u2009](cite:1).');
  });
});

describe('splitUrls', () => {
  const { splitUrls } = require('../src/lib/citations');
  it('splits bare URLs out of plain text', () => {
    expect(splitUrls('see https://a.com/x. and www.b.org, ok')).toEqual(['see ', 'https://a.com/x', '. and ', 'www.b.org', ', ok']);
  });
  it('leaves text without URLs whole and skips mid-word', () => {
    expect(splitUrls('no links here')).toEqual(['no links here']);
    expect(splitUrls('foohttps://a.com')).toEqual(['foohttps://a.com']);
  });
});
