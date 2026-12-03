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
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three')) return 'vendor-three';
          if (id.includes('/src/client/render/')) return 'game-render';
          if (id.includes('/src/shared/')) return 'game-sim';
          if (id.includes('/src/client/ui/')) return 'game-ui';
        }
      }
    }
  }
});
