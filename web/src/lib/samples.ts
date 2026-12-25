/** Lignes d'exemple de l'écran d'affichage : du vrai courrier si possible, sinon deux conversations fictives. */
import type { Account, ConversationSummary, Label } from '@courrier/shared';

const hoursAgo = (h: number, now: number): string => new Date(now - h * 3_600_000).toISOString();

function fictional(accounts: Account[], labels: Label[], now: number): { unread: ConversationSummary; read: ConversationSummary } {
  const account = (i: number) => accounts[i % Math.max(1, accounts.length)]?.id ?? '';
  const labelIds = labels.map((l) => l.id);
  const base = {
    hasDraft: false,
    colorMode: 'inherit' as const,
    color: null,
    muted: false,
    pinned: false,
    inInbox: true,
    identity: 'thread' as const,
    lastDirection: 'in' as const,
    priority: null,
  };
  return {
    unread: {
      ...base,
      id: 'exemple-non-lu',
      title: 'Repas de dimanche : qui apporte quoi ?',
      participants: [
        { name: 'Françoise Martin', address: 'francoise@exemple.fr' },
        { name: 'Karim Benali', address: 'karim@exemple.fr' },
      ],
      accountIds: [account(0)],
      messageCount: 4,
      unreadCount: 2,
      hasAttachments: true,
      flagged: true,
      lastMessageAt: hoursAgo(26, now),
      lastIncomingAt: hoursAgo(26, now),
      snippet: 'On sera finalement onze à table. Tu peux prévoir un peu plus de saumon et un grand plat ? Je m’occupe du pain et du fromage, et Karim apporte le dessert.',
      lastFrom: { name: 'Françoise Martin', address: 'francoise@exemple.fr' },
      labelIds: labelIds.slice(0, 1),
      effectivePriority: 3,
      effectiveColor: '#db2777',
      heat: 74,
      size: 178_000,
      lastFolder: { accountId: account(0), role: 'inbox', name: 'Boîte de réception' },
    },
    read: {
      ...base,
      id: 'exemple-lu',
      title: 'Votre facture de décembre est disponible',
      participants: [{ name: 'Énergie Soleil', address: 'facturation@exemple.fr' }],
      accountIds: [account(1)],
      messageCount: 1,
      unreadCount: 0,
      hasAttachments: true,
      flagged: false,
      lastMessageAt: hoursAgo(75, now),
      lastIncomingAt: hoursAgo(75, now),
      snippet: "Votre facture s'élève à 94,17 € TTC. Elle sera prélevée le 8 janvier.",
      lastFrom: { name: 'Énergie Soleil', address: 'facturation@exemple.fr' },
      labelIds: labelIds.slice(1, 2),
      effectivePriority: 2,
      effectiveColor: '#ca8a04',
      heat: 21,
      size: 53_000,
      lastFolder: { accountId: account(1), role: 'inbox', name: 'Boîte de réception' },
    },
  };
}

/** Plus une conversation porte d'éléments, plus l'aperçu en montre à régler. */
function richness(c: ConversationSummary): number {
  return (
    +c.hasAttachments * 2 + +(c.effectivePriority !== 2) * 2 + +(c.labelIds.length > 0) * 2 + +c.flagged + +(c.messageCount > 1) + +(c.participants.length > 0) * 2 + +(c.snippet.length > 90) * 2 -
    +c.muted * 6 - +c.hasDraft - +c.pinned
  );
}

/** Une ligne non lue puis une ligne lue, de comptes différents si possible. */
export function previewSamples(real: ConversationSummary[], accounts: Account[], labels: Label[], now: number): ConversationSummary[] {
  const best = (list: ConversationSummary[]) => [...list].sort((a, b) => richness(b) - richness(a))[0];
  const example = fictional(accounts, labels, now);
  const unread = best(real.filter((c) => c.unreadCount > 0)) ?? example.unread;
  const readOnes = real.filter((c) => c.unreadCount === 0);
  const elsewhere = readOnes.filter((c) => c.accountIds[0] !== unread.accountIds[0]);
  return [unread, best(elsewhere) ?? best(readOnes) ?? example.read];
}
