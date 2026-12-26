import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runArticlePipeline } from '../server/features/articles/application/article-pipeline.mjs';
import { Store } from '../server/platform/core/store.mjs';
import { ModelGateway } from '../server/platform/llm/gateway.mjs';
import { startFakeModel } from './e2e/support/fake-upstreams.mjs';
import { testConfigurationResolver } from './helpers/gateway-configuration.mjs';

function addArticle(store, date, title) {
  const batch = store.createBatch({ date, title, batchType: 'regular' });
  const hotspot = store.addManualHotspot(batch.id, { title, url: 'https://example.com/' + batch.id });
  const [candidate] = store.addCandidates(batch.id, [hotspot.id], { tracks: ['article'] });
  return { batch, candidate };
}

test('同日常规批次的同号候选成稿时，旧日期目录中的文件和产物归属保持不变', async t => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'article-legacy-'));
  const store = new Store(path.join(workspaceRoot, 'store.db'));
  t.after(() => {
    store.close();
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
  });
  const date = '2026-09-12';
  const old = addArticle(store, date, '早间批次');
  const suffix = old.candidate.candidate_id.toLowerCase();
  const legacy = path.join(workspaceRoot, 'articles', date + '-' + suffix);
  fs.mkdirSync(legacy, { recursive: true });
  const original = {
    '00-stage-executions.json': '{"stages":["早间批次"]}',
    '09-FINAL.md': '# 早间批次独有的标题\n\n这是早间批次已交付的终稿。',
  };
  for (const [name, text] of Object.entries(original)) {
    const file = path.join(legacy, name);
    fs.writeFileSync(file, text);
    const stat = fs.statSync(file);
    store.upsertArtifact({ batchId: old.batch.id, candidateId: old.candidate.id,
      kind: name.endsWith('.md') ? '文章终稿' : '阶段执行清单', name, path: file,
      size: stat.size, modifiedAt: stat.mtime.toISOString() });
  }
  store.saveDocument({ batchId: old.batch.id, candidateId: old.candidate.id, kind: 'final',
    title: '早间批次独有的标题', content: original['09-FINAL.md'], status: 'finalized',
    filePath: path.join(legacy, '09-FINAL.md') });
  const oldRows = store.listArtifacts({ batchId: old.batch.id });
  assert.equal(oldRows.length, 2);

  const { batch, candidate } = addArticle(store, date, '晚间批次');
  assert.notEqual(batch.id, old.batch.id);
  assert.equal(candidate.candidate_id, old.candidate.candidate_id);
  store.updateCandidate(candidate.id, { content_route: 'article', content_class: 'news_event',
    angle: '验证不同批次的产物归属', thesis: '固定资料让文章生成可以复跑。' });
  store.saveEditorial(candidate.id, {
    confirmed_facts: '固定资料展示了一条可核验的测试事实。', author_opinions: '本文只验证流程完整性。',
    evidence_boundary: '核心论点是固定夹具能让流程复跑；事实来自测试资料，仅用于流程验证。',
    forbidden_claims: '不得把测试数据写成真实行业结论。', research_basis: '固定资料支撑流程验证。',
    reader_consequence: '开发者可以复跑同一条验证路径。', conflict: '批次间可能覆盖文件。',
    next_action: 'WRITE_NOW', brief_status: 'LOCKED',
  });
  store.saveCandidateSource(candidate.id, { url: 'https://example.com/report', status: 'ok',
    title: '晚间来源', content: '固定资料展示了一条可核验的测试事实。' });
  const model = await startFakeModel();
  t.after(() => model.close());
  const gateway = new ModelGateway({ llm: {
    defaultProvider: 'fixture', requestTimeoutMs: 5000, safetyReserveTokens: 32, recentMessageCount: 8,
    providers: { fixture: { label: 'Fixture', baseUrl: model.baseUrl, protocol: 'chat_completions',
      model: 'fixture', apiKey: 'fixture-key', contextWindow: 32000, maxOutputTokens: 16000,
      supportsJsonMode: true, supportsNativeTools: true, enabled: true } },
  } }, store, testConfigurationResolver);
  await runArticlePipeline({ gateway, store, workspaceRoot, batchId: batch.id, candidateId: candidate.id, provider: 'fixture' });

  assert.deepEqual(store.listArtifacts({ batchId: old.batch.id }), oldRows);
  assert.deepEqual(fs.readdirSync(legacy).sort(), Object.keys(original).sort());
  for (const [name, text] of Object.entries(original)) {
    assert.equal(fs.readFileSync(path.join(legacy, name), 'utf8'), text);
  }
  const newDir = path.join(workspaceRoot, 'articles', batch.id + '-' + suffix);
  const newDoc = store.getDocument(batch.id, candidate.id, 'final');
  assert.equal(newDoc.file_path, path.join(newDir, '09-FINAL.md'));
  assert.notEqual(newDoc.content, original['09-FINAL.md']);
  assert.equal(fs.readFileSync(newDoc.file_path, 'utf8').trim(), newDoc.content.trim());
  for (const name of Object.keys(original)) {
    const row = store.getArtifactByPath(path.join(newDir, name));
    assert.equal(row.batch_id, batch.id);
    assert.equal(row.candidate_row_id, candidate.id);
    assert.ok(fs.statSync(row.file_path).size > 0);
  }
});
