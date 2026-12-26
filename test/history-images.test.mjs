import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { registerHooks } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { validateCoverSpec } from '../server/shared/themes/cover-components.mjs';
import { validateGeneratedCoverHtml } from '../server/features/articles/application/ai-visual-cover-generator.mjs';
import { normalizeCollectedImageSources } from '../server/features/articles/application/article-image-sources.mjs';

const root = path.resolve(import.meta.dirname, '..');

// 只给这份内存模块暴露来源规划步骤，跳过联网搜索、网页截图和落盘。
async function loadSourcePlanner() {
  const url = new URL('../server/features/articles/application/article-image-pipeline.mjs?history-images', import.meta.url);
  const hook = registerHooks({
    load(specifier, context, nextLoad) {
      const result = nextLoad(specifier, context);
      if (specifier !== url.href) return result;
      return { ...result, source: result.source + '\nexport { planSourceAssignments };' };
    },
  });
  try {
    return (await import(url)).planSourceAssignments;
  } finally {
    hook.deregister();
  }
}

test('同域配图按路径和查询参数锁定来源，仅把未命中图位交给模型且不接受覆盖', async () => {
  const plan = await loadSourcePlanner();
  const target = 'https://news.invalid/report?year=2026';
  const sources = normalizeCollectedImageSources([
    { url: 'https://news.invalid/other', content: '这篇同域文章的正文更长' },
    { url: 'https://news.invalid/report?year=2025', content: '去年的报告' },
    { url: target, content: '今年' },
  ]);
  const slots = [
    { id: '来源:01', type: '来源', content: '报告截图', suggestedSource: '原文（' + target + '#chart）' },
    { id: '来源:02', type: '来源', content: '尚未采集 https://news.invalid/report?year=2027。' },
  ];
  const inputs = [];
  const gateway = { async complete(request) {
    inputs.push(JSON.parse(request.messages.at(-1).content).slots.map(slot => slot.imageId));
    return { content: JSON.stringify({ assignments: [
      { imageId: '来源:01', action: 'capture', sourceId: sources[0].sourceId },
    ] }) };
  } };
  const result = await plan({ workspaceRoot: root, store: {}, sources, slots, gateway });
  assert.deepEqual(inputs, [['来源:02']]);
  assert.equal(result.get('来源:01').action, 'capture');
  assert.equal(result.get('来源:01').sourceId, sources.find(item => item.url === target).sourceId);
  assert.equal(result.get('来源:02').action, 'needs_review');
  await plan({ workspaceRoot: root, store: {}, sources, slots: slots.slice(0, 1), gateway });
  assert.equal(inputs.length, 1);
});

const uploaders = [
  'plugins/upyun-image-upload/scripts/upyun-upload-image.mjs',
  'skills/upyun-upload-image/upyun-upload-image.js',
];

// 在独立进程运行两个真实入口。仅传合成配置，拦截 fetch 并比对原图字节。
function upload(script, status) {
  const mock = `
    import { readFileSync } from 'node:fs';
    globalThis.fetch = async (url, { method, headers, body, signal }) => {
      console.log(JSON.stringify({
        url, method, headers, bounded: signal instanceof AbortSignal,
        intact: readFileSync(process.argv[2]).equals(body),
      }));
      return new Response('fixture-user / fixture-password', { status: ${status} });
    };
  `;
  const child = spawnSync(process.execPath, [
    '--import', 'data:text/javascript,' + encodeURIComponent(mock), script, 'extensions/x-notes/icon16.png',
    '--bucket', 'fixture', '--operator', 'fixture-user', '--password', 'fixture-password',
    '--domain', 'https://cdn.invalid/', '--prefix', '/图文/本期 配图/',
  ], { cwd: root, env: {}, encoding: 'utf8', timeout: 10000 });
  assert.ifError(child.error);
  const lines = child.stdout.trim().split(/\r?\n/);
  assert.equal(lines.length, 2, script + ': ' + child.stderr);
  return { exit: child.status, request: JSON.parse(lines[0]), receipt: JSON.parse(lines[1]) };
}

test('又拍云插件与独立入口均用 REST PUT 上传原图并返回与对象路径一致的 HTTPS 回执', () => {
  for (const script of uploaders) {
    const { exit, request, receipt } = upload(script, 200);
    assert.equal(exit, 0, script);
    assert.equal(receipt.success, true);
    assert.match(receipt.data.key, /^图文\/本期 配图\/\d+-[a-z0-9]+\.png$/);
    const encoded = receipt.data.key.split('/').map(encodeURIComponent).join('/');
    assert.equal(receipt.data.url, 'https://cdn.invalid/' + encoded);
    assert.equal(request.url, 'https://v0.api.upyun.com/fixture/' + encoded);
    assert.equal(request.method, 'PUT');
    assert.equal(request.headers['Content-Type'], 'image/png');
    assert.match(request.headers['Content-MD5'], /^[a-f0-9]{32}$/);
    assert.match(request.headers.Authorization, /^UPYUN fixture-user:[a-zA-Z0-9+/]+=*$/);
    assert.ok(Number.isFinite(Date.parse(request.headers.Date)));
    assert.ok(request.bounded && request.intact);
  }
});

test('又拍云拒绝上传时两个入口均以失败退出，隐藏模拟账号和口令且不返回图片地址', () => {
  for (const script of uploaders) {
    const { exit, request, receipt } = upload(script, 403);
    assert.equal(request.method, 'PUT');
    assert.equal(exit, 1, script);
    assert.equal(receipt.success, false);
    assert.match(receipt.message, /HTTP 403/);
    assert.doesNotMatch(JSON.stringify(receipt), /fixture-user|fixture-password|cdn\.invalid/);
    assert.equal(receipt.data, undefined);
  }
});

test('封面规格和可见标题都允许换行，拒绝删字或把原题中的数字改掉', () => {
  const title = 'AI 工具的 3 个误区';
  for (const [lines, valid] of [[['AI 工具的', '3 个误区'], true], [['AI 工具的', '误区'], false], [['AI 工具的', '5 个误区'], false]]) {
    const spec = { components: [{ type: 'canvas' }, { type: 'title', lines }] };
    assert.equal(validateCoverSpec(spec, title).ok, valid);
    const html = '<main class="page" style="width:900px;height:383px"><h1>' + lines.join('<br>') + '</h1></main>';
    const issues = validateGeneratedCoverHtml(html, title);
    if (valid) assert.deepEqual(issues, []);
    else assert.match(issues.join(), /标题原文/);
  }
});
