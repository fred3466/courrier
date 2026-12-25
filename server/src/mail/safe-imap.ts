/**
 * Commandes IMAP qui déplacent ou effacent : le seul endroit où l'on appelle MOVE, COPY et EXPUNGE.
 *
 * Les raccourcis d'ImapFlow ne conviennent pas à du vrai courrier :
 *  - sans l'extension MOVE, `messageMove` efface l'original même si la copie a été refusée (quota, dossier absent) ;
 *  - sans l'extension UIDPLUS, `messageDelete` envoie EXPUNGE, qui efface aussi les messages marqués supprimés par un autre logiciel.
 */
import type { ImapFlow } from 'imapflow';
import { upstream } from '../errors';
import { chunk, compactUids, stripAngles } from '../util';
import { searchUids } from './sync/fetch';

/** Au-delà, la ligne de commande devient trop longue pour certains serveurs. */
const UIDS_PER_COMMAND = 500;
/** Messages d'identifiant proche examinés au plus (la recherche IMAP se fait par sous-chaîne). */
const MAX_CANDIDATES = 50;

export interface MoveResult {
  /** UID réellement déplacés. */
  moved: Set<number>;
  /** UID absents du dossier au moment du déplacement : supprimés ou déplacés ailleurs. */
  missing: Set<number>;
  /** Nouvel UID de chaque message, si le serveur l'annonce (UIDPLUS). */
  uidMap: Map<number, number>;
  /** Échec en cours de route : `moved` dit ce qui est déjà fait. */
  error?: unknown;
}

/** Efface définitivement ces messages du dossier ouvert, et eux seuls. Faux : ils restent seulement marqués supprimés. */
export async function expungeOnly(client: ImapFlow, uids: number[]): Promise<boolean> {
  if (uids.length === 0) return true;
  const range = compactUids(uids);
  if (!(await client.messageFlagsAdd(range, ['\\Deleted'], { uid: true }))) throw upstream('Le serveur a refusé la suppression.');
  if (!client.capabilities.has('UIDPLUS')) {
    // EXPUNGE viserait tout ce qui est marqué supprimé : on s'abstient s'il y a autre chose que nos messages.
    const ours = new Set(uids);
    const marked = await searchUids(client, { deleted: true });
    if (marked.some((u) => !ours.has(u))) return false;
  }
  if (!(await client.messageDelete(range, { uid: true }))) throw upstream('Le serveur a refusé la suppression.');
  return true;
}

/** Déplace des messages du dossier ouvert. Ne lève pas d'erreur : le résultat dit ce qui est fait et ce qui ne l'est pas. */
export async function moveMessages(client: ImapFlow, uids: number[], destination: string): Promise<MoveResult> {
  const result: MoveResult = { moved: new Set(), missing: new Set(), uidMap: new Map() };
  try {
    for (const part of chunk([...new Set(uids)], UIDS_PER_COMMAND)) {
      const there = new Set(await searchUids(client, { uid: compactUids(part), deleted: false }));
      const present = part.filter((u) => there.has(u));
      for (const u of part) if (!there.has(u)) result.missing.add(u);
      if (present.length === 0) continue;
      const range = compactUids(present);
      const native = client.capabilities.has('MOVE');
      const done = native ? await client.messageMove(range, destination, { uid: true }) : await client.messageCopy(range, destination, { uid: true });
      // Copie refusée : on ne touche surtout pas à l'original.
      if (!done) throw upstream('Le serveur a refusé le déplacement.');
      if (!native) await expungeOnly(client, present);
      for (const u of present) result.moved.add(u);
      for (const [from, to] of done.uidMap ?? []) result.uidMap.set(from, to);
    }
  } catch (err) {
    result.error = err;
  }
  return result;
}

/** UID du dossier ouvert portant exactement ce Message-ID, du plus ancien au plus récent. */
export async function findByMessageId(client: ImapFlow, messageId: string): Promise<number[]> {
  const candidates = (await searchUids(client, { header: { 'message-id': messageId } })).sort((a, b) => a - b).slice(-MAX_CANDIDATES);
  if (candidates.length === 0) return [];
  const exact: number[] = [];
  for await (const m of client.fetch(compactUids(candidates), { uid: true, envelope: true }, { uid: true })) {
    if (m.uid && stripAngles(m.envelope?.messageId) === messageId) exact.push(m.uid);
  }
  return exact.sort((a, b) => a - b);
}
