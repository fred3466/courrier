import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { defineConfig } from 'vitest/config';

// Mode « demo » : aperçu autonome en un seul fichier (dist-demo/index.html),
// DemoClient forcé, navigation en mémoire, aucun appel réseau.
export default defineConfig(({ mode }) => {
  const standalone = mode === 'demo';
  return {
    plugins: [react(), ...(standalone ? [viteSingleFile({ removeViteModuleLoader: true })] : [])],
    build: {
      outDir: standalone ? 'dist-demo' : 'dist',
      emptyOutDir: true,
      target: 'es2022',
      sourcemap: false,
      chunkSizeWarningLimit: 1500,
    },
    server: {
      port: 5173,
      proxy: { '/api': { target: 'http://localhost:8080', changeOrigin: false } },
    },
    test: {
      environment: 'node',
      include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
    },
  };
});
