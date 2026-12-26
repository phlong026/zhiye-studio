import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/platform/core/store.mjs';
import { Radar } from '../server/features/collection/application/radar.mjs';
import { buildDiscussionResearch } from '../server/features/research/domain/discussion-research.mjs';
import { isFreshForBatch } from '../server/features/research/domain/hotspot-clustering.mjs';
import { handleBatchRoutes } from '../server/platform/http/routes/batch-routes.mjs';
import { WORKBENCH_SCHEMA_VERSION } from '../server/platform/persistence/migrations.mjs';

function setup(t, options) {
  const store = new Store(':memory:');
  const radar = new Radar(store, async () => [], undefined, options);
  t.after(() => store.close());
  return { store, radar };
}

function saveRadarItem(radar, index) {
  radar.save('x', 'X', [{
    title: `某公司发布桌面助手 ${index}`,
    url: `https://example.org/radar-${index}`,
    summary: `第 ${index} 条雷达摘要`,
    publishedAt: '2026-12-19T12:00:00.000Z',
  }]);
}

const duringImport = { clock: () => Date.parse('2026-12-21T12:00:00Z') };
function setupAppend(t) {
  const { store, radar } = setup(t, duringImport);
  saveRadarItem(radar, 1);
  const batch = store.createBatch({ date: '2026-12-21', curationMode: 'radar', note: '原思路', userCreativeIntent: '原思路' });
  return { store, radar, batch };
}

async function postSelection({ store, radar, batch }, note = '补充思路', itemIds = [1]) {
  const events = radar.list('events').items;
  const eventIds = events.filter(event => event.items.some(item => itemIds.includes(item.id))).map(event => event.id);
  let result;
  await handleBatchRoutes({
    request: { method: 'POST' }, store, radar,
    pathname: batch ? `/api/batches/${batch.id}/radar-selection` : '/api/batches/curated',
    body: async () => ({ date: '2026-12-21', note, radarLink: { eventIds } }),
    json: (_, status, data) => { result = { status, data }; },
  });
  return result;
}

test('数据库支持创作批次模式且不改变普通批次默认值', (t) => {
  const { store } = setup(t);
  assert.equal(WORKBENCH_SCHEMA_VERSION, 62);
  assert.equal(store.db.prepare('SELECT MAX(version) version FROM schema_migrations').get().version, 62);
  const columns = new Set(store.db.prepare('PRAGMA table_info(batches)').all().map((column) => column.name));
  assert.equal(columns.has('user_creative_intent'), true);
  assert.equal(columns.has('selection_context'), true);
  const regular = store.createBatch({ date: '2026-12-21', title: '普通批次' });
  assert.equal(regular.curation_mode, '');
  assert.equal(regular.stage, 'collect');
  const curated = store.createBatch({ date: '2026-12-21', title: '创作批次｜测试', curationMode: 'radar' });
  assert.equal(curated.curation_mode, 'radar');
  assert.equal(curated.stage, 'synthesis');
});

test('雷达选题选择保留命题与来源，只导入指定素材并绕过旧闻窗口', (t) => {
  const { store, radar } = setup(t);
  saveRadarItem(radar, 1);
  saveRadarItem(radar, 2);
  const events = radar.list('events').items;
  assert.equal(events.length, 2);
  const target = events.find((event) => event.title.includes(' 1')) || events[0];
  const eventId = String(target.id);
  const targetItem = target.items[0];
  const result = store.db.prepare(`INSERT INTO radar_topics(event_id,title,thesis,angle,reader_benefit,format,score,reason,item_ids_json,selected,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(eventId, '桌面助手的真实进展', '需要看实际可用性', '从发布到开放下载', '读者了解可用范围', '文章或图文', 80, '测试', JSON.stringify([targetItem.id]), 1, Date.now(), Date.now());
  const selection = radar.curatedSelection({ topicIds: [Number(result.lastInsertRowid)] });
  assert.equal(selection.items.length, 1);
  assert.equal(selection.items[0].id, targetItem.id);
  assert.equal(selection.items[0].title, targetItem.title);
  assert.equal(selection.items[0].summary, '第 1 条雷达摘要');
  assert.equal(selection.items[0].sourceKey, `radar:${targetItem.id}`);
  assert.equal(selection.items[0].curatedSelection, true);
  assert.equal(selection.items[0].radarEventDisplayTitle, target.eventCard?.conclusion || target.title);
  assert.equal(selection.items[0].radarTopic.title, '桌面助手的真实进展');
  assert.match(selection.note, /选题：桌面助手的真实进展/);
  assert.match(selection.note, /命题：需要看实际可用性/);
  assert.match(selection.note, /雷达事件：/);
  assert.deepEqual(selection.link.eventIds, [eventId]);
  assert.deepEqual(selection.link.itemIds, [targetItem.id]);

  const batch = store.createBatch({ date: '2026-12-21', title: '创作批次｜测试', selectionContext: selection.noteBlocks.join('\n'), curationMode: 'radar' });
  store.addHotspots(batch.id, 'radar-curated', selection.items);
  const imported = store.getBatch(batch.id).hotspots[0];
  assert.equal(imported.source, `radar:${targetItem.id}`);
  assert.equal(imported.source_group, 'radar-curated');
  assert.equal(imported.published_at, selection.items[0].publishedAt);
  assert.equal(isFreshForBatch(imported, '2026-12-21', 24), true, '用户显式选入的旧闻不得被时效窗口静默排除');
  assert.equal(isFreshForBatch({ published_at: imported.published_at, raw_json: '{}' }, '2026-12-21', 24), false, '普通素材仍按原时效窗口判断');
});

test('创作批次模式下指定事件全部进入深研，不受热度、分类与 Top-K 名额限制', () => {
  const events = Array.from({ length: 4 }, (_, index) => ({
    event_id: `curated-${index + 1}`,
    representative_title: `指定选题 ${index + 1}`,
    latest_time: '2026-12-21T10:00:00.000Z',
    market_scope: '国外',
    china_relevance_score: 0,
    preScores: { audience: 0 },
    articles: [{ hotspot_id: index + 1, title: `素材 ${index + 1}`, source: '热点雷达', url: `https://example.org/${index + 1}` }],
  }));
  const scope = buildDiscussionResearch({ events, eventHeatRanking: { items: [] }, topK: 1, selectionMode: 'curated', readerScreeningStatus: 'skipped_curated', batchId: 'curated-batch' });
  assert.equal(scope.policy.selection_policy, 'curated_radar_selection_all_events');
  assert.equal(scope.policy.top_k, 4);
  assert.equal(scope.policy.deep_research_limit, 4);
  assert.equal(scope.scope.selected_count, 4);
  assert.equal(scope.scope.curated_selected_count, 4);
  assert.deepEqual(scope.scope.items.map((item) => item.event_id), events.map((event) => event.event_id));
  assert.ok(scope.scope.items.every((item) => item.selection_type === 'curated_selection'));
  assert.match(scope.scope.items[0].included_reason, /用户从热点雷达加入创作批次/);
  const regularScope = buildDiscussionResearch({ events, eventHeatRanking: { items: [] }, topK: 1, selectionMode: 'opportunity' });
  assert.ok(regularScope.scope.selected_count <= 1, '常规批次仍受 Top-K/机会筛选约束');
});

test('创作批次接口分存用户创作思路与导入说明，重复导入幂等并保留雷达关联', async (t) => {
  const { store, radar } = setup(t);
  saveRadarItem(radar, 1);
  const event = radar.list('events').items[0];
  const eventId = String(event.id);
  store.db.prepare(`INSERT INTO radar_topics(event_id,title,thesis,angle,reader_benefit,format,score,reason,item_ids_json,selected,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(eventId, '测试选题', '测试命题', '测试角度', '', '文章或图文', 90, '', JSON.stringify(event.items.map((item) => item.id)), 1, Date.now(), Date.now());
  const call = async (method, pathname, payload) => {
    let status = 0;
    let data = null;
    await handleBatchRoutes({
      request: { method }, pathname, store, radar,
      body: async () => payload,
      json: (_response, code, body) => { status = code; data = body; },
    });
    return { status, data };
  };
  const created = await call('POST', '/api/batches/curated', { title: '我的深度创作批次', date: '2026-12-21',
    note: '重点比较使用成本', radarLink: { eventIds: [eventId] } });
  assert.equal(created.status, 201);
  assert.equal(created.data.curation_mode, 'radar');
  assert.equal(created.data.title, '我的深度创作批次');
  assert.equal(created.data.hotspots.length, 1);
  assert.equal(created.data.radar_selection.added, 1);
  assert.equal(created.data.note, '重点比较使用成本');
  assert.equal(created.data.user_creative_intent, '重点比较使用成本');
  assert.match(created.data.selection_context, /选题：测试选题/);
  assert.match(created.data.selection_context, /命题：测试命题/);
  assert.doesNotMatch(created.data.selection_context, /重点比较使用成本/);
  assert.deepEqual(store.db.prepare('SELECT event_id FROM radar_event_links WHERE batch_id=?').all(created.data.id).map((row) => row.event_id), [eventId]);

  const again = await call('POST', `/api/batches/${encodeURIComponent(created.data.id)}/radar-selection`, {
    radarLink: { eventIds: [eventId] }, note: '重点比较使用成本\n再核对权限边界' });
  assert.equal(again.status, 200);
  assert.equal(again.data.hotspots.length, 1);
  assert.equal(again.data.radar_selection.added, 0);
  assert.equal(again.data.radar_selection.skipped, 1);
  assert.equal(again.data.user_creative_intent, '重点比较使用成本\n再核对权限边界');
  assert.equal(again.data.note, again.data.user_creative_intent);
  assert.equal((again.data.selection_context.match(/选题：测试选题/g) || []).length, 1, '重复导入不重复追加导入说明');
  assert.equal(again.data.selection_context.includes('再核对权限边界'), false, '导入说明不混入用户思路');

  const repeated = await call('POST', `/api/batches/${encodeURIComponent(created.data.id)}/radar-selection`, {
    radarLink: { eventIds: [eventId] }, note: '重点比较使用成本\n再核对权限边界' });
  assert.equal(repeated.data.user_creative_intent, '重点比较使用成本\n再核对权限边界');
  assert.equal(repeated.data.selection_context, again.data.selection_context);

  const breaking = store.createBreakingBatch({ date: '2026-12-21', title: '突发快评', urls: ['https://example.org/breaking'] });
  const rejected = await call('POST', `/api/batches/${encodeURIComponent(breaking.id)}/radar-selection`, { radarLink: { eventIds: [eventId] } });
  assert.equal(rejected.status, 400);
  assert.match(rejected.data.error, /只能把雷达选题加入创作记录/);
});

test('常规研判管线只在创作批次模式旁路初筛和 Top-K', async () => {
  const fs = await import('node:fs');
  const pipeline = fs.readFileSync(new URL('../server/features/research/application/research-pipeline.mjs', import.meta.url), 'utf8');
  assert.match(pipeline, /const curatedResearch = batch\.curation_mode === 'radar'/);
  assert.match(pipeline, /!readerScreening && batch\.batch_type !== "breaking" && !curatedResearch/);
  assert.match(pipeline, /selectionMode: curatedResearch \? 'curated'/);
  assert.match(pipeline, /curatedResearch \? clusters\.length : discussionResearchTopK/);
  assert.match(pipeline, /status: batch\.batch_type === "breaking" \? "skipped_breaking" : curatedResearch \? "skipped_curated"/);
});

test('升级前雷达记录追加选题时先按导入标记拆分，再独立合并用户思路与导入说明', async (t) => {
  const { store } = setup(t);
  const batch = store.createBatch({ date: '2026-12-21', title: '旧雷达记录', note: '旧用户思路\n选题：旧选题\n雷达事件：旧事件', curationMode: 'radar' });
  store.db.prepare("UPDATE batches SET user_creative_intent='', selection_context='' WHERE id=?").run(batch.id);
  let status, result;
  const radar = { curatedSelection: () => ({
    items: [{ id: 1, sourceKey: 'radar:1', sourceGroup: 'radar-curated', sourceType: 'radar',
      title: '新素材', url: 'https://example.org/new', publishedAt: new Date().toISOString() }],
    events: [{ eventId: 'e2', eventTitle: '新事件', itemIds: [1] }],
    noteBlocks: ['选题：新选题\n雷达事件：新事件'], link: {},
  }) };
  await handleBatchRoutes({ request: { method: 'POST' }, pathname: `/api/batches/${encodeURIComponent(batch.id)}/radar-selection`,
    store, radar, body: async () => ({ radarLink: { eventIds: ['e2'] }, note: '新的整体要求' }),
    json: (_, code, data) => { status = code; result = data; } });
  assert.equal(status, 200, JSON.stringify(result));
  assert.equal(result.user_creative_intent, '旧用户思路\n新的整体要求');
  assert.doesNotMatch(result.user_creative_intent, /选题：/);
  assert.match(result.selection_context, /选题：旧选题/);
  assert.match(result.selection_context, /雷达事件：旧事件/);
  assert.match(result.selection_context, /选题：新选题/);
  assert.doesNotMatch(result.selection_context, /旧用户思路/);
  assert.equal(result.note, '旧用户思路\n新的整体要求');
});

test('仓库素材创建记录后等待研判，不提前固定路线', async (t) => {
  const { store } = setup(t);
  const radar = { curatedSelection: () => ({
    items: [{ id: 1, sourceKey: 'radar:1', sourceGroup: 'radar-curated', sourceType: 'radar',
      title: '工具仓库', url: 'https://github.com/acme/tool', publishedAt: new Date().toISOString() }],
    events: [{ eventId: 'e1', eventTitle: '工具仓库', itemIds: [1] }], noteBlocks: [], link: {},
  }) };
  let status, result;
  await handleBatchRoutes({ request: { method: 'POST' }, pathname: '/api/batches/curated', store, radar,
    body: async () => ({ radarLink: { eventIds: ['e1'] } }),
    json: (_, code, data) => { status = code; result = data; } });
  assert.equal(status, 201, JSON.stringify(result));
  assert.deepEqual(result.requested_tracks_list, ['article', 'social_cards']);
  const candidates = store.listCandidates(result.id, 'social_cards');
  assert.equal(candidates.length, 0);
  assert.equal(store.listCandidates(result.id, 'article').length, 0);
});

test('雷达创作拒绝已移除的手动分流参数', async (t) => {
  const { store } = setup(t);
  let status;
  await handleBatchRoutes({ request: { method: 'POST' }, pathname: '/api/batches/curated', store,
    radar: { curatedSelection: () => ({ items: [{ url: 'https://example.org/news' }] }) },
    body: async () => ({ outputKind: 'tool_cards', radarLink: { eventIds: ['e1'] } }),
    json: (_, code) => { status = code; } });
  assert.equal(status, 400);
  assert.equal(store.listBatches().length, 0);
});

for (const fields of [{ lifecycle_status: 'archived' }, { lifecycle_status: 'completed' }, { status: 'completed' }]) {
  test(`已关闭的创作记录在准备选题前拒绝追加 ${JSON.stringify(fields)}`, async (t) => {
    const context = setupAppend(t);
    context.store.updateBatch(context.batch.id, fields);
    const prepare = t.mock.method(context.radar, 'prepareCuratedTopics');
    assert.equal((await postSelection(context)).status, 409);
    assert.equal(prepare.mock.callCount(), 0);
    assert.equal(context.store.getBatch(context.batch.id).hotspots.length, 0);
  });
}

for (const track of ['article', 'social_cards', 'micro_post']) {
  test(`选题准备期间新锁定的 ${track} 候选阻止追加`, async (t) => {
    const context = setupAppend(t);
    const { store, radar, batch } = context;
    radar.prepareCuratedTopics = async (handoff) => {
      assert.equal(store.db.isTransaction, false, '选题准备期间不应持有写事务');
      const candidate = store.createCompositeCandidate(batch.id, [], { tracks: [track], poolRole: '雷达事件' });
      store.updateCandidateTrack(candidate.id, track, { status: 'locked' });
      return { selection: radar.curatedSelection(handoff) };
    };
    assert.equal((await postSelection(context)).status, 409);
    assert.equal(store.getBatch(batch.id).note, '原思路');
    assert.equal(store.getBatch(batch.id).hotspots.length, 0);
    assert.equal(store.listCandidates(batch.id, track)[0].track_status, 'locked');
  });
}

test('草稿可追加预置雷达候选，任一轨道变为其他角色即拒绝', async (t) => {
  const context = setupAppend(t);
  const { store, batch } = context;
  const candidate = store.createCompositeCandidate(batch.id, [], { tracks: ['article', 'social_cards'], poolRole: '雷达事件' });
  store.updateCandidateTrack(candidate.id, 'social_cards', { pool_role: '工具图文' });
  assert.equal((await postSelection(context)).status, 200);
  store.updateCandidateTrack(candidate.id, 'social_cards', { pool_role: '人工补选' });
  assert.equal((await postSelection(context, '不应写入')).status, 409);
  assert.equal(store.getBatch(batch.id).note, '原思路\n补充思路');
});

test('仅有图文候选的记录也要在准备选题前核对角色及草稿阶段', async (t) => {
  const context = setupAppend(t);
  const { store, radar, batch } = context;
  const candidate = store.createCompositeCandidate(batch.id, [], { tracks: ['social_cards'], poolRole: '人工补选' });
  const prepare = t.mock.method(radar, 'prepareCuratedTopics');
  assert.equal((await postSelection(context)).status, 409);
  store.updateCandidateTrack(candidate.id, 'social_cards', { pool_role: '事件图文' });
  store.updateBatch(batch.id, { stage: 'research' });
  assert.equal((await postSelection(context)).status, 409);
  assert.equal(prepare.mock.callCount(), 0);
  store.updateBatch(batch.id, { stage: 'synthesis' });
  assert.equal((await postSelection(context)).status, 200);
});

test('等待选题期间记录归档或删除后不会继续导入', async (t) => {
  const context = setupAppend(t);
  const { store, radar, batch } = context;
  radar.prepareCuratedTopics = async (handoff) => {
    store.updateBatch(batch.id, { lifecycle_status: 'archived' });
    return { selection: radar.curatedSelection(handoff) };
  };
  assert.equal((await postSelection(context)).status, 409);
  assert.equal(store.getBatch(batch.id).hotspots.length, 0);
  store.updateBatch(batch.id, { lifecycle_status: 'active' });
  radar.prepareCuratedTopics = async (handoff) => {
    store.repositories.batches.delete(batch.id);
    return { selection: radar.curatedSelection(handoff) };
  };
  assert.equal((await postSelection(context)).status, 404);
  assert.equal(store.getBatch(batch.id), null);
});

test('并发追加相同素材只新增一次，保留两次补充思路与不同事件说明', async (t) => {
  const context = setupAppend(t);
  const { store, radar, batch } = context;
  saveRadarItem(radar, 2);
  const results = await Promise.all([postSelection(context, '思路甲', [1, 2]), postSelection(context, '思路乙', [1])]);
  assert.deepEqual(results.map(result => result.status), [200, 200]);
  assert.equal(results.reduce((sum, result) => sum + result.data.radar_selection.added, 0), 2);
  assert.equal(results.reduce((sum, result) => sum + result.data.radar_selection.skipped, 0), 1);
  const current = store.getBatch(batch.id);
  assert.equal(current.hotspots.length, 2);
  assert.deepEqual(current.user_creative_intent.split('\n').sort(), ['原思路', '思路甲', '思路乙'].sort());
  assert.equal(current.note, current.user_creative_intent);
  assert.equal((current.selection_context.match(/雷达事件：/g) || []).length, 2);
  assert.equal(store.db.prepare('SELECT count(*) n FROM radar_event_links WHERE batch_id=?').get(batch.id).n, 2);
});

test('标题互为前缀的事件保留各自的导入说明，重试不重复追加', async (t) => {
  const context = setupAppend(t);
  saveRadarItem(context.radar, 10);
  assert.equal((await postSelection(context, '成本', [2])).status, 200);
  assert.equal((await postSelection(context, '权限', [1])).status, 200);
  const retry = await postSelection(context, '权限', [1]);
  assert.equal(retry.status, 200);
  assert.deepEqual(retry.data.selection_context.split('\n'), ['雷达事件：某公司发布桌面助手 10', '雷达事件：某公司发布桌面助手 1']);
});

for (const append of [false, true]) {
  test(`${append ? '追加' : '创建'}时第二条雷达关联写入失败，完整回滚本次变更`, async (t) => {
    const context = append ? setupAppend(t) : setup(t, duringImport);
    const { store, radar, batch } = context;
    if (!append) saveRadarItem(radar, 1);
    saveRadarItem(radar, 2);
    const before = store.listBatches();
    const sequences = () => store.db.prepare('SELECT * FROM batch_daily_sequences').all();
    const previousSequences = sequences();
    store.db.exec(`CREATE TRIGGER fail_second_link BEFORE INSERT ON radar_event_links
      WHEN (SELECT count(*) FROM radar_event_links WHERE batch_id=NEW.batch_id) = 1
      BEGIN SELECT RAISE(ABORT, '第二条雷达关联失败'); END`);
    const result = await postSelection(context, '补充思路', [1, 2]);
    assert.equal(result.status, 400);
    assert.match(result.data.error, /第二条雷达关联失败/);
    assert.equal(store.db.isTransaction, false);
    assert.deepEqual(store.listBatches(), before);
    if (append) assert.deepEqual(store.getBatch(batch.id), batch);
    assert.deepEqual(sequences(), previousSequences);
    assert.equal(store.db.prepare('SELECT count(*) n FROM radar_event_links').get().n, 0);
    assert.equal(store.db.prepare('SELECT count(*) n FROM hotspots').get().n, 0);
  });
}

test('数据库忽略了缺失的关联时不得将未关联的素材当作导入成功', async (t) => {
  const context = setupAppend(t);
  const { store, batch } = context;
  store.db.exec('CREATE TRIGGER ignore_link BEFORE INSERT ON radar_event_links BEGIN SELECT RAISE(IGNORE); END');
  assert.equal((await postSelection(context)).status, 400);
  assert.deepEqual(store.getBatch(batch.id), batch);
});
