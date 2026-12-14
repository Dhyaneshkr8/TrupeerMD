import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const api = `http://127.0.0.1:${process.env.API_PORT ?? process.env.PORT ?? 3000}`;

/**
 * Milkdown's block handle finds the hovered block through a hard-coded `throttle(..., 200)`, so the
 * ⠿ handle (and the drag source under it) trails the pointer by up to 200 ms. The value is private
 * to the class, so shorten it at build time. Fails loudly if a Milkdown upgrade changes the line,
 * rather than silently going back to a laggy handle.
 */
const HOVER_THROTTLE_MS = 16;
function fastBlockHandle(): Plugin {
  const needle = 'throttle((view, event) => this.#locate(view, event.clientY), 200)';
  return {
    name: 'truppermd:fast-block-handle',
    enforce: 'pre',
    transform(code, id) {
      if (!/@milkdown[\\/]plugin-block[\\/]lib[\\/]index\.js/.test(id)) return null;
      if (!code.includes(needle)) {
        this.error('fast-block-handle: Milkdown block hover throttle not found; update vite.config.ts for the new @milkdown/plugin-block');
      }
      return { code: code.replace(needle, needle.replace('200', String(HOVER_THROTTLE_MS))), map: null };
    },
  };
}

export default defineConfig({
  plugins: [fastBlockHandle(), react()],
  // Dev: serve the patched package as-is instead of pre-bundling it (pre-bundling skips plugins).
  optimizeDeps: { exclude: ['@milkdown/plugin-block'], include: ['@milkdown/plugin-block > lodash-es'] },
  server: {
    port: 5173,
    strictPort: false,
    proxy: { '/api': api, '/health': api },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    chunkSizeWarningLimit: 2500,
  },
});
