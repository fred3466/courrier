/** Carnet d'adresses constitué tout seul à partir du courrier reçu et envoyé. */
import { foldText, type Address } from '@courrier/shared';
import type { AppContext } from '../context';
import { prep } from '../db/index';

interface ContactRow {
  address: string;
  name: string | null;
  count_in: number;
  count_out: number;
  last_seen_at: string | null;
}

const ROBOTS = /^(?:no-?reply|ne-?pas-?repondre|donotreply|mailer-daemon|postmaster|bounce|notifications?)\b/i;

export class ContactService {
  constructor(private readonly ctx: AppContext) {}

  /** À appeler dans la transaction d'ingestion. */
  record(addresses: Address[], direction: 'in' | 'out', at: string): void {
    const st = prep(
      this.ctx.db,
      `INSERT INTO contacts (address, name, count_in, count_out, last_seen_at) VALUES (@address, @name, @in, @out, @at)
       ON CONFLICT(address) DO UPDATE SET
         name = CASE WHEN @name IS NOT NULL AND (name IS NULL OR @at >= COALESCE(last_seen_at, '')) THEN @name ELSE name END,
         count_in = count_in + @in, count_out = count_out + @out,
         last_seen_at = MAX(COALESCE(last_seen_at, ''), @at)`,
    );
    for (const a of addresses) {
      const address = a.address.trim().toLowerCase();
      if (!address.includes('@')) continue;
      st.run({ address, name: a.name ?? null, in: direction === 'in' ? 1 : 0, out: direction === 'out' ? 1 : 0, at });
    }
  }

  /** Dix contacts au plus : ceux à qui l'on écrit d'abord, puis les plus fréquents et récents. */
  search(q: string, limit = 10): Address[] {
    const terms = foldText(q).split(' ').filter(Boolean);
    const self = this.ctx.accounts.selfAddresses();
    const rows = prep(this.ctx.db, 'SELECT * FROM contacts ORDER BY count_out DESC, count_in DESC LIMIT 20000').all() as ContactRow[];
    const now = this.ctx.now();
    const scored: Array<{ row: ContactRow; score: number }> = [];
    for (const row of rows) {
      if (self.has(row.address) || (row.count_out === 0 && ROBOTS.test(row.address))) continue;
      const words = `${foldText(row.name ?? '')} ${foldText(row.address)}`.split(' ').filter(Boolean);
      const hay = ` ${words.join(' ')}`;
      if (!terms.every((t) => hay.includes(t))) continue;
      // Un début de mot vaut mieux qu'un fragment.
      const prefix = terms.filter((t) => words.some((w) => w.startsWith(t))).length;
      const ageDays = row.last_seen_at ? Math.max(0, (now - Date.parse(row.last_seen_at)) / 86_400_000) : 365;
      scored.push({ row, score: prefix * 100 + Math.min(60, row.count_out * 6) + Math.min(20, row.count_in) + 20 * Math.pow(0.5, ageDays / 60) });
    }
    return scored
      .sort((a, b) => b.score - a.score || a.row.address.localeCompare(b.row.address))
      .slice(0, limit)
      .map(({ row }) => (row.name ? { name: row.name, address: row.address } : { address: row.address }));
  }
}
