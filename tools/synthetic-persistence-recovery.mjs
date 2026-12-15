import { pathToFileURL } from 'node:url';
import { SqlitePersistenceTestAdapter } from '../tests/support/persistence/sqlite-reference-adapter.mjs';

/** Creates and verifies a fresh recovery copy without modifying the source database. */
export function createVerifiedRecoveryCopy(sourcePath, destinationPath) {
  if (!sourcePath || !destinationPath || sourcePath === destinationPath) {
    throw new TypeError('Provide distinct source and destination SQLite paths');
  }
  const source = new SqlitePersistenceTestAdapter(sourcePath);
  try {
    const backup = source.backupTo(destinationPath);
    const verification = SqlitePersistenceTestAdapter.verifyBackup(destinationPath, backup);
    if (verification.status !== 'verified') throw new Error(`recovery copy verification failed: ${verification.reason}`);
    return { sha256: backup.sha256, manifest: verification.manifest, integrity: 'ok' };
  } finally {
    source.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , source, destination, ...extra] = process.argv;
  if (!source || !destination || extra.length > 0) {
    throw new Error('Usage: node tools/synthetic-persistence-recovery.mjs <existing-synthetic-db> <new-recovery-copy>');
  }
  console.log(JSON.stringify(createVerifiedRecoveryCopy(source, destination), null, 2));
}
