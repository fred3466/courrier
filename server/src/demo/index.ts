/** Mode démonstration : serveurs de courrier locaux, deux comptes fictifs, et la vraie chaîne de synchro. */
import type { AccountCreate } from '@courrier/shared';
import type { AppContext } from '../context';
import { errorMessage } from '../util';
import { liveMails, PERSO, personalCorpus, PRO, professionalCorpus } from './corpus';
import { seedGestures, seedRules } from './organization';
import { FakeImap, FakeSmtp } from './mail-servers';

export const DEMO_PASSWORD = 'courrier-demo';
const LIVE_DELAYS_MS = [45_000, 150_000];

export async function startDemo(ctx: AppContext): Promise<() => Promise<void>> {
  if (!ctx.auth.isSetup()) {
    await ctx.auth.setPassword(DEMO_PASSWORD);
    ctx.log.info(`Démonstration : mot de passe d'accès « ${DEMO_PASSWORD} »`);
  }
  // Les serveurs repartent de zéro à chaque lancement : les comptes de la fois précédente aussi.
  for (const a of ctx.accounts.rows()) if (a.email === PERSO.email || a.email === PRO.email) await ctx.accounts.remove(a.id);

  await seedRules(ctx);

  const box = async (who: typeof PERSO, folders: ReturnType<typeof personalCorpus>) => ({
    who,
    imap: await FakeImap.start({ user: who.email, password: who.password, folders }),
    smtp: await FakeSmtp.start({ user: who.email, password: who.password }),
  });
  const perso = await box(PERSO, personalCorpus());
  const pro = await box(PRO, professionalCorpus());

  // Un message envoyé d'un compte fictif à l'autre arrive vraiment.
  for (const sender of [perso, pro]) {
    sender.smtp.onMail = (mail) => {
      for (const target of [perso, pro]) if (mail.to.some((a) => a.toLowerCase() === target.who.email)) target.imap.deliver(mail.raw);
    };
  }

  for (const [b, label, color] of [[perso, 'Perso', '#2563eb'], [pro, 'Atelier', '#ea580c']] as const) {
    const input: AccountCreate = {
      email: b.who.email,
      displayName: b.who.name,
      label,
      color,
      imap: { host: '127.0.0.1', port: b.imap.port, security: 'none' },
      smtp: { host: '127.0.0.1', port: b.smtp.port, security: 'none' },
      username: b.who.email,
      password: b.who.password,
      authKind: 'password',
      signature: label === 'Atelier' ? 'Camille Dubois\nAtelier Exemple' : 'Camille',
    };
    await ctx.accounts.create(input);
  }
  // Sans attendre : la démonstration est déjà utilisable.
  void ctx.sync
    .settle()
    .then(() => ctx.db.open && seedGestures(ctx))
    .catch((err: unknown) => ctx.log.warn(errorMessage(err)));
  const timers = liveMails().map((live, i) =>
    setTimeout(() => (live.account === 'perso' ? perso : pro).imap.deliver(live.mail.raw), LIVE_DELAYS_MS[i] ?? 60_000),
  );
  return async () => {
    for (const t of timers) clearTimeout(t);
    await Promise.all([perso, pro].flatMap((b) => [b.imap.stop(), b.smtp.stop()])).catch((err: unknown) => ctx.log.warn(errorMessage(err)));
  };
}
