import assert from 'node:assert/strict';
import test from 'node:test';
import { Store } from '../server/platform/core/store.mjs';
import { handleCandidateRoutes } from '../server/platform/http/routes/candidate-routes.mjs';

test('手动图文入池后，旧 G_social 评分的列表、摘要和详情都能读取候选类型', async (t) => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const batch = store.createBatch({ date: '2026-12-23', title: '图文候选兼容' });
  store.addHotspots(batch.id, 'rsshub', [{ title: '发布新产品', url: 'https://example.org/news' }]);
  const [hotspot] = store.getBatch(batch.id).hotspots;
  const score = { scoreModel: 'g_social-v1', finalScore: 80.2, factSupport: 100 };
  let created;
  await handleCandidateRoutes({
    request: { method: 'POST' }, response: {}, pathname: `/api/batches/${batch.id}/candidates`,
    searchParams: new URLSearchParams(), store,
    body: async () => ({
      hotspotIds: [hotspot.id], tracks: ['social_cards'], socialMaterialType: 'event',
      socialContentClass: 'news_event', socialScoreDetails: score,
    }),
    json(_response, status, rows) { assert.equal(status, 201); [created] = rows; },
  });
  assert.equal(created.social_selection_reason, 'event · 事实支撑充分');
  assert.deepEqual(created.social_score.score, score);

  function checkReason(label) {
    for (const candidate of [
      store.listCandidates(batch.id, 'social_cards')[0],
      store.listCandidateSummaries(batch.id, 'social_cards')[0],
      store.getCandidate(created.id),
    ]) {
      assert.equal(candidate.social_selection_reason, `${label} · 事实支撑充分`);
    }
  }
  checkReason('event');
  store.updateCandidate(created.id, { material_type: '', editorial_category: '产品与技术动态' });
  checkReason('产品与技术动态');
  store.updateCandidate(created.id, { editorial_category: '' });
  checkReason('事件图文');
  store.updateCandidate(created.id, { material_type: 'event' });
  store.saveSocialScore(created.id, { ...score, materialType: 'repository' });
  checkReason('repository');
});
