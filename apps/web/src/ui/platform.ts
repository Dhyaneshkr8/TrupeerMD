/** Platform detection shared by Button and Keys (kept apart so those two never import each other). */
export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
/** Modifier prefix for display strings: "⌘" or "Ctrl+". */
export const mod = isMac ? '⌘' : 'Ctrl+';
