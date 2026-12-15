import Database from 'better-sqlite3';

import type { DB } from '../../src/lib/db';

/** In-memory SQLite exposing the subset of the expo-sqlite async API the app uses. */
export function memoryDb(extension?: string): DB {
  const d = new Database(':memory:');
  if (extension) d.loadExtension(extension);
  d.pragma('foreign_keys = ON');
  const norm = (p: any[]) => (p.length === 1 && Array.isArray(p[0]) ? p[0] : p);
  return {
    async execAsync(sql) {
      d.exec(sql);
    },
    async runAsync(sql, ...p) {
      const r = d.prepare(sql).run(...norm(p));
      return { changes: r.changes };
    },
    async getAllAsync(sql, ...p) {
      return d.prepare(sql).all(...norm(p)) as any;
    },
    async getFirstAsync(sql, ...p) {
      return (d.prepare(sql).get(...norm(p)) ?? null) as any;
    },
  };
}
