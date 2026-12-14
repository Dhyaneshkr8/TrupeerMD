import { describe, expect, test } from 'vitest';
import { highlightToHtml, languageFor, tokenize } from '@truppermd/highlight';

const SAMPLES: Record<string, string> = {
  go: 'package main\n\nfunc main() {\n\tx := "hi" // comment\n\treturn 42\n}',
  json: '{\n  "id": "evt_1",\n  "count": 3,\n  "ok": true,\n  "v": null\n}',
  sql: "SELECT id, name FROM users WHERE id = 1 AND name = 'x'; -- c",
  bash: '#!/bin/bash\nexport FOO="bar"\nif [ -n "$FOO" ]; then echo $FOO; fi # done',
  xml: '<?xml version="1.0"?>\n<saml:Assertion ID="a1"><!-- c --><v>1</v></saml:Assertion>',
  typescript: 'const x: number = 1;\ninterface A { b: string }',
};

describe('tokenize', () => {
  test.each(Object.entries(SAMPLES))('%s produces tok-* classes and preserves the text', (lang, code) => {
    const toks = tokenize(code, lang);
    expect(toks.map((t) => t.text).join('')).toBe(code);
    const classes = new Set(toks.flatMap((t) => t.classes.split(' ').filter(Boolean)));
    expect(classes.size).toBeGreaterThan(1);
    for (const c of classes) expect(c).toMatch(/^tok-/);
  });

  test('aliases resolve', () => {
    for (const a of ['golang', 'sh', 'shell', 'zsh', 'postgres', 'saml', 'yml', 'ts', 'JSON', ' Go ']) {
      expect(languageFor(a)).not.toBeNull();
    }
  });

  test.each([['unknown-lang'], [''], [null], [undefined], ['text'], ['plaintext']])('%s returns the code as one plain token', (lang) => {
    const code = 'if (a < b) { return "x"; }\n\tline 2';
    expect(tokenize(code, lang as string | null)).toEqual([{ text: code, classes: '' }]);
  });

  test('highlightToHtml escapes markup', () => {
    const html = highlightToHtml('<script>alert("x")</script> & </code>', 'xml');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('</code>');
    expect(highlightToHtml('<b>&', null)).toBe('&lt;b&gt;&amp;');
  });

  test('empty input', () => {
    expect(tokenize('', 'go').map((t) => t.text).join('')).toBe('');
  });
});
