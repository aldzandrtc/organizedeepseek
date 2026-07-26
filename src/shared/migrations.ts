// migrations.ts - Schema version upgrades on extension install/update

import { SCHEMA_VERSION } from './constants';
import { getSchemaVersion, setSchemaVersion } from './storage';

type Migration = () => Promise<void>;

const migrations: Record<number, Migration> = {
  // Example: version 0 → 1: initialize empty storage structure
  // 0: async () => { /* initial setup */ },
};

export async function runMigrations(): Promise<void> {
  const current = await getSchemaVersion();

  if (current >= SCHEMA_VERSION) return;

  console.log(`[DS-Org] Running migrations from v${current} to v${SCHEMA_VERSION}`);

  for (let v = current; v < SCHEMA_VERSION; v++) {
    const migration = migrations[v];
    if (migration) {
      try {
        await migration();
        console.log(`[DS-Org] Migration ${v} → ${v + 1} complete`);
      } catch (e) {
        console.error(`[DS-Org] Migration ${v} → ${v + 1} failed:`, e);
        throw e;
      }
    }
    await setSchemaVersion(v + 1);
  }
}
