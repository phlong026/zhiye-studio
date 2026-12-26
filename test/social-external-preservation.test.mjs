import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { handleSocialCardRoutes } from '../server/platform/http/routes/social-card-routes.mjs';
import { socialCardStoryboardFingerprint } from '../server/shared/domain/social-card-visual-paradigms.mjs';
import { SOCIAL_CARD_BEAUTIFY_HTML, SOCIAL_CARD_BEAUTIFY_OUTPUT } from '../server/features/social-cards/index.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-external-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const image = path.join(dir, SOCIAL_CARD_BEAUTIFY_OUTPUT, 'page-01.png');
  fs.mkdirSync(path.dirname(image));
  const old = [path.join(dir, SOCIAL_CARD_BEAUTIFY_HTML), image, path.join(dir, 'copy.txt')];
  for (const file of old) fs.writeFileSync(file, '原始内容');
  const pages = [{ role: 'cover', title: '原始标题' }];
  const written = [], registered = [];
  async function submit(text, fail = false) {
    return handleSocialCardRoutes({
      fs, path, request: { method: 'POST' }, pathname: '/api/candidates/1/social-cards/external',
      store: {
        getCandidate: () => ({ id: 1, batch_id: 'batch' }),
        getBatch: () => ({ id: 'batch' }),
        getCardEditorial: () => ({
          status: 'LOCKED', card_plan_json: JSON.stringify(pages),
          visual_paradigm_json: JSON.stringify({ id: 'editorial-atlas', storyboardFingerprint: socialCardStoryboardFingerprint(pages) }),
        }),
        upsertArtifact: entry => registered.push(entry),
      },
      socialCardFiles: () => ({ dir }),
      body: async () => ({ html: '<section class="page" style="width:5px;height:5px">' + text + '</section>',
        copy: '测试 #观点 #方法 #经验 #笔记 #排版 #案例' }),
      writeUtf8(file, content) {
        written.push(file);
        fs.writeFileSync(file, content);
        if (fail) throw Error('写入中断');
      },
      json: (_, status, data) => ({ status, data }),
    });
  }
  function check() {
    assert.deepEqual(registered, []);
    for (const file of old) assert.equal(fs.readFileSync(file, 'utf8'), '原始内容');
    assert.deepEqual(fs.readdirSync(dir).sort(), old.map(file => path.relative(dir, file).split(path.sep)[0]).sort());
  }
  return { written, submit, check };
}

test('同一图文的两个外部复审各自隔离，布局被拒后原交付不变且没有临时文件', async t => {
  const f = fixture(t);
  const results = await Promise.all([f.submit('第一份'), f.submit('第二份')]);
  for (const result of results) {
    assert.equal(result.status, 422);
    assert.match(result.data.error, /布局审计未通过/);
    assert.ok(result.data.blockingIssues.length);
  }
  f.check();
  assert.equal(new Set(f.written).size, 2);
});

test('外部图文暂存中断后不登记产物、不遗留半份 HTML 或临时目录', async t => {
  const f = fixture(t);
  const result = await f.submit('没有写完', true);
  assert.equal(result.status, 422);
  assert.match(result.data.error, /写入中断/);
  f.check();
});
