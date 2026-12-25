import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const onMac = { skip: process.platform !== 'darwin' };
const name = 'cn.zhiye.feishu';
const key = 'MCowBQYDK2VwAyEAa1N+YqGwfBLNLtM1X9e5en67KA93eBJqUahiQ+vsJZo=';
const origin = 'chrome-extension://ndlkhibcfnmagmoainplfncmfklcfgkh/';
const read = (path) => readFileSync(path, 'utf8');
const helpOnly =
  '#!/bin/sh\ncase "$*" in *--help) echo "--scope --json --as --data --params --file --doc" ;; *) exit 93 ;; esac\n';
function put(path, value, mode = 0o600) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value, { mode });
}

function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "知页 test ' $-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const support = join(home, 'Library/Application Support');
  const installed = join(support, 'ZhiyeFeishu');
  const browser = (dir) => join(support, dir, 'NativeMessagingHosts', name + '.json');
  const src = join(home, 'source/feishu-mac');
  const notes = join(home, 'source/x-notes');
  const bin = join(home, '.nvm/versions/node/v24.1.0/bin');
  const node = join(bin, 'node');
  const cli = join(bin, '../lib/node_modules/@larksuite/cli/bin/lark-cli');
  const command = join(src, '安装飞书助手.command');
  mkdirSync(src, { recursive: true });
  mkdirSync(bin, { recursive: true });
  // A symlink would leave process.execPath pointing at the developer's real npm installation.
  copyFileSync(process.execPath, node, constants.COPYFILE_FICLONE);
  for (const file of ['安装飞书助手.command', 'install.mjs', 'duplicates.mjs']) {
    copyFileSync(new URL('../feishu-mac/' + file, import.meta.url), join(src, file));
  }
  put(
    join(src, 'host.mjs'),
    `import { value } from './save.mjs';
    console.log(JSON.stringify([process.execPath, process.env.ZHIYE_LARK_CLI,
      process.env.ZHIYE_ORIGIN, ...process.argv.slice(2), value]));`
  );
  put(join(src, 'save.mjs'), "export { value } from '../x-notes/layout.js';");
  put(join(src, 'private.mjs'), 'do not copy');
  put(join(notes, 'manifest.json'), JSON.stringify({ key }));
  for (const file of ['shared.js', 'layout.js', 'feishu-blocks.js', 'feishu-folder.js']) {
    put(join(notes, file), 'export const value = 1;');
  }
  put(join(bin, 'lark-cli'), '#!/bin/sh\nexit 92\n', 0o700);
  put(cli, helpOnly, 0o700);
  const env = { HOME: home, PATH: '/usr/bin:/bin' };
  const run = (...args) => spawnSync(node, [join(src, 'install.mjs'), ...args], { env, encoding: 'utf8' });
  return { support, installed, browser, bin, node, cli, env, command, run, notes };
}

test('双击安装在 GUI PATH 下找到 nvm，仅注册现有浏览器，重装可更新并保留无关文件', onMac, (t) => {
  const { support, installed, browser, node, cli, env, command, run, notes } = fixture(t);
  for (const dir of ['Google/Chrome', 'Microsoft Edge']) mkdirSync(join(support, dir), { recursive: true });
  const result = spawnSync(command, [], { env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  const file = browser('Google/Chrome');
  const host = JSON.parse(read(file));
  assert.equal(host.name, name);
  assert.equal(host.type, 'stdio');
  assert.deepEqual(host.allowed_origins, [origin]);
  assert.equal(read(browser('Microsoft Edge')), read(file));
  assert(!existsSync(join(support, 'Chromium')));
  assert(host.path.startsWith(installed + '/'));
  for (const path of [installed, file, host.path, join(installed, 'feishu-mac/host.mjs')]) {
    assert.equal(statSync(path).mode & 0o077, 0);
  }
  assert.deepEqual(readdirSync(join(installed, 'feishu-mac')).sort(), ['duplicates.mjs', 'host.mjs', 'save.mjs']);
  assert.deepEqual(readdirSync(join(installed, 'x-notes')).sort(), [
    'feishu-blocks.js',
    'feishu-folder.js',
    'layout.js',
    'shared.js',
  ]);
  assert.equal(JSON.parse(read(join(installed, 'package.json'))).type, 'module');
  const launch = spawnSync(host.path, [origin], { env, encoding: 'utf8' });
  assert.equal(launch.status, 0, launch.stderr);
  assert.deepEqual(JSON.parse(launch.stdout), [node, cli, origin, origin, 1]);
  mkdirSync(join(support, 'Chromium'));
  put(join(notes, 'layout.js'), 'export const value = 2;');
  assert.equal(run().status, 0);
  assert.equal(read(browser('Chromium')), read(file));
  assert.equal(read(join(installed, 'x-notes/layout.js')), 'export const value = 2;');
  put(join(installed, 'notes.txt'), 'keep');
  put(browser('Microsoft Edge'), 'replaced by another app');
  assert.notEqual(run().status, 0);
  rmSync(cli);
  rmSync(join(dirname(node), 'lark-cli'));
  assert.equal(run('--uninstall').status, 0);
  assert.equal(run('--uninstall').status, 0);
  assert(!existsSync(file) && !existsSync(browser('Chromium')) && !existsSync(host.path));
  assert.equal(read(browser('Microsoft Edge')), 'replaced by another app');
  assert.deepEqual(readdirSync(installed), ['notes.txt']);
});

test('安装前检查同名冲突和目录符号链接，不覆盖或误删他人文件', onMac, (t) => {
  const { support, browser, installed, run } = fixture(t);
  const file = browser('Google/Chrome');
  put(file, 'existing registration');
  assert.notEqual(run().status, 0);
  assert.equal(run('--uninstall').status, 0);
  assert.equal(read(file), 'existing registration');
  assert(!existsSync(installed));
  rmSync(file);
  put(join(installed, 'feishu-mac/host.mjs'), 'existing host');
  assert.notEqual(run().status, 0);
  assert.equal(run('--uninstall').status, 0);
  assert.equal(read(join(installed, 'feishu-mac/host.mjs')), 'existing host');
  assert(!existsSync(file));
  rmSync(installed, { recursive: true });
  symlinkSync(dirname(file), installed);
  assert.notEqual(run().status, 0);
  assert.deepEqual(readdirSync(dirname(file)), []);
  assert(existsSync(join(support, 'Google/Chrome')));
});

test('缺少浏览器目录、有效公钥或 CLI 时停止，卸载不依赖源文件和授权', onMac, (t) => {
  const { support, installed, run, bin, cli, notes, browser } = fixture(t);
  assert.notEqual(run().status, 0);
  mkdirSync(join(support, 'Chromium'), { recursive: true });
  put(join(notes, 'manifest.json'), '{}');
  assert.notEqual(run().status, 0);
  put(join(notes, 'manifest.json'), JSON.stringify({ key }));
  rmSync(cli);
  rmSync(join(bin, 'lark-cli'));
  assert.notEqual(run().status, 0);
  assert(!existsSync(installed));
  assert(!existsSync(browser('Chromium')));
  put(join(bin, 'lark-cli'), helpOnly, 0o700);
  assert.equal(run().status, 0);
  rmSync(notes, { recursive: true });
  assert.equal(run('--uninstall').status, 0);
  assert(!existsSync(installed));
});

test('某浏览器目录无法写入时不留下失去归属的安装，恢复权限后可重试', onMac, (t) => {
  if (process.getuid() === 0) return t.skip('root 不受普通用户目录权限限制');
  const { run, browser } = fixture(t);
  const dir = dirname(browser('Chromium'));
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o500);
  try {
    assert.notEqual(run().status, 0);
  } finally {
    chmodSync(dir, 0o700);
  }
  const retry = run();
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(run('--uninstall').status, 0);
});

test('实际运行时文件可从安装目录独立加载，拒绝非本扩展来源', onMac, (t) => {
  const { support, browser, run, notes, env } = fixture(t);
  mkdirSync(join(support, 'Chromium'), { recursive: true });
  for (const file of [
    'feishu-mac/host.mjs',
    'feishu-mac/save.mjs',
    'feishu-mac/duplicates.mjs',
    'x-notes/manifest.json',
    'x-notes/shared.js',
    'x-notes/layout.js',
    'x-notes/feishu-blocks.js',
    'x-notes/feishu-folder.js',
  ]) {
    copyFileSync(new URL('../' + file, import.meta.url), join(notes, '..', file));
  }
  assert.equal(run().status, 0);
  const host = JSON.parse(read(browser('Chromium')));
  assert.deepEqual(host.allowed_origins, ['chrome-extension://naolabkgjmjbalinakoondphahilmlah/']);
  rmSync(dirname(notes), { recursive: true });
  const input = Buffer.from([2, 0, 0, 0, 123, 125]); // Frame containing {}. No login, status or save action.
  const valid = spawnSync(host.path, host.allowed_origins, { env, input, timeout: 5000 });
  assert.equal(valid.status, 0, valid.stderr.toString());
  assert.equal(JSON.parse(valid.stdout.subarray(4)).kind, 'error');
  assert.equal(spawnSync(host.path, [origin], { env, input, timeout: 5000 }).status, 1);
});

test('安装前确认 CLI 支持个人登录和原图 multipart 上传，缺能力时不注册', onMac, (t) => {
  const { run, cli, browser } = fixture(t);
  const file = browser('Google/Chrome');
  mkdirSync(dirname(file), { recursive: true });
  put(cli, '#!/bin/sh\necho old-version\n', 0o700);
  const result = run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /CLI/);
  assert(!existsSync(file));
  put(
    cli,
    '#!/bin/sh\ncase "$*" in *--help) echo "--scope --json --as --data --params" ;; *) exit 93 ;; esac\n',
    0o700
  );
  const missingFile = run();
  assert.notEqual(missingFile.status, 0);
  assert.match(missingFile.stderr, /CLI/);
  assert(!existsSync(file));
});
