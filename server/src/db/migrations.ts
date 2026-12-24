import { SCHEMA_V1 } from './schema';
import { SCHEMA_V2 } from './schema-v2';

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/**
 * Migrations versionnées. La version courante est stockée dans meta.schema_version.
 * Pour faire évoluer le schéma : ajouter une entrée ici (version suivante, SQL incrémental)
 * et reporter le changement dans docs/schema.sql (schéma complet de référence).
 */
export const MIGRATIONS: Migration[] = [
  { version: 1, name: 'schéma initial', sql: SCHEMA_V1 },
  { version: 2, name: 'organisation, recherche, notifications', sql: SCHEMA_V2 },
];
