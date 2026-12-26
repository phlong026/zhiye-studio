import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
// electron-builder 的依赖已在根 package-lock.json 锁定为 node_modules/js-yaml。
// 按 YAML 解析完整工作流，避免仅检查源码字串时漏掉字段中的冒号。
import { load } from 'js-yaml';

const root = resolve(import.meta.dirname, '..');
const read = file => readFileSync(join(root, file), 'utf8');
const json = file => JSON.parse(read(file));
const plugin = 'agent-integrations/dsh-workbench';
const manifests = ['package.json', 'package-lock.json', plugin + '/package.json'];
const workflow = () => load(read('.github/workflows/desktop-release.yml')).jobs['build-windows'].steps;

test('DSH 插件不锁定 MCP 客户端版本，阶段按钮生成的会话包含一次重试和脱敏指引', async () => {
  const pkg = json(plugin + '/package.json');
  assert.equal(pkg.peerDependencies['@deepseek-ai/dsh-mcp-client'], '*');
  const actions = [];
  const prompts = [];
  let factory;
  const window = { __ModuleLoader__: { load(mod) { factory = mod.factory; } } };
  runInNewContext(read(join(plugin, pkg.exports['./client'])), { window }, { timeout: 1000 });
  // 只执行初次渲染和实际的按钮回调，不启动联网的副作用。
  const react = {
    useState: initial => [initial, () => {}],
    useEffect() {},
    createElement(type, props, ...children) {
      if (typeof type === 'function') return type(props);
      if (props?.className === 'jianzi-desk__flow') actions.push(children.find(c => c.type === 'button').props.onClick);
      return { type, props };
    },
  };
  factory(name => {
    assert.equal(name, 'react');
    return react;
  }).apply({
    get: name => name === 'uiWorkspace' ? { startSession(_id, { prompt }) { prompts.push(prompt); } } : undefined,
    slots: {
      inject(_name, register) { register(); },
      register({ name }, component) { if (name === 'main') component(); },
    },
  });
  assert.equal(actions.length, 6);
  for (const action of actions) await action();
  assert.equal(prompts.length, actions.length);
  for (const prompt of prompts) {
    assert.ok(prompt.includes('重启 DSH 后重试一次'));
    assert.ok(prompt.includes('dsh-mcp-client 版本和脱敏错误日志'));
    assert.ok(prompt.includes('不要附带 token'));
  }
});

test('缺少任一应用凭据时，令牌、同步请求和合并步骤都有跳过条件', () => {
  const steps = workflow();
  const config = steps.find(s => s.id === 'release-pr-config');
  assert.ok(config);
  assert.equal(config.env.RELEASE_APP_ID, '${{ vars.RELEASE_APP_ID }}');
  assert.equal(config.env.RELEASE_APP_PRIVATE_KEY, '${{ secrets.RELEASE_APP_PRIVATE_KEY }}');
  assert.ok(config.run.includes('-not [string]::IsNullOrWhiteSpace($env:RELEASE_APP_ID) -and -not [string]::IsNullOrWhiteSpace($env:RELEASE_APP_PRIVATE_KEY)'));
  assert.ok(config.run.includes('"configured=$($configured.ToString().ToLowerInvariant())" >> $env:GITHUB_OUTPUT'));
  const gate = "startsWith(github.ref, 'refs/tags/') && steps.release-pr-config.outputs.configured == 'true'";
  assert.equal(steps.find(s => s.id === 'release-app-token').if, gate);
  assert.equal(steps.find(s => s.id === 'version-sync-pr').if, gate);
  const merge = steps.find(s => s.run?.startsWith('gh pr merge '));
  assert.equal(merge.if, gate + " && steps.version-sync-pr.outputs.pull-request-number != ''");
});

test('发布工作流能完整解析，版本同步的标题和提交信息保留冒号与标签表达式', () => {
  const { title, 'commit-message': message } = workflow().find(s => s.id === 'version-sync-pr').with;
  for (const field of [title, message]) {
    assert.ok(field.startsWith('chore(release): '));
    assert.ok(field.includes('${{ github.ref_name }}'));
  }
});

test('发布后只为三个清单创建同步请求，沿用应用令牌并等待合并检查', () => {
  const steps = workflow();
  const pr = steps.find(s => s.id === 'version-sync-pr');
  const merge = steps.find(s => s.run?.startsWith('gh pr merge '));
  assert.ok(steps.indexOf(pr) >= 0 && steps.indexOf(pr) < steps.indexOf(merge));
  assert.equal(pr.with.base, 'master');
  assert.deepEqual(pr.with['add-paths'].trim().split('\n'), manifests);
  assert.equal(pr.with.token, '${{ steps.release-app-token.outputs.token }}');
  assert.equal(merge.env.GH_TOKEN, pr.with.token);
  assert.equal(merge.env.PR_NUMBER, '${{ steps.version-sync-pr.outputs.pull-request-number }}');
  assert.equal(merge.run, 'gh pr merge "$env:PR_NUMBER" --auto --squash');
  assert.ok(!steps.some(s => s.run?.includes('sync-release-version-to-master.mjs')));
});

test('版本脚本在临时副本同步应用和插件，保留依赖锁与格式并拒绝非稳定后继版本', t => {
  const dir = mkdtempSync(join(tmpdir(), 'history-version-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const original = new Map();
  for (const file of manifests) {
    const source = read(file);
    original.set(file, source);
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), source);
  }
  const scripts = ['prepare-release-version', 'prepare-next-development-version'];
  mkdirSync(join(dir, 'scripts/release'), { recursive: true });
  for (const script of scripts) {
    const file = 'scripts/release/' + script + '.mjs';
    copyFileSync(join(root, file), join(dir, file));
  }
  function stamp(script, tag) {
    execFileSync(process.execPath, ['scripts/release/' + script + '.mjs', tag],
      { cwd: dir, timeout: 10_000, stdio: 'pipe' });
  }
  function check(version) {
    for (const [file, source] of original) {
      const actual = readFileSync(join(dir, file), 'utf8');
      const expected = JSON.parse(source);
      expected.version = version;
      if (file === 'package-lock.json') expected.packages[''].version = version;
      assert.deepEqual(JSON.parse(actual), expected);
      assert.equal(actual.replaceAll(version, JSON.parse(source).version), source);
    }
  }
  stamp(scripts[0], 'dsh-plugin-v91.8.9');
  check('91.8.9');
  assert.throws(() => stamp(scripts[1], '91.8.9-beta.1'), /Expected a stable release/);
  check('91.8.9');
  stamp(scripts[1], '91.8.9');
  check('91.8.10');
});

test('Codex 从仓库根目录的市场清单能定位插件并读取对应的入门技能', () => {
  const market = json('.agents/plugins/marketplace.json');
  const setup = market.plugins.find(p => p.name === 'jianzi-workbench-setup');
  assert.equal(setup.source.source, 'local');
  const target = setup.source.path;
  assert.equal(target, './agent-integrations/codex-marketplace/plugin');
  const manifest = json(join(target, 'plugin.json'));
  assert.equal(manifest.name, setup.name);
  const skill = manifest.extensions['com.openai'].onboardingSkill;
  assert.equal(skill, './skills/jianzi-project-onboarding/SKILL.md');
  assert.ok(read(join(target, skill)).split(/\r?\n/).includes('name: jianzi-project-onboarding'));
});

test('桌面目录与预打包安装器均显式禁止 electron-builder 隐式发布', () => {
  const { scripts } = json('package.json');
  assert.equal(scripts['desktop:win'], 'npm run desktop:dir && npm run desktop:win:from-dir');
  for (const name of ['desktop:dir', 'desktop:win:from-dir']) {
    const builder = scripts[name].split(' && ').find(c => c.startsWith('electron-builder '));
    const args = builder.split(/\s+/);
    assert.deepEqual(args.filter(arg => arg.startsWith('--publish')), ['--publish']);
    assert.equal(args[args.indexOf('--publish') + 1], 'never');
  }
});

test('Windows 构建允许写入可执行文件图标且指向方形品牌 PNG', () => {
  const { win } = json('package.json').build;
  assert.equal(win.signAndEditExecutable, true);
  assert.equal(win.icon, 'build/brand-seal.png');
  const icon = readFileSync(join(root, win.icon));
  assert.equal(icon.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(icon.readUInt32BE(16), icon.readUInt32BE(20));
  assert.ok(icon.readUInt32BE(16) >= 256);
});

test('Windows 引导脚本给 Node 传递双引号包围的版本表达式，返回正确主版本', () => {
  const script = read('scripts/runtime/ensure-node.ps1');
  const probe = script.split(/\r?\n/).find(line => line.includes('& $node.Source -p '));
  const expression = probe.split('& $node.Source -p ')[1].split(') 2>$null')[0];
  assert.equal(expression, '"process.versions.node.split(\'.\')[0]"');
  const major = execFileSync(process.execPath, ['-p', JSON.parse(expression)], { encoding: 'utf8', timeout: 5000 });
  assert.equal(major.trim(), process.versions.node.split('.')[0]);
});

test('编辑会技能在推进顺序中要求先询问实践依赖，并区分证据与非亲测两条路径', () => {
  const skill = read('skills/editorial-room-chat/SKILL.md');
  const order = skill.split('## 推进顺序')[1].split('\n## ')[0];
  assert.ok(order.includes('实践确认必须明确提问'));
  assert.ok(order.includes('依赖则要求可验证经历或证据'));
  assert.ok(order.includes('不依赖则禁止第一人称亲测口吻'));
});
