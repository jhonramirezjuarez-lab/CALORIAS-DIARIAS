import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    outDir: 'www',
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 4173,
    host: '127.0.0.1',
  },
});
