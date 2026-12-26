import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import { normalizeCollectorResult } from '../server/platform/collectors/contracts.mjs';
import { nodeProxyEnvironment } from '../server/platform/network/node-proxy-environment.mjs';
import { assessMaterial } from '../server/features/materials/domain/material-assessment.mjs';
import { Store } from '../server/platform/core/store.mjs';
import { runDatabaseMigrations } from '../server/platform/persistence/migrations.mjs';
import { readCapabilityRoutes } from '../server/platform/tools/capability-routes.mjs';
import { handleCandidateRoutes } from '../server/platform/http/routes/candidate-routes.mjs';
import { handleBatchRoutes } from '../server/platform/http/routes/batch-routes.mjs';
import { handleTaskRoutes } from '../server/platform/http/routes/task-routes.mjs';
import { EVENT_HEAT_RANKING_VERSION } from '../server/features/research/index.mjs';
import { focusedCategories } from '../server/features/research/application/research-pipeline.mjs';
import { tagBatch } from '../server/features/research/llm/tasks.mjs';
import { executeJianziTool } from '../scripts/agent-integration/tools.mjs';
import { handleMediaRoutes } from '../server/platform/http/routes/media-routes.mjs';
import { deleteBatchPermanently } from '../server/features/batches/index.mjs';
import { indexArtifacts } from '../server/platform/artifacts/artifact-indexer.mjs';
import { candidateArticleDir, batchArticlesDir, batchTopicsDir, candidateSocialCardDir } from '../server/platform/core/workspace-paths.mjs';
import { providerOptions } from '../public/src/core/ui.js';
import { loadStageSkillControls } from '../public/src/core/skill-selection.js';
import { APP_VERSION } from '../server/platform/version.mjs';

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'history-current-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('超长采集原文只裁剪大字段，保留来源、相邻条目和边界内的原文', () => {
  const exact = { text: '甲'.repeat(100_000 - JSON.stringify({ text: '' }).length) };
  const nested = { author: '作者', posts: [{ id: 42, body: '乙'.repeat(110_000) }] };
  const { status, items } = normalizeCollectorResult({
    status: 'ok',
    items: [nested, exact, { ids: Array(55_000).fill(1) }].map((raw, i) => ({
      title: '素材 ' + i, url: 'https://example.org/' + i, raw,
    })),
  });
  assert.equal(status, 'ok');
  assert.equal(items.length, 3);
  assert.equal(items[0].url, 'https://example.org/0');
  assert.equal(items[0].raw.author, '作者');
  assert.equal(items[0].raw.posts[0].id, 42);
  assert.ok(items[0].raw.posts[0].body.endsWith('…[截断]'));
  assert.equal(JSON.stringify(items[1].raw).length, 100_000);
  assert.equal(items[2].raw.truncated, true);
  assert.ok(items.every(({ raw }) => JSON.stringify(raw).length <= 100_000));
});

test('未命中账号定位的高潜力素材仍为低适配，命中一项和两项分别升级', () => {
  const material = { title: '如何对比园艺成本', raw_text: '我在阳台记录种植计划和结果。'.repeat(12) };
  const assess = (...contentPillars) => assessMaterial(material, [], { contentPillars });
  const unrelated = assess('财经', '体育');
  assert.equal(unrelated.topic_potential.level, 'high');
  assert.equal(unrelated.account_fit.level, 'low');
  assert.notEqual(unrelated.recommendation, '写作候选');
  assert.equal(assess('园艺', '体育').account_fit.level, 'medium');
  assert.equal(assess('园艺', '种植').account_fit.level, 'high');
});

test('本地 RSSHub 在代理环境下保留既有例外并绕过 IPv4、IPv6 和 localhost', () => {
  const source = { HTTPS_PROXY: 'http://proxy.invalid:8080', NO_PROXY: 'api.invalid,LOCALHOST', no_proxy: 'internal.invalid' };
  const env = nodeProxyEnvironment(source, 'linux');
  assert.equal(env.NODE_USE_ENV_PROXY, '1');
  assert.equal(env.NO_PROXY, env.no_proxy);
  assert.deepEqual(env.no_proxy.toLowerCase().split(',').sort(),
    ['api.invalid', 'internal.invalid', 'localhost', '127.0.0.1', '::1'].sort());
  assert.equal(source.no_proxy, 'internal.invalid');
  const disabled = { ...source, NODE_USE_ENV_PROXY: '0' };
  assert.deepEqual(nodeProxyEnvironment(disabled, 'linux'), disabled);
});

test('已标记迁移完成但缺失批次序列表的库能恢复创建且不重用已有序号', (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const date = '2026-12-13';
  const original = store.createBatch({ date, title: '旧记录' });
  store.db.exec('DROP TABLE batch_daily_sequences');
  assert.throws(() => store.createBatch({ date }), /no such table: batch_daily_sequences/);
  runDatabaseMigrations(store.db);
  const created = store.createBatch({ date });
  assert.equal(created.daily_sequence, original.daily_sequence + 1);
  runDatabaseMigrations(store.db);
  assert.equal(store.createBatch({ date }).daily_sequence, created.daily_sequence + 1);
  assert.equal(store.getBatch(original.id).title, '旧记录');
});

test('能力路由 JSON 损坏时告警并保留原件，未知版本仍拒绝读取', (t) => {
  const root = workspace(t);
  mkdirSync(join(root, 'data'));
  const path = join(root, 'data', 'capability-routes.json');
  writeFileSync(path, '{"routes":');
  const warn = t.mock.method(console, 'warn', () => {});
  assert.deepEqual(readCapabilityRoutes(root), { schemaVersion: 1, routes: {} });
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(readFileSync(path, 'utf8'), '{"routes":');
  writeFileSync(path, JSON.stringify({ schemaVersion: 999, routes: {} }));
  assert.throws(() => readCapabilityRoutes(root), /配置无效/);
});

test('工作台过旧或版本接口缺失时 MCP 在业务请求前明确阻断并给出升级路径', async (t) => {
  const projectRoot = workspace(t);
  for (const code of [null, 'HTTP_404', 'HTTP_400']) {
    const calls = [];
    const client = { async get(path) {
      calls.push(path);
      if (code) throw Object.assign(new Error('old server'), { code });
      return { appVersion: '0.0.1' };
    } };
    await assert.rejects(executeJianziTool(client, 'jianzi_settings_summary', {}, { projectRoot }), (error) => {
      assert.equal(error.code, 'WORKBENCH_VERSION_MISMATCH');
      assert.equal(error.details.currentVersion, code ? null : '0.0.1');
      assert.equal(error.details.requiredVersion, APP_VERSION);
      assert.ok(error.details.action.includes('git pull'));
      return true;
    });
    assert.deepEqual(calls, ['/api/system/health?target=version']);
  }
});

test('候选相似文章与相似图文接口分别读取指定的数字候选编号', async () => {
  const store = {
    findSimilarArticles: (id) => [{ id, type: 'article' }],
    findSimilarSocialCards: (id) => [{ id, type: 'social' }],
  };
  for (const [suffix, type] of [['similar', 'article'], ['similar-social', 'social']]) {
    let response;
    const handled = await handleCandidateRoutes({
      store, request: { method: 'GET' }, pathname: '/api/candidates/42/' + suffix,
      json(_res, status, data) { response = { status, data }; },
    });
    assert.equal(handled, true);
    assert.deepEqual(response, { status: 200, data: [{ id: 42, type }] });
  }
});

test('热点总览读取编辑分类榜，不能用同一文件的内容类型榜替代', async (t) => {
  const root = workspace(t);
  mkdirSync(join(root, 'sources'));
  const item = { eventId: 'E1', title: '入榜事件', editorialCategory: '行业趋势与市场变化', rank: 1 };
  const ranking = {
    titleVersion: 2, scoringVersion: EVENT_HEAT_RANKING_VERSION, items: [item],
    rankings: { news_event: { items: [{ eventId: 'E2', title: '错误榜单' }] } },
    categoryRankings: { business: { editorialCategory: item.editorialCategory, totalEvents: 1, items: [item] } },
  };
  writeFileSync(join(root, 'sources', 'event-heat-ranking.json'), JSON.stringify(ranking));
  let response;
  const handled = await handleBatchRoutes({
    request: { method: 'GET' }, pathname: '/api/batches/B1/overview', root, batchWorkdir: () => root,
    store: { getBatch: () => ({ id: 'B1', hotspots: [] }) },
    json(_res, status, data) { response = { status, data }; },
  });
  assert.equal(handled, true);
  assert.equal(response.status, 200);
  const boards = response.data.eventHeatRankings;
  assert.deepEqual(Object.keys(boards), ['business']);
  assert.equal(boards.business.editorialCategory, item.editorialCategory);
  assert.deepEqual(boards.business.items.map((entry) => entry.eventId), ['E1']);
});

test('旧账号的支柱别名按固定默认分类映射，重复方向不重复计入', () => {
  const categories = focusedCategories({ contentPillars: ['大厂战略分析：组织', '大厂战略', '职场与成长:人事', '其他'] });
  assert.deepEqual([...categories], ['大厂与商业战略', '产品与技术动态', '职场与组织变化']);
});

test('继续打标只将指定失败热点交给模型，忽略模型附带的其他热点', async (t) => {
  const root = workspace(t);
  const hotspots = [11, 22, 33].map((id) => ({
    id, title: '热点' + id, source: 'rsshub', url: 'https://example.org/' + id, raw_json: '{}',
  }));
  const updated = [];
  const store = {
    getBatch: () => ({ id: 'B1', batch_type: 'regular', curation_mode: 'radar', hotspots }),
    listPipelineFailures: () => [],
    updateHotspotTags: (id) => updated.push(id),
  };
  let queued;
  const handled = await handleTaskRoutes({
    store, root, request: { method: 'POST' }, pathname: '/api/batches/B1/ai/tag',
    body: async () => ({ background: true, hotspotIds: [22] }),
    aiJobs: { start(options) { queued = options; return { id: 'job1' }; } },
    json(_res, status) { assert.equal(status, 202); },
  });
  assert.equal(handled, true);
  assert.deepEqual(queued.hotspotIds, [22]);
  const requested = [];
  const gateway = {
    config: { defaultProvider: 'mock', providers: { mock: { maxOutputTokens: 4096 } } },
    async complete({ messages }) {
      requested.push(...JSON.parse(messages[1].content).map(({ id }) => id));
      const items = [11, 22].map((id) => ({ id, marketScope: '国内', eventKey: '事件' + id, preScores: { conflict: 10 } }));
      return { content: JSON.stringify({ items }), context: {}, usage: {} };
    },
  };
  const result = await tagBatch({ ...queued, store, gateway, workspaceRoot: root });
  assert.deepEqual(requested, [22]);
  assert.deepEqual(updated, [22]);
  assert.deepEqual(result.updatedIds, [22]);
  assert.equal(result.skipped, 2);
});

test('模型选择器区分同名模型的供应商，保留选中项并过滤停用项', (t) => {
  const previous = globalThis.window;
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  globalThis.window = { __models: { providers: [
    { name: 'first', connectionLabel: '甲', model: '通用', configured: true },
    { name: 'second', connectionLabel: '乙', model: '通用', configured: false },
    { name: 'third', connectionLabel: '丙', model: '通用', enabled: false },
  ] } };
  const html = providerOptions('second');
  assert.ok(html.includes('甲 · 通用'));
  assert.ok(html.includes('value="second" selected>乙 · 通用（未配置）'));
  assert.ok(!html.includes('third'));
});

test('阶段技能列表保留工作区默认项和第三方项，不可用项显示原因且禁用', async (t) => {
  const slot = {
    id: 'writer', name: '写作', kind: 'stage', inputContract: 'brief', outputContract: 'article',
    items: [
      { id: 'base', name: '默认写作', available: true, isDefault: true },
      { id: 'extra', name: '扩展写作', available: true, thirdParty: true },
      { id: 'off', name: '备用写作', available: false, unavailableReason: '依赖未配置' },
    ],
  };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ slots: [slot] }));
  const container = new EventTarget();
  const busy = [];
  container.setAttribute = (name, value) => { if (name === 'aria-busy') busy.push(value); };
  await loadStageSkillControls(container, '/api/skills');
  assert.deepEqual(busy, ['true', 'false']);
  assert.ok(container.innerHTML.includes('value="base">默认写作 · 工作区默认'));
  assert.ok(container.innerHTML.includes('value="extra">扩展写作 · 已安装'));
  assert.ok(container.innerHTML.includes('value="off" disabled>备用写作 · 依赖未配置'));
});

function draftFixture(t) {
  const root = workspace(t);
  const store = new Store(':memory:');
  t.after(() => store.close());
  const batch = store.createBatch({ date: '2026-12-13', title: '历史草稿' });
  store.addHotspots(batch.id, 'manual', [{ title: '选题甲' }, { title: '选题乙' }]);
  const candidates = store.addCandidates(batch.id, store.getBatch(batch.id).hotspots.map(({ id }) => id));
  const [first, second] = candidates.sort((a, b) => a.id - b.id);
  const articleWorkdir = (record, candidate) => candidateArticleDir(root, record, candidate);
  function saveArtifact(candidate, modifiedAt, linked) {
    const dir = articleWorkdir(batch, candidate);
    mkdirSync(dir, { recursive: true });
    const name = '04-draft.md';
    const file = join(dir, name);
    const content = candidate.candidate_id + ' 初稿';
    writeFileSync(file, content);
    store.upsertArtifact({ batchId: batch.id, candidateId: linked ? candidate.id : null,
      kind: '文章初稿', name, path: file, size: Buffer.byteLength(content), modifiedAt });
  }
  const writes = [];
  async function request(batchId, candidateId, method = 'GET', kind = 'draft') {
    let result;
    await handleMediaRoutes({
      root, store, fs, path, config: { workspaceRoot: root }, articleWorkdir, batchArticlesDir, request: { method },
      pathname: '/api/batches/' + batchId + '/documents',
      searchParams: new URLSearchParams({ candidateId, kind }),
      body: async () => ({ candidateId, kind, title: '错投', content: '跨批次保存' }),
      writeUtf8(file, text) {
        writes.push(file);
        return { size: Buffer.byteLength(text), modifiedAt: new Date().toISOString() };
      },
      json(_res, status, data) { result = { status, data }; },
    });
    return result;
  }
  return { root, store, batch, first, second, saveArtifact, request, writes };
}

test('历史草稿按当前候选回退，日期中的数字与另一候选的较新产物不能串稿', async (t) => {
  const { store, batch, first, second, saveArtifact, request } = draftFixture(t);
  saveArtifact(second, '2026-12-13T12:00:00Z', true);
  assert.equal((await request(batch.id, first.id)).status, 404);
  saveArtifact(first, '2026-12-13T10:00:00Z', false);
  const restored = await request(batch.id, first.id);
  assert.equal(restored.status, 200);
  assert.equal(restored.data.content, first.candidate_id + ' 初稿');
  store.saveDocument({ batchId: batch.id, candidateId: first.id, kind: 'draft', title: '编辑稿', content: '已编辑内容' });
  assert.equal((await request(batch.id, first.id)).data.content, '已编辑内容');
});

test('旧版本留下的跨批次草稿关联不能被读取为当前候选正文', async (t) => {
  const { store, first, request } = draftFixture(t);
  const other = store.createBatch({ date: '2026-12-13', title: '同日另一批次' });
  store.saveDocument({ batchId: other.id, candidateId: first.id, kind: 'draft', title: '曾经错投', content: '错误关联' });
  const response = await request(other.id, first.id);
  assert.equal(response.status, 404);
  assert.equal(response.data.content, undefined);
});

test('同日其他批次的候选不能写入当前批次的草稿', async (t) => {
  const { store, first, request, writes } = draftFixture(t);
  const other = store.createBatch({ date: '2026-12-13', title: '另一批次' });
  assert.equal((await request(other.id, first.id)).status, 404);
  const saved = await request(other.id, first.id, 'PUT');
  assert.ok([400, 404].includes(saved.status), '应拒绝跨批次保存，实际状态 ' + saved.status);
  assert.deepEqual(writes, []);
  assert.equal(store.getDocument(other.id, first.id, 'draft'), null);
});

test('正确归属下确无文稿与候选不符可区分，普通保存登记候选编号', async t => {
  const { request, batch, first, store } = draftFixture(t);
  const missing = await request(batch.id, first.id);
  assert.equal(missing.status, 404);
  assert.equal(missing.data.code, 'DOCUMENT_NOT_FOUND');
  const saved = await request(batch.id, first.id, 'PUT');
  assert.equal(saved.status, 200);
  assert.equal(store.getArtifactByPath(saved.data.file_path).candidate_row_id, first.id);
});

test('正确路径已登记给另一候选时，不回退读取也不覆盖冲突的初稿', async t => {
  const { request, batch, first, second, store, saveArtifact, writes } = draftFixture(t);
  saveArtifact(first, '2026-12-13T10:00:00Z', true);
  const [file] = store.listArtifacts({ batchId: batch.id });
  store.upsertArtifact({ batchId: batch.id, candidateId: second.id, kind: file.kind,
    path: file.file_path, name: file.name, size: file.size, modifiedAt: file.modified_at });
  const read = await request(batch.id, first.id);
  assert.equal(read.status, 409);
  assert.equal(read.data.content, undefined);
  assert.equal((await request(batch.id, first.id, 'PUT')).status, 409);
  assert.deepEqual(writes, []);
});

test('普通稿禁止无候选保存，早报与普通稿不能互换身份', async t => {
  const { store, batch, first, request, writes } = draftFixture(t);
  for (const kind of ['draft', 'final']) {
    for (const id of [undefined, null, 0, false, '']) {
      assert.equal((await request(batch.id, id, 'PUT', kind)).status, 400);
    }
    assert.equal((await request(batch.id, 'daily', 'GET', kind)).status, 400);
    assert.equal((await request(batch.id, first.id, 'GET', 'daily-' + kind)).status, 400);
    assert.equal((await request(batch.id, first.id, 'PUT', 'daily-' + kind)).status, 400);
    assert.equal((await request(batch.id, 0, 'PUT', 'daily-' + kind)).status, 400);
  }
  assert.deepEqual(writes, []);
  assert.deepEqual(store.listDocuments(batch.id), []);
});

test('早报保存和读取均绑定批次，无普通候选', async t => {
  const { batch, request, writes } = draftFixture(t);
  for (const kind of ['daily-draft', 'daily-final']) {
    const saved = await request(batch.id, null, 'PUT', kind);
    assert.equal(saved.status, 200);
    assert.equal(saved.data.candidate_row_id, null);
    assert.equal(saved.data.kind, kind);
    const read = await request(batch.id, 'daily', 'GET', kind);
    assert.equal(read.status, 200);
    assert.equal(read.data.id, saved.data.id);
    assert.equal(path.basename(path.dirname(writes.at(-1))), 'daily');
  }
});

test('同日两批次候选号相同，未登记的日期目录旧稿不能被打开为空稿或被覆盖', async t => {
  const { root, store, batch, first, request, writes } = draftFixture(t);
  const other = store.createBatch({ date: batch.batch_date, title: '第二批' });
  store.addHotspots(other.id, 'manual', [{ title: '另一选题' }]);
  const [next] = store.addCandidates(other.id, store.getBatch(other.id).hotspots.map(h => h.id));
  assert.equal(first.candidate_id, next.candidate_id);
  const dir = join(root, 'articles', batch.batch_date + '-' + first.candidate_id.toLowerCase());
  mkdirSync(dir, { recursive: true });
  assert.equal(candidateArticleDir(root, other, next), dir);
  const file = join(dir, '04-draft.md');
  writeFileSync(file, '第一批未登记正文');
  assert.equal((await request(other.id, next.id, 'PUT')).status, 409);
  assert.equal((await request(other.id, next.id)).status, 409);
  assert.equal(readFileSync(file, 'utf8'), '第一批未登记正文');
  assert.equal(store.getDocument(other.id, next.id, 'draft'), null);
  assert.deepEqual(writes, []);
  store.saveDocument({ batchId: batch.id, candidateId: first.id, kind: 'draft', title: '原稿', content: '第一批未登记正文', filePath: file });
  assert.equal((await request(batch.id, first.id, 'PUT')).status, 200);
  assert.deepEqual(writes, [file]);
  assert.equal((await request(other.id, next.id, 'PUT')).status, 409);
});

test('早报和文章终稿在旧日期目录里均须核对已存在文件的归属', async t => {
  const { root, batch, first, request, writes } = draftFixture(t);
  const dir = join(root, 'articles', batch.batch_date);
  const article = dir + '-' + first.candidate_id.toLowerCase();
  mkdirSync(join(dir, 'daily'), { recursive: true });
  mkdirSync(article, { recursive: true });
  writeFileSync(join(dir, 'daily', '03-FINAL.md'), '未登记早报');
  writeFileSync(join(article, '09-FINAL.md'), '未登记终稿');
  assert.equal((await request(batch.id, null, 'PUT', 'daily-final')).status, 409);
  assert.equal((await request(batch.id, first.id, 'PUT', 'final')).status, 409);
  assert.deepEqual(writes, []);
});

test('重新扫描不能用同日日期猜测产物归属或重写已登记的候选', async t => {
  const { root, store, batch, first, request, writes } = draftFixture(t);
  const other = store.createBatch({ date: batch.batch_date, title: '同日另一批' });
  store.addHotspots(other.id, 'manual', [{ title: '同号候选' }]);
  const [next] = store.addCandidates(other.id, store.getBatch(other.id).hotspots.map(h => h.id));
  const dir = join(root, 'articles', batch.batch_date + '-' + first.candidate_id.toLowerCase());
  mkdirSync(dir, { recursive: true });
  const file = join(dir, '04-draft.md');
  writeFileSync(file, '旧稿');
  indexArtifacts(store, [root]);
  assert.equal(store.getArtifactByPath(file).batch_id, null);
  for (const [b, c] of [[batch, first], [other, next]]) {
    assert.equal((await request(b.id, c.id)).status, 409);
    assert.equal((await request(b.id, c.id, 'PUT')).status, 409);
  }
  const known = { batchId: batch.id, kind: '文章初稿', name: '04-draft.md', path: file, size: 6, modifiedAt: new Date().toISOString() };
  store.upsertArtifact(known);
  assert.equal((await request(batch.id, first.id, 'PUT')).status, 409, '旧扫描仅有批次，没有候选');
  store.upsertArtifact({ ...known, candidateId: first.id });
  indexArtifacts(store, [root]);
  const row = store.getArtifactByPath(file);
  assert.equal(row.batch_id, batch.id);
  assert.equal(row.candidate_row_id, first.id);
  assert.equal((await request(batch.id, first.id)).data.content, '旧稿');
  assert.equal((await request(other.id, next.id, 'PUT')).status, 409);
  assert.deepEqual(writes, []);
});

test('同日旧目录的生成入口隔离文章、早报、图文和研判，并兼容单批次', t => {
  const { root, store, batch, first } = draftFixture(t);
  const suffix = '-' + first.candidate_id.toLowerCase();
  const choices = [
    ['articles', suffix, b => candidateArticleDir(root, b, first, store)],
    ['articles', '', b => batchArticlesDir(root, b, store)],
    ['topics', '-orchestrated', b => batchTopicsDir(root, b, store)],
    ['social-cards', suffix, b => candidateSocialCardDir(root, b, first, store)],
  ];
  for (const [type, end, resolve] of choices) {
    const old = join(root, type, batch.batch_date + end);
    mkdirSync(old, { recursive: true });
    assert.equal(resolve(batch), old);
  }
  store.createBatch({ date: batch.batch_date, title: '同日另一批', batchType: 'daily' });
  for (const [type, end, resolve] of choices) assert.equal(resolve(batch), join(root, type, batch.id + end));
});

test('单一日期只在明确的旧目录下推断，不能收编不存在的其他批次或嵌套路径', t => {
  const { root, store, batch, first } = draftFixture(t);
  const suffix = '-' + first.candidate_id.toLowerCase();
  const files = [batch.batch_date + suffix, batch.batch_date + '-0000000000' + suffix, 'other-' + batch.batch_date];
  for (const name of files) {
    const dir = join(root, 'articles', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '04-draft.md'), name);
  }
  indexArtifacts(store, [root]);
  assert.deepEqual(files.map(n => store.getArtifactByPath(join(root, 'articles', n, '04-draft.md')).batch_id), [batch.id, null, null]);
});

test('同日突发批次始终使用 ID，不抢占或隔离唯一常规批次的旧目录', t => {
  const { root, store, batch, first } = draftFixture(t);
  const dir = join(root, 'articles', batch.batch_date + '-' + first.candidate_id.toLowerCase());
  mkdirSync(dir, { recursive: true });
  const file = join(dir, '04-draft.md');
  writeFileSync(file, '常规旧稿');
  const breaking = store.createBatch({ date: batch.batch_date, title: '突发', batchType: 'breaking' });
  assert.equal(candidateArticleDir(root, batch, first, store), dir);
  assert.notEqual(candidateArticleDir(root, breaking, first, store), dir);
  indexArtifacts(store, [root]);
  assert.equal(store.getArtifactByPath(file).batch_id, batch.id);
});

test('同日第二批不会切断第一批已登记的研判事件卡，扫描到的日期榜单不能授权', t => {
  const { root, store, batch } = draftFixture(t);
  const dir = join(root, 'topics', batch.batch_date + '-orchestrated');
  mkdirSync(join(dir, 'sources'), { recursive: true });
  writeFileSync(join(dir, 'topics-ranked.md'), '# 旧榜单');
  indexArtifacts(store, [root]);
  const other = store.createBatch({ date: batch.batch_date, title: '另一批' });
  assert.notEqual(batchTopicsDir(root, batch, store), dir);
  const file = join(dir, 'sources', 'event-cards.json');
  writeFileSync(file, '{}');
  store.upsertArtifact({ batchId: batch.id, kind: '事件事实卡', name: 'event-cards.json', path: file, size: 2, modifiedAt: new Date().toISOString() });
  assert.equal(batchTopicsDir(root, batch, store), dir);
  assert.equal(batchTopicsDir(root, other, store), join(root, 'topics', other.id + '-orchestrated'));
});

test('删除同日旧稿的原批次再重扫，不给剩下的批次继承、覆盖或清理旧稿', async t => {
  const { root, store, batch, first, request, writes } = draftFixture(t);
  const other = store.createBatch({ date: batch.batch_date, title: '同日另一批' });
  store.addHotspots(other.id, 'manual', [{ title: '同号候选' }]);
  const [next] = store.addCandidates(other.id, store.getBatch(other.id).hotspots.map(h => h.id));
  const dir = join(root, 'articles', batch.batch_date + '-' + first.candidate_id.toLowerCase());
  mkdirSync(dir, { recursive: true });
  const file = join(dir, '04-draft.md');
  writeFileSync(file, '第一批原稿');
  store.upsertArtifact({ batchId: batch.id, candidateId: first.id, kind: '文章初稿', name: '04-draft.md',
    path: file, size: 15, modifiedAt: new Date().toISOString() });
  store.updateBatch(batch.id, { lifecycle_status: 'archived' });
  deleteBatchPermanently(root, store, batch.id);
  assert.equal(store.getArtifactByPath(file).batch_id, null);
  indexArtifacts(store, [root]);
  assert.equal(store.getArtifactByPath(file).batch_id, null);
  assert.notEqual(candidateArticleDir(root, other, next, store), dir);
  assert.equal((await request(other.id, next.id)).status, 409);
  assert.equal((await request(other.id, next.id, 'PUT')).status, 409);
  assert.deepEqual(writes, []);
  store.updateBatch(other.id, { lifecycle_status: 'archived' });
  deleteBatchPermanently(root, store, other.id);
  assert.equal(readFileSync(file, 'utf8'), '第一批原稿');
});

for (const tracked of [false, true]) for (const parallelDir of [false, true])
test('删除后重扫不能收编旧稿，文稿登记=' + tracked + '，已有 ID 目录=' + parallelDir, async t => {
  const { root, store, batch, first, request } = draftFixture(t);
  const other = store.createBatch({ date: batch.batch_date, title: '同日另一批' });
  store.addHotspots(other.id, 'manual', [{ title: '同号候选' }]);
  const [next] = store.addCandidates(other.id, store.getBatch(other.id).hotspots.map(h => h.id));
  const dir = join(root, 'articles', batch.batch_date + '-' + first.candidate_id.toLowerCase());
  mkdirSync(dir, { recursive: true });
  const file = join(dir, '04-draft.md');
  writeFileSync(file, '未登记的原稿');
  if (tracked) store.saveDocument({ batchId: batch.id, candidateId: first.id, kind: 'draft', content: '未登记的原稿', filePath: file });
  assert.equal(store.getArtifactByPath(file), null);
  if (parallelDir) {
    const current = join(root, 'articles', batch.id + '-' + first.candidate_id.toLowerCase());
    mkdirSync(current, { recursive: true });
    writeFileSync(join(current, '00-stage-executions.json'), '{}');
  }
  store.updateBatch(batch.id, { lifecycle_status: 'archived' });
  deleteBatchPermanently(root, store, batch.id);
  indexArtifacts(store, [root]);
  assert.equal(store.getArtifactByPath(file).batch_id, null);
  assert.notEqual(candidateArticleDir(root, other, next, store), dir);
  assert.equal((await request(other.id, next.id)).status, 409);
  assert.equal((await request(other.id, next.id, 'PUT')).status, 409);
  assert.equal(readFileSync(file, 'utf8'), '未登记的原稿');
});

for (const withBreaking of [true, false])
test('删除保留的未登记旧稿不转给后来创建的同日批次，存在突发批次=' + withBreaking, t => {
  const { root, store, batch, first } = draftFixture(t);
  if (withBreaking) store.createBatch({ date: batch.batch_date, batchType: 'breaking', title: '同日突发' });
  const suffix = '-' + first.candidate_id.toLowerCase();
  const dir = join(root, 'articles', batch.batch_date + suffix);
  mkdirSync(dir, { recursive: true });
  if (!withBreaking) mkdirSync(join(root, 'articles', batch.id + suffix), { recursive: true });
  const file = join(dir, '04-draft.md');
  writeFileSync(file, '保留旧稿');
  store.updateBatch(batch.id, { lifecycle_status: 'archived' });
  deleteBatchPermanently(root, store, batch.id);
  const next = store.createBatch({ date: batch.batch_date, title: '后来新批次' });
  indexArtifacts(store, [root]);
  assert.equal(store.getArtifactByPath(file).batch_id, null);
  assert.notEqual(candidateArticleDir(root, next, first, store), dir);
  assert.equal(readFileSync(file, 'utf8'), '保留旧稿');
});
