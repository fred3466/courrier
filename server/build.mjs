// Construit un seul fichier ESM : dist/index.js.
// @courrier/shared est inclus dans le bundle ; toutes les autres dépendances restent externes.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));

await build({
  entryPoints: [path.join(here, 'src/index.ts')],
  outfile: path.join(here, 'dist/index.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  logLevel: 'info',
  plugins: [
    {
      name: 'externals-sauf-shared',
      setup(b) {
        b.onResolve({ filter: /^[^./]/ }, (args) => {
          if (args.kind === 'entry-point') return null;
          if (args.path === '@courrier/shared') {
            return { path: path.join(here, '../shared/src/index.ts') };
          }
          return { path: args.path, external: true };
        });
      },
    },
  ],
});
