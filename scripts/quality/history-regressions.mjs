import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { run } from 'node:test';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  run: { type: 'boolean' },
  tap: { type: 'string', multiple: true },
  zhiye: { type: 'boolean' },
  json: { type: 'boolean' },
} });
assert(!(values.run && values.tap), '--run 和 --tap 请选择其一');

const root = path.resolve(import.meta.dirname, '../..');
const baseline = '0a9b3b63c39e8fd890db0372f5133411e254b5a5';
const candidate = /\b(?:fix|fixes|fixing|hotfix)\b|bug|revert|regress|workaround|修复|修正|避免|回归|纠正|防止|修补|补救|修好/i;
const kinds = ['行为', '静态', '间接', '未确认'];

function history(...paths) {
  const output = execFileSync('git', [
    'log', '--full-history', '--no-merges', '--format=%H%x09%s', baseline, '--', ...paths,
  ], { cwd: root, encoding: 'utf8', timeout: 30_000 });
  return output.trimEnd().split('\n').map((line) => ({
    hash: line.slice(0, 8),
    title: line.slice(41),
  }));
}

// 151e09a8：本机构建还能读到被忽略的模块，干净检出时则会缺失。
const articles = 'server/features/articles';
const tracked = new Set(execFileSync('git', ['ls-files', '-z', '--', articles], {
  cwd: root, encoding: 'utf8', timeout: 30_000,
}).split('\0'));
for (const file of globSync(articles + '/**/*.mjs', { cwd: root })) {
  assert(tracked.has(file.split(path.sep).join('/')), '文章模块未被 Git 跟踪 ' + file);
}
assert(tracked.has(articles + '/application/article-pipeline.mjs'), '文章流水线未登记');

const commits = history();
const zhiye = new Set(history('creator', 'extensions').map(({ hash }) => hash));
const selected = commits.filter(({ title, hash }) => candidate.test(title) || zhiye.has(hash));
const byHash = new Map(selected.map(({ hash, title }) => [hash, title]));
assert.equal(byHash.size, selected.length, '短哈希冲突，请加长清单标识');
const declarations = new Map();
const tests = new Map();
const records = [];

function register(label) {
  const [file, name] = label.slice(1).split('` · ');
  assert(label.startsWith('`') && name && /^(?:test\/(?:e2e\/)?|(?:creator|extensions)\/tests\/)[\w.-]+\.test\.mjs$/.test(file),
    '无效的测试条目 ' + label);
  if (!declarations.has(file)) {
    const source = readFileSync(path.join(root, file), 'utf8');
    const names = Array.from(source.matchAll(/^\s*test\(\s*(['"`])(.+?)\1\s*,/gm), (m) => m[2]);
    declarations.set(file, names);
  }
  assert.equal(declarations.get(file).filter((title) => title === name).length, 1, '测试声明缺失或重名 ' + label);
  if (!tests.has(name)) tests.set(name, { file, name, status: '未运行' });
  assert.equal(tests.get(name).file, file, '跨文件同名测试无法凭 TAP 区分 ' + name);
  return tests.get(name);
}

const ledger = readFileSync(path.join(root, 'docs/history-regressions.md'), 'utf8');
for (const line of ledger.split(/\r?\n/)) {
  if (!/^\| [0-9a-f]{8} \| /.test(line)) continue;
  const [hash, title, kind, labels, note] = line.slice(2, -2).split(' | ');
  assert.equal(byHash.get(hash), title, '提交缺失、重复或标题有误 ' + hash);
  byHash.delete(hash);
  assert(kinds.includes(kind) && note, '证据层次或备注缺失 ' + hash);
  assert.equal(labels === '—', kind === '未确认', '测试与证据层次不符 ' + hash);
  if (kind === '未确认' || kind === '间接') assert.notEqual(note, '—', '缺少待验说明 ' + hash);
  if (!values.zhiye || zhiye.has(hash)) {
    const mapped = labels === '—' ? [] : labels.split('<br>').map(register);
    records.push({ hash, title, kind, tests: mapped, note });
  }
}
assert.equal(byHash.size, 0, '缺少历史候选 ' + [...byHash.keys()].join(' '));

function record(name, status) {
  const entry = tests.get(name);
  if (entry) entry.status = entry.status === '未运行' ? status : '重复';
}

if (values.tap) {
  for (const file of values.tap) {
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const result = /^(not ok|ok) \d+ - (.+?)(?: # (SKIP|TODO)\b.*)?$/i.exec(line);
      if (result) record(result[2], result[3]?.toUpperCase() || (result[1] === 'ok' ? '通过' : '失败'));
    }
  }
}

if (values.run) {
  process.chdir(root);
  const testNamePatterns = [...tests.keys()].map((name) => new RegExp('^' + RegExp.escape(name) + '$'));
  const events = run({ files: [...declarations.keys()], testNamePatterns });
  for await (const { type, data } of events) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    const failed = type === 'test:fail';
    if (failed && !data.todo) {
      console.error(data.name, data.details?.error?.message);
      process.exitCode = 1;
    }
    const entry = tests.get(data.name);
    if (entry && path.resolve(data.file) === path.join(root, entry.file)) {
      record(data.name, data.skip ? 'SKIP' : data.todo ? 'TODO' : failed ? '失败' : '通过');
    }
  }
}

const results = [...tests.values()];
const checked = values.run || values.tap;
const pending = results.filter(({ status }) => status !== '通过');
if (checked && pending.length) process.exitCode = 1;
const summary = {
  baseline,
  history: commits.length,
  candidates: records.length,
  zhiye: zhiye.size,
  evidence: Object.fromEntries(kinds.map((k) => [k, records.filter(({ kind }) => kind === k).length])),
  tests: tests.size,
  statuses: Object.fromEntries([...new Set(results.map((r) => r.status))].map((status) =>
    [status, results.filter((r) => r.status === status).length])),
};
if (values.json) {
  console.log(JSON.stringify({ summary, records }, null, 2));
} else {
  console.log(JSON.stringify(summary, null, 2));
  if (checked) for (const test of pending) console.error(test.status, test.file, test.name);
}
