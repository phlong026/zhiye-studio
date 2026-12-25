import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const origin = 'chrome-extension://test/';
const host = fileURLToPath(new URL('../feishu-mac/host.mjs', import.meta.url));
const folder = 'folderDemo123';
const profile = {
  appId: 'app1',
  userOpenId: 'demo',
  userName: '样例',
  brand: 'feishu',
  identity: 'user',
  tokenStatus: 'valid',
  scope:
    'docx:document:create docx:document:readonly docx:document:write_only docs:document.media:upload offline_access',
};
const note = {
  url: 'https://x.com/test/status/12345',
  blocks: [
    { type: 'image', src: 'https://pbs.twimg.com/media/abc.jpg' },
    { type: 'p', runs: [{ text: '正文' }] },
  ],
};
const fake = `#!/usr/bin/env node
const args = process.argv.slice(2);
const print = o => console.log(JSON.stringify(o));
if(args[1]==='status') print(JSON.parse(process.env.MOCK_PROFILE));
else if(args[1]==='login'){
  print({event:'device_authorization',verification_uri_complete:process.env.MOCK_LOGIN,device_code:'do-not-return'});
  print({event:'authorization_complete'});
} else if (args[1]==='+media-insert') print({ok:true});
else if (args[2]==='/open-apis/docx/v1/documents') print({code:0,data:{document:{document_id:'testDoc123'}}});
else if(args[2]?.endsWith('/children')) print({code:0, data:{children:[]}});
else process.exit(3);`;

function frame(message) {
  const data = Buffer.from(JSON.stringify(message));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(data.length);
  return Buffer.concat([head, data]);
}
async function call(t, request, { sender = origin, login = 'https://accounts.feishu.cn/device', user = profile } = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'zy-test-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const cli = join(cwd, 'fake-lark');
  await writeFile(cli, fake, { mode: 0o700 });
  const child = spawn(process.execPath, [host, sender], {
    cwd,
    timeout: 8000,
    env: {
      PATH: process.env.PATH,
      ZHIYE_ORIGIN: origin,
      ZHIYE_LARK_CLI: cli,
      MOCK_PROFILE: JSON.stringify(user),
      MOCK_LOGIN: login,
    },
  });
  const frames = [],
    errors = [];
  let buffer = Buffer.alloc(0);
  child.stderr.on('data', (b) => errors.push(b));
  child.stdout.on('data', (bytes) => {
    buffer = Buffer.concat([buffer, bytes]);
    while (buffer.length >= 4 && buffer.length >= buffer.readUInt32LE() + 4) {
      const end = 4 + buffer.readUInt32LE();
      const msg = JSON.parse(buffer.subarray(4, end));
      frames.push(msg);
      buffer = buffer.subarray(end);
      if (msg.kind === 'image') child.stdin.write(frame({ kind: 'photo', media: { ext: 'png', data: 'iVBORw==' } }));
    }
  });
  const data = frame(request);
  child.stdin.write(data.subarray(0, 2));
  child.stdin.write(data.subarray(2));
  const code = await new Promise((resolve) => child.once('close', resolve));
  assert.equal(code, sender === origin ? 0 : 1, Buffer.concat(errors).toString().slice(0, 200));
  assert.equal(buffer.length, 0);
  return frames;
}

test('本地助手严格校验插件来源、飞书账号和登录状态，拒绝任意指令', async (t) => {
  assert.deepEqual(await call(t, { kind: 'status' }, { sender: 'chrome-extension://other/' }), []);
  const [status] = await call(t, { kind: 'status' });
  assert.equal(status.name, '样例');
  assert(status.account);
  assert(!JSON.stringify(status).includes('demo'));
  const [wrong] = await call(t, { kind: 'save', account: 'other', folder, note });
  assert.equal(wrong.kind, 'error');
  assert.match(wrong.message, /账号/);
  const [expired] = await call(
    t,
    { kind: 'save', account: status.account, folder, note },
    { user: { ...profile, identity: 'bot', tokenStatus: 'expired' } }
  );
  assert.equal(expired.settings, true);
  const [bad] = await call(t, { kind: 'exec', args: ['api'] });
  assert.equal(bad.kind, 'error');
});

test('本地助手只转发飞书授权 URL，不暴露设备码，拒绝相似域名', async (t) => {
  const rows = await call(t, { kind: 'login' });
  assert.equal(rows[0].kind, 'authorize');
  assert.equal(rows.at(-1).kind, 'done');
  assert(!JSON.stringify(rows).includes('do-not-return'));
  const bad = await call(t, { kind: 'login' }, { login: 'https://accounts.feishu.cn.invalid/example' });
  assert.equal(bad[0].kind, 'error');
  assert(!JSON.stringify(bad).includes('.invalid'));
});

test('长连接中传递图片，进度和成功消息带真实返回的文档 ID', async (t) => {
  const [status] = await call(t, { kind: 'status' });
  const rows = await call(t, { kind: 'save', folder, account: status.account, note });
  assert.deepEqual(
    rows.map((r) => r.kind),
    ['progress', 'progress', 'image', 'done']
  );
  assert.equal(rows.at(-1).url, 'https://www.feishu.cn/docx/testDoc123');
  assert.equal(rows.at(-1).missing, 0);
});

test('文档授权返回失败时保留错误状态，无法把任意网址转换为飞书授权页', async (t) => {
  for (const login of [
    'http://accounts.feishu.cn/device',
    'https://a@accounts.feishu.cn/device',
    'https://evil.invalid/',
  ]) {
    const [row] = await call(t, { kind: 'login' }, { login });
    assert.equal(row.kind, 'error');
  }
});

test('只登录有文档权限且未过期的个人，不能跨账户写入或借用机器人身份', async (t) => {
  for (const user of [
    { ...profile, tokenStatus: 'expired' },
    { ...profile, brand: 'lark' },
    { ...profile, identity: 'bot' },
    { ...profile, scope: 'docs:document.media:upload' },
  ]) {
    const [result] = await call(t, { kind: 'status' }, { user });
    assert(!result.account);
  }
});
