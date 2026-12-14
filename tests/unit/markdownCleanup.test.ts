import { describe, expect, it } from 'vitest';
import { cleanEmittedMarkdown } from '../../apps/web/src/editor/markdownCleanup.ts';

describe('cleanEmittedMarkdown', () => {
  it('drops <br /> blocks Milkdown emits for empty paragraphs', () => {
    expect(cleanEmittedMarkdown('<br />\n\nHello\n\n<br />\n\nWorld\n\n<br />', '# x')).toBe('Hello\n\nWorld');
    expect(cleanEmittedMarkdown('- <br />\n- item', '')).toBe('-\n- item');
  });

  it('keeps <br /> lines the original already had', () => {
    const md = 'a\n\n<br />\n\nb';
    expect(cleanEmittedMarkdown(md, md)).toBe(md);
  });

  it('widens one-dash table delimiter rows', () => {
    expect(cleanEmittedMarkdown('| a | b |\n| - | - |\n| 1 | 2 |', '')).toBe('| a | b |\n| --- | --- |\n| 1 | 2 |');
    // Aligned delimiter rows are left as Milkdown wrote them.
    expect(cleanEmittedMarkdown('| a |\n| :-: |\n| 1 |', '')).toBe('| a |\n| :-: |\n| 1 |');
  });

  it('never touches fenced code (backtick and tilde fences)', () => {
    const code = '```md\n\n<br />\n\n| a |\n| - |\n```';
    expect(cleanEmittedMarkdown(`text\n\n${code}\n\n<br />`, '')).toBe(`text\n\n${code}`);
    const tilde = '~~~\n- <br />\n| - |\n~~~';
    expect(cleanEmittedMarkdown(tilde, '')).toBe(tilde);
  });

  it('handles an unclosed fence and longer closing fences', () => {
    const open = '```\n<br />\n| - |';
    expect(cleanEmittedMarkdown(open, '')).toBe(open);
    const longer = '````\n```\n<br />\n````\n\n<br />';
    expect(cleanEmittedMarkdown(longer, '')).toBe('````\n```\n<br />\n````');
  });

  it('is a no-op for ordinary text', () => {
    expect(cleanEmittedMarkdown('# Title\n\nbody', '')).toBe('# Title\n\nbody');
  });
});
