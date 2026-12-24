import { defineConfig } from 'vite';

/** The deal desk as one file beside the Catalyst function that loads it. */
export default defineConfig({
  build: {
    ssr: 'src/zoho/function.ts',
    outDir: 'zoho/functions/dealdesk',
    emptyOutDir: false,
    target: 'node22',
    rolldownOptions: {
      output: { format: 'cjs', entryFileNames: 'desk.cjs', codeSplitting: false },
    },
  },
  ssr: { noExternal: true },
});
