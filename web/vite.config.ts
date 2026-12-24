import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { defineConfig } from 'vitest/config';

/** Application installable : liens dans la page, puis empreinte et liste des fichiers inscrites dans le service worker. */
function pwa(): Plugin {
  let outDir = 'dist';
  return {
    name: 'courrier-pwa',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    transformIndexHtml: () => [
      { tag: 'link', attrs: { rel: 'manifest', href: '/manifest.webmanifest' }, injectTo: 'head' },
      { tag: 'link', attrs: { rel: 'apple-touch-icon', href: '/icons/apple-touch-icon.png' }, injectTo: 'head' },
    ],
    writeBundle(_options, bundle) {
      const assets = Object.keys(bundle)
        .filter((name) => name.startsWith('assets/'))
        .sort();
      const file = resolve(outDir, 'sw.js');
      const source = readFileSync(file, 'utf8');
      const version = createHash('sha256').update(source).update(assets.join('\n')).digest('hex').slice(0, 12);
      writeFileSync(file, source.replace('__VERSION__', version).replace(' /* __ASSETS__ */', assets.map((a) => `, '/${a}'`).join('')));
    },
  };
}

// Mode « demo » : aperçu autonome en un seul fichier (dist-demo/index.html),
// DemoClient forcé, navigation en mémoire, aucun appel réseau, rien d'installable.
export default defineConfig(({ mode }) => {
  const standalone = mode === 'demo';
  return {
    plugins: [react(), standalone ? viteSingleFile({ removeViteModuleLoader: true }) : pwa()],
    publicDir: standalone ? false : 'public',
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
