import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: {
    host: true,
    port: 5173,
    watch: {
      // Windows editors/tools create short-lived temp dirs next to the file being written;
      // watching them can throw EBUSY and kill the dev server.
      ignored: ['**/.artifacts/**', '**/*.tmpdir/**', '**/*.tmp']
    }
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-three': ['three']
        }
      }
    }
  }
});
