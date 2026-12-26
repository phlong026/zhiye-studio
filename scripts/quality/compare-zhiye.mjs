// Usage: node scripts/quality/compare-zhiye.mjs <baseline-worktree> [isolated-job-free-snapshot]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { arch, platform, release } from 'node:os';
import { join, resolve } from 'node:path';

const script = join(import.meta.dirname, 'bench-zhiye.mjs');
const digest = file => file && createHash('sha256').update(readFileSync(file)).digest('hex');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 30000 }).trim();

function identify(cwd) {
  assert(!git(cwd, 'status', '--porcelain'), '只能比较干净的工作树');
  return { revision: git(cwd, 'rev-parse', 'HEAD'), tree: git(cwd, 'rev-parse', 'HEAD^{tree}') };
}

export function verifyRuns(a, b) {
  for (const field of ['cpu', 'node', 'sqlite']) assert.equal(a[field], b[field], field);
  for (const db of ['snapshot', 'scale']) {
    for (const key of ['items', 'drafts']) assert.equal(a[db]?.[key], b[db]?.[key], db + ':' + key);
  }
  assert.deepEqual(Object.keys(a.cases), Object.keys(b.cases));
  for (const [name, x] of Object.entries(a.cases)) {
    const y = b.cases[name];
    assert(x.hash && x.hash === y.hash, '结果改变，拒绝计算倍数 ' + name);
    for (const row of [x, y]) {
      assert.equal(row.batch, 1);
      assert.equal(row.times.length, 25);
      assert(row.times.every(t => Number.isFinite(t) && t > 0));
      const sorted = row.times.toSorted((m, n) => m - n);
      assert.equal(row.p50, sorted[12]);
      assert.equal(row.p95, sorted[23]);
    }
  }
}

if (import.meta.main) {
  const [, , baseline, database] = process.argv;
  assert(baseline, '需要填写基线工作树路径');
  const snapshot = database && resolve(database);
  const fingerprint = digest(snapshot);
  const harness = digest(script);
  const checks = [];
  function measure(cwd) {
    const source = identify(cwd);
    assert(digest(snapshot) === fingerprint && digest(script) === harness, '输入或基准脚本已更改');
    const stats = JSON.parse(execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning',
      script, ...(snapshot ? [snapshot] : [])], { cwd, timeout: 300000, encoding: 'utf8', stdio: ['ignore','pipe','inherit'] }));
    assert.equal(stats.revision, source.revision);
    assert.deepEqual(identify(cwd), source);
    assert(digest(snapshot) === fingerprint && digest(script) === harness, '输入或基准脚本已更改');
    checks.push({ ...source, clean: true });
    return stats;
  }
  const before = measure(resolve(baseline));
  const after = measure(process.cwd());
  verifyRuns(before, after);
  // Never publish the private input fingerprint or any business result digests.
  for (const stats of [before, after]) for (const row of Object.values(stats.cases)) delete row.hash;
  console.log(JSON.stringify({
    environment: { platform: platform(), release: release(), arch: arch() },
    checks, harness, identicalSnapshot: snapshot ? true : null, identicalResults: true, before, after,
  }, null, 2));
}
