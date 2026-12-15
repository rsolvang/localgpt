import * as SQLite from 'expo-sqlite';

import { type DB, migrate, recoverInterrupted } from './db';
import { enableNativeRecall } from './chatRecall';

let opened: Promise<DB> | null = null;

/**
 * Opens chat.db once per JS runtime. A second openDatabaseAsync of the same file gets the same native connection,
 * and garbage-collecting either handle closes it under the other (every query then fails with a bare
 * NullPointerException). The runtime outlives the activity, e.g. while a call keeps the process alive, so the
 * root layout can mount, and call this, again.
 */
export function openDb(): Promise<DB> {
  opened ??= (async () => {
    const d = await SQLite.openDatabaseAsync('chat.db');
    await migrate(d);
    await recoverInterrupted(d);
    // Older binaries and web builds retain the paged fallback until the extension is available.
    const extension = SQLite.bundledExtensions?.['sqlite-vec'];
    if (extension) {
      try {
        await d.loadExtensionAsync(extension.libPath, extension.entryPoint);
        await enableNativeRecall(d);
      } catch { /* Recall remains available without the native accelerator. */ }
    }
    return d;
  })().catch((e) => {
    opened = null;
    throw e;
  });
  return opened;
}
