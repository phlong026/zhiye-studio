import fs from 'node:fs';
import path from 'node:path';

const known = new Map([
  ['trends-raw.md', '热点原始数据'],
  ['topics-ranked.md', '选题榜单'],
  ['topics-selected.md', '选题决策'],
  ['editorial-agenda.md', '编辑议题'],
  ['editorial-decisions.md', '编辑决策'],
  ['article-brief.md', '锁定简报'],
  ['09-FINAL.md', '文章终稿'],
  ['04-draft.md', '文章初稿'],
  ['article-design.json', '文章视觉设计方案'],
  ['magazine-design-tokens.json', '杂志设计令牌'],
  ['article.ai.draft.html', '排版 HTML 初稿'],
  ['article.ai.html', '排版 HTML'],
  ['image-assets.json', '配图资产清单'],
  ['hotspot-overview.html', '热点全景'],
]);

function walk(root, maxDepth = 5, depth = 0, names = known) {
  if (depth > maxDepth || !fs.existsSync(root)) return [];
  const files = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'data') continue;
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...walk(fullPath, maxDepth, depth + 1, names));
    else if (entry.isFile() && names.has(entry.name)) files.push(fullPath);
  }
  return files;
}

// Before removing an owner, record still-ambiguous historical files while
// all batches and documents are available. Only visit this date's legacy
// subdirectories, even if an ID directory or a different track now exists.
export function retainLegacyArtifacts(store, workspaceRoot, date, removed) {
  const names = new Map([...known, ['02-draft.md', '早报初稿'], ['03-FINAL.md', '早报终稿']]);
  for (const group of ['articles', 'topics', 'social-cards']) {
    const root = path.resolve(workspaceRoot, group);
    if (!fs.existsSync(root) || !fs.lstatSync(root).isDirectory()) continue;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.replace(/-(?:orchestrated|[cs][0-9]+)$/i, '') !== date) continue;
      const dir = path.join(root, entry.name);
      if (removed.has(dir)) continue;
      for (const file of walk(dir, 5, 0, names)) {
        if (store.getArtifactByPath(file)) continue;
        const docs = store.documentOwners(file);
        const owner = docs.length === 1 ? docs[0] : null;
        const stat = fs.statSync(file);
        const name = path.basename(file);
        store.upsertArtifact({ batchId: owner?.batch_id, candidateId: owner?.candidate_row_id,
          kind: names.get(name), name, path: file, size: stat.size, modifiedAt: stat.mtime.toISOString() });
      }
    }
  }
}

function batchLookup(batches) {
  const ids = new Map();
  const dates = new Map();
  for (const batch of batches) {
    ids.set(batch.id.toLowerCase(), batch.id);
    if (batch.batch_type === 'breaking') continue;
    const date = batch.batch_date;
    dates.set(date, dates.has(date) ? null : batch.id);
  }
  return file => {
    const segments = path.dirname(file).split(path.sep).reverse();
    for (const segment of segments) {
      const name = segment.toLowerCase();
      if (ids.has(name)) return ids.get(name);
      const key = name.replace(/-(?:orchestrated|[cs][0-9]+)$/, '');
      if (ids.has(key)) return ids.get(key);
      if (dates.has(key)) return dates.get(key);
    }
    return null;
  };
}

export function indexArtifacts(store, roots) {
  const inferBatchId = batchLookup(store.workspaceBatches());
  let indexed = 0;
  for (const root of [...new Set(roots.map((item) => path.resolve(item)))]) {
    for (const filePath of walk(root)) {
      const stat = fs.statSync(filePath);
      const registered = store.getArtifactByPath(filePath);
      store.upsertArtifact({
        // A NULL owner can be the retained evidence of a deleted batch.
        batchId: registered ? registered.batch_id : inferBatchId(filePath),
        kind: known.get(path.basename(filePath)) ?? '其它',
        name: path.basename(filePath),
        path: filePath,
        size: stat.size,
        modifiedAt: stat.mtime.toISOString(),
      });
      indexed += 1;
    }
  }
  return indexed;
}

export function isInsideRoots(filePath, roots) {
  const resolved = path.resolve(filePath).toLowerCase();
  return roots.some((root) => {
    const base = path.resolve(root).toLowerCase();
    return resolved === base || resolved.startsWith(`${base}${path.sep}`);
  });
}

export function resolveArtifactRelativeAsset(artifactFile, relativePath, roots) {
  const artifactPath = path.resolve(artifactFile);
  const artifactDir = path.dirname(artifactPath);
  const resolved = path.resolve(artifactDir, String(relativePath || ''));
  const insideArtifactDir = resolved.startsWith(`${artifactDir}${path.sep}`);
  if (!insideArtifactDir || !isInsideRoots(resolved, roots)) return null;
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return null;
  return resolved;
}
