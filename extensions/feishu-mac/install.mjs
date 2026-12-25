import { createHash, createPublicKey, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join } from 'node:path';

const name = 'cn.zhiye.feishu';
const support = join(homedir(), 'Library/Application Support');
const root = join(support, 'ZhiyeFeishu');
const receipt = join(root, '.installed.json');
const launcher = join(root, 'launch');
const modules = [
  'feishu-mac/host.mjs',
  'feishu-mac/save.mjs',
  'feishu-mac/duplicates.mjs',
  'x-notes/shared.js',
  'x-notes/layout.js',
  'x-notes/feishu-blocks.js',
  'x-notes/feishu-folder.js',
];
const runtime = modules.map((file) => join(root, file));
const pkg = join(root, 'package.json');
const digest = (data) => createHash('sha256').update(data).digest('hex');
const inspect = (path) => lstatSync(path, { throwIfNoEntry: false });
const quote = (text) => "'" + text.replaceAll("'", "'\\''") + "'";

function directory(path) {
  const stat = inspect(path);
  if (stat && !stat.isDirectory()) throw new Error('目录不可用或是符号链接，请检查 ' + path);
  return !!stat;
}

function registrations() {
  const browsers = ['Google/Chrome', 'Chromium', 'Microsoft Edge'];
  directory(join(support, 'Google'));
  return browsers
    .map((browser) => join(support, browser))
    .filter(directory)
    .map((profile) => {
      const folder = join(profile, 'NativeMessagingHosts');
      directory(folder);
      return join(folder, name + '.json');
    });
}

function findCli() {
  const dirs = [dirname(process.execPath), ...(process.env.PATH || '').split(delimiter)];
  for (const dir of new Set(dirs.filter(isAbsolute))) {
    // The legacy npm entry point is a JS shim. Native messaging has a minimal PATH.
    for (const file of ['../lib/node_modules/@larksuite/cli/bin/lark-cli', 'lark-cli']) {
      const path = join(dir, file);
      if (!statSync(path, { throwIfNoEntry: false })?.isFile()) continue;
      try {
        accessSync(path, constants.X_OK);
        return path;
      } catch (error) {
        if (error.code !== 'EACCES') throw error;
      }
    }
  }
  throw new Error('找不到可执行的 lark-cli，请先安装飞书 CLI。');
}

function extensionOrigin() {
  const { key } = JSON.parse(readFileSync(new URL('../x-notes/manifest.json', import.meta.url), 'utf8'));
  if (!key || typeof key !== 'string') throw new Error('扩展缺少公钥，请使用完整的知页扩展包。');
  const der = Buffer.from(key, 'base64');
  createPublicKey({ key: der, format: 'der', type: 'spki' });
  const id = Array.from(digest(der).slice(0, 32), (hex) => 'abcdefghijklmnop'[parseInt(hex, 16)]).join('');
  return 'chrome-extension://' + id + '/';
}

function payload(hosts) {
  const cli = findCli();
  const origin = extensionOrigin();
  for (const [command, flags] of [
    [['api'], ['--data', '--params', '--as']],
    [
      ['auth', 'login'],
      ['--json', '--scope'],
    ],
    [
      ['docs', '+media-insert'],
      ['--file', '--doc', '--as'],
    ],
  ]) {
    const result = spawnSync(cli, [...command, '--help'], { encoding: 'utf8', timeout: 5000 });
    if (result.status !== 0 || flags.some((flag) => !result.stdout.includes(flag))) {
      throw new Error('当前飞书 CLI 不支持 ' + command.join(' ') + ' 所需的参数。请检查 lark-cli 版本。');
    }
  }
  const files = new Map(modules.map((file, i) => [runtime[i], readFileSync(join(import.meta.dirname, '..', file))]));
  files.set(pkg, '{"type":"module"}\n');
  files.set(
    launcher,
    [
      '#!/bin/sh',
      'export ZHIYE_LARK_CLI=' + quote(cli),
      'export ZHIYE_ORIGIN=' + quote(origin),
      'export PATH=' + quote(dirname(process.execPath)) + ':/usr/bin:/bin:/usr/sbin:/sbin',
      'exec ' + quote(process.execPath) + ' ' + quote(join(root, 'feishu-mac/host.mjs')) + ' "$@"',
      '',
    ].join('\n')
  );
  const manifest = { name, description: '知页 · 飞书助手', type: 'stdio', path: launcher, allowed_origins: [origin] };
  for (const file of hosts) files.set(file, JSON.stringify(manifest, null, 2) + '\n');
  return files;
}

function ownedFiles() {
  const stat = inspect(receipt);
  if (!stat) return {};
  if (stat.isFile()) {
    const record = JSON.parse(readFileSync(receipt, 'utf8'));
    if (record.name === name && record.files) return record.files;
  }
  throw new Error('无法确认安装记录的归属，请检查 ' + receipt);
}

function owned(file, files) {
  return files[file] && inspect(file)?.isFile() && files[file] === digest(readFileSync(file));
}

function uninstall(hosts, files) {
  if (!inspect(receipt)) return;
  // Never use the receipt itself as a list of paths to delete.
  for (const file of [...hosts, launcher, pkg, ...runtime]) {
    if (owned(file, files)) unlinkSync(file);
    else if (files[file] && inspect(file)) console.warn('已保留改动过的文件 ' + file);
  }
  unlinkSync(receipt);
  for (const dir of [join(root, 'feishu-mac'), join(root, 'x-notes'), root]) {
    if (directory(dir) && !readdirSync(dir).length) rmdirSync(dir);
  }
}

function write(file, data, replace) {
  const mode = file === launcher ? 0o700 : 0o600;
  if (!replace) return writeFileSync(file, data, { flag: 'wx', mode });
  const temp = file + '.' + randomUUID();
  writeFileSync(temp, data, { flag: 'wx', mode });
  try {
    renameSync(temp, file);
  } finally {
    if (inspect(temp)) unlinkSync(temp);
  }
}

function main() {
  if (process.platform !== 'darwin') throw new Error('此助手只支持 macOS。');
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) throw new Error('需要 Node.js 22.13 或更高版本。');
  if (process.argv.length > 3 || (process.argv.length === 3 && process.argv[2] !== '--uninstall')) {
    throw new Error('用法  node install.mjs [--uninstall]');
  }
  process.umask(0o077);
  for (const path of [dirname(support), support, root, join(root, 'feishu-mac'), join(root, 'x-notes')])
    directory(path);
  const hosts = registrations();
  const files = ownedFiles();
  if (process.argv[2] === '--uninstall') {
    uninstall(hosts, files);
    console.log('知页飞书助手已卸载。');
    return;
  }
  if (!hosts.length) throw new Error('请先打开一次 Chrome、Chromium 或 Edge，再安装助手。');
  const outputs = payload(hosts);
  const replace = new Set(Array.from(outputs.keys()).filter(inspect));
  for (const file of replace) {
    if (!owned(file, files)) throw new Error('已有同名文件，未覆盖 ' + file);
  }
  for (const dir of new Set([root, ...Array.from(outputs.keys(), dirname)])) {
    if (!directory(dir)) mkdirSync(dir, { mode: 0o700 });
    accessSync(dir, constants.W_OK | constants.X_OK);
  }
  const hasReceipt = !!inspect(receipt);
  try {
    for (const [file, data] of outputs) {
      write(file, data, replace.has(file));
      files[file] = digest(data);
    }
  } finally {
    // Keep successfully copied files identifiable even if a later registration fails.
    write(receipt, JSON.stringify({ name, files }, null, 2) + '\n', hasReceipt);
  }
  console.log('已安装知页飞书助手。请在浏览器中重新加载「知页 · X 笔记」。');
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
