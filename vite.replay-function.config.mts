import { defineConfig } from 'vite';

/** The Replay function as one file beside the Catalyst function that loads it. */
export default defineConfig({
  build: {
    ssr: 'src/replay/function.ts',
    outDir: 'zoho/functions/replay',
    emptyOutDir: false,
    target: 'node22',
    rolldownOptions: {
      output: { format: 'cjs', entryFileNames: 'replay.cjs', codeSplitting: false },
    },
  },
  ssr: { noExternal: true },
});
