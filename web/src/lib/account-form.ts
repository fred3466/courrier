/** Logique de l'ajout de compte : de la détection au formulaire, et des codes d'erreur aux conseils. */
import type { AccountCreate, AuthKind, ConnectionCheck, ConnectionTestResult, DiscoverResult, Security, ServerEndpoint } from '@courrier/shared';

export interface ServerForm {
  imap: ServerEndpoint;
  smtp: ServerEndpoint;
  username: string;
}

/** Formulaire prérempli par la détection ; à défaut, des valeurs usuelles à compléter. */
export function serverFormOf(found: DiscoverResult): ServerForm {
  return {
    imap: { ...(found.imap ?? { host: '', port: 993, security: 'tls' }) },
    smtp: { ...(found.smtp ?? { host: '', port: 465, security: 'tls' }) },
    username: found.username ?? found.email,
  };
}

const site = (host: string): string => host.trim().toLowerCase().split('.').slice(-2).join('.');

/**
 * Première configuration proposée (0 : la principale, puis les autres) chez un hébergeur où l'adresse n'est pas encore, ou -1.
 * « imap.mailo.com » et « mail.mailo.com » mènent à la même boîte : on compare les domaines, pas les noms complets.
 */
export function firstOtherServer(found: DiscoverResult, takenHosts: string[]): number {
  const taken = new Set(takenHosts.map(site));
  return [...(found.imap ? [found.imap] : []), ...(found.alternatives ?? []).map((a) => a.imap)].findIndex((e) => !taken.has(site(e.host)));
}

/** Port habituel d'un protocole selon la sécurité choisie. */
export function usualPort(kind: 'imap' | 'smtp', security: Security): number {
  if (kind === 'imap') return security === 'tls' ? 993 : 143;
  return security === 'tls' ? 465 : security === 'starttls' ? 587 : 25;
}

/** Change la sécurité ; le port suit, sauf s'il a été choisi à la main. */
export function withSecurity(kind: 'imap' | 'smtp', endpoint: ServerEndpoint, security: Security): ServerEndpoint {
  const usual = endpoint.port === usualPort(kind, endpoint.security);
  return { ...endpoint, security, port: usual ? usualPort(kind, security) : endpoint.port };
}

export const SECURITY_NAMES: Record<Security, string> = { tls: 'TLS', starttls: 'STARTTLS', none: 'Aucune' };

export function describeEndpoint(e: ServerEndpoint): string {
  return `${e.host || 'serveur à préciser'}, port ${e.port}`;
}

/** Google affiche ses mots de passe d'application en quatre groupes : les espaces n'en font pas partie. */
export function cleanPassword(password: string, authKind: AuthKind): string {
  return authKind === 'app-password' ? password.replace(/\s+/g, '') : password;
}

export function formProblem(form: ServerForm): string | null {
  for (const [name, e] of [['de réception', form.imap], ["d'envoi", form.smtp]] as const) {
    if (!e.host.trim()) return `Indiquez le serveur ${name}.`;
    if (!Number.isInteger(e.port) || e.port < 1 || e.port > 65535) return `Le port du serveur ${name} est invalide.`;
  }
  return form.username.trim() ? null : "Indiquez l'identifiant de connexion.";
}

/** Ce qui a échoué et quoi faire, sans jargon. */
export function explainCheck(kind: 'imap' | 'smtp', check: ConnectionCheck, context: { authKind: AuthKind; providerName?: string }): { title: string; advice: string } {
  const what = kind === 'imap' ? 'Réception' : 'Envoi';
  if (check.ok) return { title: `${what} : connexion réussie`, advice: '' };
  switch (check.code) {
    case 'auth':
      return {
        title: `${what} : identifiant ou mot de passe refusé`,
        advice:
          context.authKind === 'app-password'
            ? `${context.providerName ?? 'Ce fournisseur'} attend un mot de passe d'application, pas celui de votre compte. Suivez les étapes ci-dessus, puis collez-le.`
            : "Vérifiez le mot de passe. S'il est juste, l'identifiant est peut-être différent de l'adresse : voyez les réglages avancés.",
      };
    case 'network':
      return { title: `${what} : serveur introuvable`, advice: "Vérifiez le nom du serveur dans les réglages avancés, et que l'instance a bien accès à Internet." };
    case 'tls':
      return {
        title: `${what} : connexion chiffrée impossible`,
        advice: "Le type de sécurité ne correspond peut-être pas au port, ou le certificat n'est pas reconnu. Les deux se règlent dans les réglages avancés.",
      };
    case 'timeout':
      return { title: `${what} : pas de réponse`, advice: 'Le port est sans doute bloqué ou erroné. Essayez une autre configuration, ou un autre port.' };
    default:
      return { title: `${what} : échec`, advice: check.error ?? "Le serveur a refusé la connexion sans dire pourquoi." };
  }
}

/** Résultat du test à afficher : une seule ligne quand réception et envoi échouent pour la même raison. */
export function explainTest(test: ConnectionTestResult, context: { authKind: AuthKind; providerName?: string }): Array<{ ok: boolean; title: string; advice: string }> {
  const imap = { ok: test.imap.ok, ...explainCheck('imap', test.imap, context) };
  const smtp = { ok: test.smtp.ok, ...explainCheck('smtp', test.smtp, context) };
  if (!imap.ok && !smtp.ok && test.imap.code === test.smtp.code && imap.advice === smtp.advice) {
    return [{ ...imap, title: imap.title.replace('Réception :', 'Réception et envoi :') }];
  }
  return [imap, smtp];
}

/** Nom court proposé d'après l'adresse. */
export function suggestLabel(email: string, providerName?: string): string {
  if (providerName) return providerName.split(' ')[0] ?? providerName;
  const host = (email.split('@')[1] ?? '').split('.')[0] ?? '';
  return host ? host.charAt(0).toUpperCase() + host.slice(1) : 'Courrier';
}

/** Nom d'expéditeur proposé : « camille.martin@… » donne « Camille Martin ». */
export function suggestDisplayName(email: string): string {
  const parts = (email.split('@')[0] ?? '').split(/[._-]+/).filter((p) => /^\p{L}{2,}$/u.test(p));
  return parts.length >= 2 ? parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()).join(' ') : '';
}

export const HISTORY_OPTIONS = [
  { value: 30, label: '1 mois' },
  { value: 90, label: '3 mois' },
  { value: 365, label: '1 an' },
  { value: 0, label: 'Tout' },
];

export function buildAccountInput(args: {
  found: DiscoverResult;
  form: ServerForm;
  password: string;
  displayName: string;
  label: string;
  color: string;
  syncDays: number;
}): AccountCreate {
  const { found, form } = args;
  return {
    email: found.email,
    displayName: args.displayName.trim() || found.email,
    label: args.label.trim() || undefined,
    color: args.color,
    // Un autre serveur que celui du fournisseur reconnu n'en a pas les particularités (copie des envois, par exemple).
    providerId: found.imap && site(found.imap.host) !== site(form.imap.host) ? undefined : found.providerId,
    imap: { ...form.imap, host: form.imap.host.trim() },
    smtp: { ...form.smtp, host: form.smtp.host.trim() },
    username: form.username.trim(),
    password: cleanPassword(args.password, found.authKind),
    authKind: found.authKind,
    syncDays: args.syncDays,
  };
}
