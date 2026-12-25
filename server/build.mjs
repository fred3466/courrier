// Construit dist/index.js (ESM). La démonstration part dans un fichier à part, chargé à la demande :
// sans cela, ses serveurs de courrier fictifs (dépendances facultatives) seraient exigés au démarrage.
// @courrier/shared est inclus dans le bundle ; toutes les autres dépendances restent externes.
import { rmSync } from 'node:fs';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const outdir = path.resolve(process.argv[2] ?? path.join(here, 'dist'));

rmSync(outdir, { recursive: true, force: true });
await build({
  entryPoints: [path.join(here, 'src/index.ts')],
  outdir,
  splitting: true,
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
