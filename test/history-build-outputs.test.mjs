import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const bundles = {
  'common.css': ['tokens-base.css', 'chrome.css', 'production.css', 'office-desktop.css', 'design-system.css', 'creator-layout.css'],
  'office.css': ['office-workspaces.css'],
  'social.css': ['social-card.css'],
  'topics.css': ['topics-accessibility.css'],
  'editor.css': ['editor-themes.css'],
  'system.css': ['system-console.css'],
};

function temporaryRoot(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function copy(source, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, { recursive: true });
}

function runNode(script, args = [], cwd = path.dirname(script)) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
  });
}

function expectedBundle(stylesDir, sources) {
  return `${sources.map((name) => fs.readFileSync(path.join(stylesDir, name), 'utf8').replace(/\s+$/, '')).join('\n\n')}\n`;
}

test('样式构建器在隔离副本生成六个分片并保留历史关键规则', t => {
  const fixture = temporaryRoot(t, 'jianzi-history-styles-');
  const script = path.join(fixture, 'scripts', 'build', 'build-styles.mjs');
  const stylesDir = path.join(fixture, 'public', 'styles');
  const outputDir = path.join(fixture, 'public', 'assets', 'styles');
  copy(path.join(root, 'scripts', 'build', 'build-styles.mjs'), script);
  copy(path.join(root, 'public', 'styles'), stylesDir);

  const built = runNode(script, [], fixture);
  assert.equal(built.status, 0, built.stderr || built.stdout);
  assert.deepEqual(fs.readdirSync(outputDir).sort(), Object.keys(bundles).sort());
  for (const [file, sources] of Object.entries(bundles)) {
    assert.equal(fs.readFileSync(path.join(outputDir, file), 'utf8'), expectedBundle(stylesDir, sources), file);
  }

  const common = fs.readFileSync(path.join(outputDir, 'common.css'), 'utf8');
  const editor = fs.readFileSync(path.join(outputDir, 'editor.css'), 'utf8');
  const topics = fs.readFileSync(path.join(outputDir, 'topics.css'), 'utf8');
  const social = fs.readFileSync(path.join(outputDir, 'social.css'), 'utf8');
  assert.match(editor, /\.preflight-issue-list\{[^}]*display:grid/);
  assert.match(editor, /\.preflight-item\.pass>i\{[^}]*var\(--success\)/);
  assert.match(editor, /\.preflight-issue>i\{[^}]*white-space:nowrap/);
  assert.match(editor, /\.material-dialog-body\{overflow:auto;[^}]*padding:/);
  assert.match(editor, /\.material-dialog-body\{min-height:0\}/);
  assert.match(editor, /\.material-dialog-foot\{[^}]*flex-wrap:wrap/);
  assert.match(topics, /\.run-trace-overview\{[^}]*grid-template-rows:auto minmax\(0,1fr\) auto auto auto/);
  assert.match(topics, /\.run-trace-segment-selection\{[^}]*display:flex/);
  assert.match(topics, /\.run-trace-waterfall-list\{min-height:0;max-height:none\}/);
  assert.match(topics, /\.wechat-weekly-report\{overflow:auto\}/);
  assert.match(common, /\.atlas-insight-panel\s*\{\s*margin-top:18px/);
  assert.match(common, /\.atlas-insight-tabs\s*\{[^}]*display:flex/);
  assert.match(social, /\.social-editor-form\s*\{[^}]*min-width:0/);
  assert.match(social, /\.social-delivery-grid\{[^}]*grid-template-columns:/);
});

test('DSH 构建产物独立导入视觉范式且缺少相邻模块时明确失败', async t => {
  const fixture = temporaryRoot(t, 'jianzi-history-dsh-');
  const builder = path.join(root, 'agent-integrations', 'dsh-workbench', 'build.mjs');
  const complete = path.join(fixture, 'complete');
  const incomplete = path.join(fixture, 'incomplete');
  for (const output of [complete, incomplete]) {
    const built = runNode(builder, [output], root);
    assert.equal(built.status, 0, built.stderr || built.stdout);
  }

  const schemePath = path.join(complete, 'social-card-design-scheme.mjs');
  const paradigmsPath = path.join(complete, 'social-card-visual-paradigms.mjs');
  const schemeSource = fs.readFileSync(schemePath, 'utf8');
  assert.match(schemeSource, /from '\.\/social-card-visual-paradigms\.mjs'/);
  assert.doesNotMatch(schemeSource, /from '\.\.\/social-card-visual-paradigms\.mjs'/);
  const scheme = await import(pathToFileURL(schemePath).href);
  const paradigms = await import(pathToFileURL(paradigmsPath).href);
  const ids = paradigms.SOCIAL_CARD_VISUAL_PARADIGMS.map(({ id }) => id);
  assert.deepEqual(scheme.SOCIAL_CARD_DESIGN_SCHEME_SCHEMA.properties.paradigmId.enum, ids);
  assert.deepEqual(ids, [
    'editorial-atlas', 'continuous-scroll', 'index-atlas', 'daily-brief',
    'collectible-cards', 'focal-essay', 'product-sticker', 'freeform',
  ]);

  fs.rmSync(path.join(incomplete, 'social-card-visual-paradigms.mjs'));
  await assert.rejects(import(pathToFileURL(path.join(incomplete, 'social-card-design-scheme.mjs')).href), error =>
    error?.code === 'ERR_MODULE_NOT_FOUND' && error.message.includes('social-card-visual-paradigms.mjs'));
});

test('生产构建校验在隔离副本发现缺失的文章功能模块', t => {
  const fixture = temporaryRoot(t, 'jianzi-history-build-');
  const buildScript = path.join(fixture, 'scripts', 'build', 'build.mjs');
  const styleScript = path.join(fixture, 'scripts', 'build', 'build-styles.mjs');
  copy(path.join(root, 'scripts', 'build', 'build.mjs'), buildScript);
  copy(path.join(root, 'scripts', 'build', 'build-styles.mjs'), styleScript);
  copy(path.join(root, 'scripts', 'runtime', 'startup-dependencies.mjs'), path.join(fixture, 'scripts', 'runtime', 'startup-dependencies.mjs'));
  copy(path.join(root, 'public', 'styles'), path.join(fixture, 'public', 'styles'));
  fs.mkdirSync(path.join(fixture, 'public', 'src'), { recursive: true });
  fs.mkdirSync(path.join(fixture, 'public', 'vendor'), { recursive: true });
  fs.writeFileSync(path.join(fixture, 'public', 'src', 'main.js'), 'export const ready = true;\n');
  fs.writeFileSync(path.join(fixture, 'public', 'index.html'), '<script type="module" src="/src/main.js"></script>\n');
  fs.writeFileSync(path.join(fixture, 'package.json'), '{"name":"build-fixture","type":"module"}\n');
  for (const dependency of ['markdown-it', 'pngjs', 'puppeteer', 'unzipper']) {
    const dependencyDir = path.join(fixture, 'node_modules', dependency);
    fs.mkdirSync(dependencyDir, { recursive: true });
    fs.writeFileSync(path.join(dependencyDir, 'package.json'), JSON.stringify({ name: dependency, main: 'index.js' }));
    fs.writeFileSync(path.join(dependencyDir, 'index.js'), 'module.exports = {};\n');
  }
  const articleModule = path.join(fixture, 'server', 'features', 'articles', 'application', 'article-pipeline.mjs');
  fs.mkdirSync(path.dirname(articleModule), { recursive: true });
  fs.writeFileSync(articleModule, 'export const runArticlePipeline = () => null;\n');
  fs.writeFileSync(path.join(fixture, 'server.mjs'), "import { runArticlePipeline } from './server/features/articles/application/article-pipeline.mjs';\nvoid runArticlePipeline;\n");

  const styles = runNode(styleScript, [], fixture);
  assert.equal(styles.status, 0, styles.stderr || styles.stdout);
  const complete = runNode(buildScript, [], fixture);
  assert.equal(complete.status, 0, complete.stderr || complete.stdout);

  fs.rmSync(articleModule);
  const missing = runNode(buildScript, [], fixture);
  assert.equal(missing.status, 1, missing.stderr || missing.stdout);
  assert.match(missing.stderr, /本地 import 不存在 server\.mjs -> \.\/server\/features\/articles\/application\/article-pipeline\.mjs/);

  const packaged = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).build.files;
  assert.ok(packaged.includes('server/**/*'));
  assert.ok(packaged.every((pattern) => !pattern.startsWith('!server/features/articles')));
});
