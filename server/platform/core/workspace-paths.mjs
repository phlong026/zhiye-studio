import fs from 'node:fs';
import path from 'node:path';

// Resolve against the live store only when a pre-ID directory exists. A
// previously loaded batch may have gained another batch on its date since.
function directory(root, kind, batch, suffix, store, candidate) {
  const current = path.join(root, kind, batch.id + suffix);
  if (batch.batch_type === 'breaking' || fs.existsSync(current)) return current;
  const legacy = path.join(root, kind, batch.batch_date + suffix);
  if (!fs.existsSync(legacy)) return current;
  // Callers without a store can inspect historical locations (e.g. deletion
  // impact). Production jobs must provide a store before writing anything.
  if (store && !store.canUseLegacyDirectory(batch, legacy, candidate)) return current;
  return legacy;
}

export function batchTopicsDir(root, batch, store) {
  return directory(root, 'topics', batch, '-orchestrated', store);
}

export function batchArticlesDir(root, batch, store) {
  return directory(root, 'articles', batch, '', store);
}

export function candidateArticleDir(root, batch, candidate, store) {
  return directory(root, 'articles', batch, '-' + candidate.candidate_id.toLowerCase(), store, candidate);
}

export function candidateSocialCardDir(root, batch, candidate, store) {
  return directory(root, 'social-cards', batch, '-' + candidate.candidate_id.toLowerCase(), store, candidate);
}
