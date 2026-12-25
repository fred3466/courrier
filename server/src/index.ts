/** Point d'entrée du serveur. */
import fs from 'node:fs';
import { buildApp } from './app';
import { loadConfig } from './config';
import { errorMessage } from './util';

// Base, clé et pièces jointes : lisibles par le seul compte qui fait tourner Courrier.
process.umask(0o077);
const config = loadConfig();

async function main(): Promise<void> {
  let stopDemo: (() => Promise<void>) | undefined;
  const app = await buildApp(config);
  const { ctx } = app;

  // Dernier filet : une erreur isolée (socket, bibliothèque) est journalisée, jamais fatale.
  process.on('uncaughtException', (err) => app.log.error({ err: errorMessage(err), stack: err.stack }, 'exception non rattrapée'));
  process.on('unhandledRejection', (err) => app.log.error({ err: errorMessage(err), stack: err instanceof Error ? err.stack : undefined }, 'promesse rejetée non rattrapée'));

  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) process.exit(1); // Deuxième signal : l'utilisateur insiste.
    stopping = true;
    app.log.info({ signal }, 'arrêt en cours');
    setTimeout(() => process.exit(1), 10_000).unref();
    app
      .close()
      .then(() => stopDemo?.())
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  // Fenêtre ou session fermée ; Ctrl+Pause sous Windows, qui ne connaît pas SIGTERM.
  process.on('SIGHUP', () => shutdown('SIGHUP'));
  if (process.platform === 'win32') process.on('SIGBREAK', () => shutdown('SIGBREAK'));

  if (config.demo && ctx.accounts.rows().some((a) => a.imap_host !== '127.0.0.1')) {
    throw new Error('ce dossier de données contient de vrais comptes. Choisissez-en un autre (COURRIER_DATA_DIR) pour la démonstration.');
  }

  await app.listen({ port: config.port, host: config.host });
  ctx.sync.start();
  if (config.demo) {
    const { startDemo } = await import('./demo/index');
    stopDemo = await startDemo(ctx);
  }
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error(`Démarrage impossible : ${errorMessage(err)}`);
  if (config.logFile) {
    try {
      fs.appendFileSync(config.logFile, `${new Date().toISOString()} Démarrage impossible : ${errorMessage(err)}\n`);
    } catch {
      // Le message est déjà sur la sortie d'erreur.
    }
  }
  // Le temps que le journal, à peine ouvert, finisse d'écrire.
  setTimeout(() => process.exit(1), 300);
});
