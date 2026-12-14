import { expect, test } from 'vitest';
import { openableUrl } from '../../apps/web/src/editor/links.ts';

test('only web, mail and phone links open; bare domains get https', () => {
  expect(openableUrl('https://example.com/a?b=1#c')).toBe('https://example.com/a?b=1#c');
  expect(openableUrl('HTTP://Example.com')).toBe('HTTP://Example.com');
  expect(openableUrl('mailto:a@b.co')).toBe('mailto:a@b.co');
  expect(openableUrl('tel:+15551234')).toBe('tel:+15551234');
  expect(openableUrl('google.com')).toBe('https://google.com');
  expect(openableUrl('docs.example.co.uk/path?q=1')).toBe('https://docs.example.co.uk/path?q=1');
  expect(openableUrl('  https://x.io  ')).toBe('https://x.io');
});

test('dangerous, relative and malformed targets never open', () => {
  for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>', 'file:///etc/passwd', 'vbscript:x', '/d/abc', '#frag', './a', '../a', 'no-dot', '', '   ', 'https://a b.com', 'java\nscript:alert(1)', null, undefined]) {
    expect(openableUrl(bad as string | null | undefined), String(bad)).toBeNull();
  }
});
