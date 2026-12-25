import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/** The Replay page. It is built and served apart from the main app. */
export default defineConfig({
  root: 'src/replay/app',
  plugins: [react()],
  base: '',
  build: { outDir: '../../../dist/replay', emptyOutDir: true },
  server: { port: 4180, strictPort: true },
  preview: { port: 4181, strictPort: true },
});
