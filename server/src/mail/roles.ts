/** Rôles des dossiers : drapeaux SPECIAL-USE d'abord, noms usuels (fr/en…) ensuite. */
import { foldText, type FolderRole } from '@courrier/shared';

export interface RemoteFolder {
  path: string;
  name: string;
  specialUse?: string;
  /** Origine du drapeau : 'extension' (serveur) fait autorité sur 'name' (déduit du nom). */
  specialUseSource?: 'user' | 'extension' | 'name';
  selectable: boolean;
}

const BY_FLAG: Record<string, FolderRole> = {
  '\\inbox': 'inbox',
  '\\sent': 'sent',
  '\\drafts': 'drafts',
  '\\trash': 'trash',
  '\\junk': 'spam',
  '\\archive': 'archive',
  '\\all': 'all',
};

const BY_NAME: Record<Exclude<FolderRole, 'inbox' | 'other' | 'all'>, string[]> = {
  sent: ['envoyes', 'elements envoyes', 'messages envoyes', 'courrier envoye', 'courriers envoyes', 'objets envoyes', 'sent', 'sent items', 'sent messages', 'sent mail', 'outbox envoyes'],
  drafts: ['brouillons', 'brouillon', 'drafts', 'draft', 'draftbox'],
  trash: ['corbeille', 'elements supprimes', 'messages supprimes', 'supprimes', 'trash', 'deleted', 'deleted items', 'deleted messages', 'bin'],
  spam: ['spam', 'junk', 'junk e mail', 'junk email', 'junk mail', 'bulk mail', 'bulk', 'indesirables', 'courrier indesirable', 'pourriel', 'pourriels', 'quarantaine', 'spambox'],
  archive: ['archive', 'archives', 'archived'],
};

/** Rôles synchronisés d'office ; ni corbeille, ni spam, ni « Tous les messages » (Gmail). */
export const DEFAULT_SYNCED_ROLES: ReadonlySet<FolderRole> = new Set<FolderRole>(['inbox', 'sent', 'drafts', 'archive']);

/** Attribue un rôle à chaque dossier. Un rôle (hors « other ») n'est donné qu'à un seul dossier du compte. */
export function assignRoles(folders: RemoteFolder[]): Map<string, FolderRole> {
  const roles = new Map<string, FolderRole>();
  const taken = new Set<FolderRole>();
  const give = (path: string, role: FolderRole): void => {
    if (role !== 'other' && taken.has(role)) return;
    roles.set(path, role);
    if (role !== 'other') taken.add(role);
  };

  for (const f of folders) if (f.path.toUpperCase() === 'INBOX') give(f.path, 'inbox');
  // 1. Drapeaux annoncés par le serveur ; 2. drapeaux déduits par la bibliothèque ; 3. nos propres noms.
  for (const fromServer of [true, false]) {
    for (const f of folders) {
      if (roles.has(f.path) || !f.selectable || !f.specialUse) continue;
      if ((f.specialUseSource !== 'name') !== fromServer) continue;
      const role = BY_FLAG[f.specialUse.toLowerCase()];
      // Gmail archive dans « Tous les messages » : un libellé nommé « Archives » n'y est qu'un libellé.
      if (role === 'archive' && !fromServer && taken.has('all')) continue;
      if (role) give(f.path, role);
    }
  }
  // Le dossier le moins profond l'emporte (« Archives » avant « Projets/Archives »).
  const byDepth = [...folders].sort((a, b) => a.path.length - b.path.length);
  for (const f of byDepth) {
    if (roles.has(f.path) || !f.selectable) continue;
    const name = foldText(f.name);
    for (const [role, names] of Object.entries(BY_NAME) as Array<[FolderRole, string[]]>) {
      if (role === 'archive' && taken.has('all')) continue;
      if (!taken.has(role) && names.includes(name)) {
        give(f.path, role);
        break;
      }
    }
  }
  for (const f of folders) if (!roles.has(f.path)) roles.set(f.path, 'other');
  return roles;
}

/** Nom donné au dossier quand il faut le créer. */
export const CREATED_FOLDER_NAMES: Partial<Record<FolderRole, string>> = {
  archive: 'Archives',
  trash: 'Corbeille',
  spam: 'Indésirables',
  sent: 'Envoyés',
  drafts: 'Brouillons',
};
