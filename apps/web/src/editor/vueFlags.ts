/**
 * Crepe's floating UI is built with Vue (esm-bundler build). Declare its compile-time feature
 * flags before Vue evaluates, which silences the dev warning.
 * Must be the first import of the editor module graph.
 */
const g = globalThis as Record<string, unknown>;
g.__VUE_OPTIONS_API__ ??= true;
g.__VUE_PROD_DEVTOOLS__ ??= false;
g.__VUE_PROD_HYDRATION_MISMATCH_DETAILS__ ??= false;
export {};
