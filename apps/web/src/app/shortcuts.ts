/**
 * Single source of truth for user-facing shortcuts. Combos use "Mod" for ⌘ / Ctrl and are
 * rendered per platform by ui/Keys. Bindings live where they are handled; keep this in sync.
 */
export type ShortcutItem = {
  label: string;
  /** Key combos; several entries are alternatives. */
  keys?: string[];
  /** Markdown typed into the editor, shown as code. */
  type?: string;
  /** Finishing key after the typed markdown. */
  then?: string;
  hint?: string;
  keywords?: string;
};
export type ShortcutSection = { id: string; title: string; context?: string; items: ShortcutItem[] };

export const SHORTCUTS = {
  shortcuts: ['Mod+/', '?'],
  exportPdf: 'Mod+P',
  history: 'Mod+Shift+H',
  reading: 'Mod+Shift+E',
  rename: 'F2',
};

export const SECTIONS: ShortcutSection[] = [
  {
    id: 'general',
    title: 'General',
    items: [
      { label: 'Keyboard shortcuts', keys: SHORTCUTS.shortcuts, keywords: 'help' },
      { label: 'Export PDF', keys: [SHORTCUTS.exportPdf], keywords: 'download print' },
      { label: 'Version history', keys: [SHORTCUTS.history], keywords: 'restore revert versions' },
      { label: 'Find in document', keys: ['Mod+F'], keywords: 'search replace' },
      { label: 'Search all documents', keys: ['Mod+Shift+F'], keywords: 'find global sidebar' },
      { label: 'Rename document', keys: [SHORTCUTS.rename], keywords: 'name title file' },
      { label: 'Reading view / editing view', keys: [SHORTCUTS.reading], keywords: 'preview read only obsidian' },
      { label: 'Close panel or dialog', keys: ['Esc'] },
    ],
  },
  {
    id: 'tabs',
    title: 'Tabs',
    items: [
      { label: 'Go to tab 1–8 (9 = last)', keys: ['Alt+1–9'], keywords: 'switch document' },
      { label: 'Previous / next tab', keys: ['Alt+Shift+[', 'Alt+Shift+]'] },
      { label: 'Close tab', keys: ['Alt+W', 'Delete'], hint: 'Delete with a tab focused' },
      {
        label: 'Move tab left / right',
        keys: ['Alt+Shift+←', 'Alt+Shift+→'],
        keywords: 'reorder drag',
        hint: 'with a tab focused',
      },
    ],
  },
  {
    id: 'format',
    title: 'Text formatting',
    items: [
      { label: 'Bold', keys: ['Mod+B'] },
      { label: 'Italic', keys: ['Mod+I'] },
      { label: 'Strikethrough', keys: ['Mod+Shift+X'] },
      { label: 'Inline code', keys: ['Mod+E'] },
      { label: 'Link', keys: ['Mod+K'], keywords: 'url' },
      { label: 'Undo', keys: ['Mod+Z'] },
      { label: 'Redo', keys: ['Mod+Shift+Z'] },
    ],
  },
  {
    id: 'blocks',
    title: 'Blocks',
    items: [
      { label: 'Insert block', keys: ['/'], keywords: 'slash menu image table' },
      { label: 'Normal text', keys: ['Mod+Alt+0'], keywords: 'paragraph' },
      { label: 'Heading 1–6', keys: ['Mod+Alt+1–6'], keywords: 'title' },
      { label: 'Bulleted list', keys: ['Mod+Shift+8'] },
      { label: 'Numbered list', keys: ['Mod+Shift+7'], keywords: 'ordered' },
      { label: 'Task list', keys: ['Mod+Shift+9'], keywords: 'checkbox todo' },
      { label: 'Quote', keys: ['Mod+Shift+B'], keywords: 'blockquote' },
      { label: 'Code block', keys: ['Mod+Alt+C'] },
      { label: 'Indent / outdent', keys: ['Tab', 'Shift+Tab'], keywords: 'list nest' },
      { label: 'Table: next row / new row', keys: ['Enter'], keywords: 'table cell down add' },
      { label: 'Table: line break in a cell', keys: ['Shift+Enter'], keywords: 'table cell br newline' },
      { label: 'Table: next / previous cell', keys: ['Tab', 'Shift+Tab'], keywords: 'table cell' },
    ],
  },
  {
    id: 'markdown',
    title: 'Markdown',
    context: 'Type at the start of a line',
    items: [
      { label: 'Heading 1', type: '#', then: 'Space' },
      { label: 'Heading 2', type: '##', then: 'Space' },
      { label: 'Heading 3', type: '###', then: 'Space' },
      { label: 'Bulleted list', type: '-', then: 'Space' },
      { label: 'Numbered list', type: '1.', then: 'Space' },
      { label: 'Task list', type: '[ ]', then: 'Space', keywords: 'checkbox todo' },
      { label: 'Quote', type: '>', then: 'Space' },
      { label: 'Code block', type: '```', then: 'Enter', hint: 'Add a language after the backticks' },
      { label: 'Table', type: '|3x2|', then: 'Space', hint: 'Columns × rows' },
      { label: 'Divider', type: '---', keywords: 'rule hr' },
      { label: 'Bold', type: '**text**' },
      { label: 'Italic', type: '*text*' },
      { label: 'Inline code', type: '`code`' },
      { label: 'Strikethrough', type: '~~text~~' },
    ],
  },
  {
    id: 'images',
    title: 'Screenshots in the document',
    items: [
      {
        label: 'Paste screenshot',
        keys: ['Mod+V'],
        hint: 'Or drag a file in, or type /image',
        keywords: 'insert upload drop',
      },
      { label: 'Edit selected screenshot', keys: ['Enter'], hint: 'Or double-click it', keywords: 'annotate open' },
      { label: 'Edit alt text', keys: ['A'], hint: 'With a screenshot selected', keywords: 'accessibility' },
    ],
  },
  {
    id: 'annotator',
    title: 'Screenshot editor',
    context: 'While editing a screenshot',
    items: [
      { label: 'Select', keys: ['V'], keywords: 'move pointer' },
      { label: 'Rectangle', keys: ['R'], keywords: 'box shape' },
      { label: 'Ellipse', keys: ['E'], keywords: 'circle shape' },
      { label: 'Arrow', keys: ['A'] },
      { label: 'Line', keys: ['L'] },
      { label: 'Text', keys: ['T'], keywords: 'label' },
      { label: 'Redact', keys: ['B'], keywords: 'blur pixelate hide' },
      { label: 'Crop', keys: ['C'] },
      { label: 'Step number', keys: ['N'], keywords: 'counter' },
      { label: 'Stroke size', keys: ['1–6'], keywords: 'thickness' },
      { label: 'Undo', keys: ['Mod+Z'] },
      { label: 'Redo', keys: ['Mod+Shift+Z'] },
      { label: 'Duplicate', keys: ['Mod+D'], keywords: 'copy' },
      { label: 'Delete', keys: ['Backspace'], keywords: 'remove' },
      { label: 'Nudge', keys: ['Arrows'], hint: 'Hold Shift for 10 px', keywords: 'move' },
      { label: 'Bring forward / send backward', keys: ['Mod+]', 'Mod+['], keywords: 'order layer' },
      { label: 'Pan', keys: ['Space'], hint: 'Hold and drag', keywords: 'move hand' },
      { label: 'Zoom in / out', keys: ['Mod+Plus', 'Mod+Minus'] },
      { label: 'Fit to screen', keys: ['Mod+0'], keywords: 'zoom reset' },
      { label: 'Apply crop', keys: ['Enter'] },
      { label: 'Save and close', keys: ['Mod+Enter'], keywords: 'done apply' },
      { label: 'Cancel', keys: ['Esc'], keywords: 'discard close' },
    ],
  },
];
