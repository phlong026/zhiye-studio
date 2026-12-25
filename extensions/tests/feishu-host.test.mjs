import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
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
    'docx:document:create docx:document:readonly docx:document:write_only docs:document.media:upload offline_access space:document:retrieve',
};
const note = {
  url: 'https://x.com/test/status/12345',
  blocks: [
    { type: 'image', src: 'https://pbs.twimg.com/media/abc.jpg' },
    { type: 'p', runs: [{ text: '正文' }] },
  ],
};
const videoBytes = Buffer.from([
  0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
  0, 0, 0, 0, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x32,
]).toString('base64');
const fake = `#!/usr/bin/env node
const args = process.argv.slice(2);
const print = o => console.log(JSON.stringify(o));
if (process.env.CHECK_PROXY !== undefined) {
  const expected = args[0] === 'auth' ? process.env.AUTH_PROXY : process.env.CHECK_PROXY;
  if ((process.env.HTTPS_PROXY || '') !== expected) process.exit(42);
}
if(args[1]==='status') print(JSON.parse(process.env.MOCK_PROFILE));
else if(args[1]==='login'){
  const scopes = args[args.indexOf('--scope') + 1].split(' ');
  if (!['space:document:retrieve', 'space:document:delete'].every(s => scopes.includes(s))) process.exit(42);
  print({event:'device_authorization',verification_uri_complete:process.env.MOCK_LOGIN,device_code:'do-not-return'});
  print({event:'authorization_complete'});
} else if (args[0]==='api' && args[2]==='/open-apis/drive/v1/medias/upload_all')
  print({ok:true,data:{file_token:'imageTok123'}});
else if (args[0]==='api' && args[1]==='POST' && args[2]==='/open-apis/docx/v1/documents')
  print({ok:true,data:{document:{document_id:'testDoc123'}}});
else if (args[0]==='api' && args[1]==='POST' && args[2]?.endsWith('/children')) {
  const body = JSON.parse(args[args.indexOf('--data') + 1]);
  print({ok:true,data:{children:body.children.map((child,i)=>child.block_type===23
    ? {block_id:'view' + i,block_type:33,children:['file' + i],view:{view_type:1}}
    : {...child,block_id:'block' + i})}});
} else if (args[0]==='api' && args[1]==='PATCH' && args[2]?.endsWith('/batch_update')) print({ok:true,data:{}});
else if (args[0]==='api' && args[1]==='DELETE') print({ok:true,data:{}});
else if (args[0]==='api' && args[1]==='GET' && args[2]==='/open-apis/drive/v1/files')
  print({ok:true,data:{files:[],has_more:false}});
else process.exit(3);`;

function frame(message) {
  const data = Buffer.from(JSON.stringify(message));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(data.length);
  return Buffer.concat([head, data]);
}
async function call(
  t,
  request,
  { sender = origin, login = 'https://accounts.feishu.cn/device', user = profile, route, accessCheck } = {}
) {
  const cwd = await mkdtemp(join(tmpdir(), 'zy-test-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const cli = join(cwd, 'fake-lark');
  await writeFile(cli, fake, { mode: 0o700 });
  const preload = join(cwd, 'mock-network.mjs');
  if (route) {
    // Execute only the bundled lookup against a simulated macOS proxy decision.
    await writeFile(
      preload,
      `
      import cp from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      import { runInNewContext } from 'node:vm';
      const original = cp.execFile;
      cp.execFile = (file, args, opts, done) => {
        if (file !== '/usr/bin/osascript') return original(file, args, opts, done);
        if (opts.timeout > 2000 || !opts.timeout) throw new Error('missing timeout');
        const decision = JSON.parse(process.env.MOCK_NETWORK);
        if (!decision) return done(new Error('lookup failed'), '');
        const ObjC = { import() {}, deepUnwrap: v => v, castRefToObject: v => v };
        const $ = {
          CFNetworkCopySystemProxySettings: () => ({}), NSURL: { URLWithString: s => s },
          CFNetworkCopyProxiesForURL: url => url === 'https://open.feishu.cn' ? [decision] : [],
        };
        done(null, String(runInNewContext(args.at(-1), { ObjC, $ })));
      };
      syncBuiltinESMExports();
    `
    );
  }
  const entry = accessCheck ? join(cwd, 'host.mjs') : host;
  if (accessCheck) {
    await copyFile(host, entry);
    await writeFile(
      join(cwd, 'save.mjs'),
      `
      import assert from 'node:assert/strict';
      export class SaveError extends Error {}
      export function saveNote(...args) {
        assert.deepEqual(args[5], ${JSON.stringify(accessCheck)});
        return { checked: true };
      }
    `
    );
  }
  const child = spawn(process.execPath, [...(route ? ['--import', preload] : []), entry, sender], {
    cwd,
    timeout: 8000,
    env: {
      PATH: process.env.PATH,
      ZHIYE_ORIGIN: origin,
      ZHIYE_LARK_CLI: cli,
      MOCK_PROFILE: JSON.stringify(user),
      MOCK_LOGIN: login,
      ...(route
        ? {
            ...route.env,
            MOCK_NETWORK: JSON.stringify(route.decision),
            CHECK_PROXY: route.expected,
            AUTH_PROXY: route.env?.HTTPS_PROXY || '',
          }
        : { NO_PROXY: '*' }),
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
      if (msg.kind === 'video') child.stdin.write(frame({ kind: 'video', media: { ext: 'mp4', data: videoBytes } }));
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

test('去重权限和所有者只来自本机登录信息，原有账号仍可使用且不暴露用户 ID', async (t) => {
  for (const [extra, canList, canDelete] of [
    ['', false, false],
    ['space:document:retrieve', true, false],
    ['drive:drive:readonly', true, false],
    ['space:document:delete', false, true],
    ['space:document:retrieve space:document:delete', true, true],
    ['drive:drive', true, true],
  ]) {
    const user = { ...profile, scope: profile.scope.replace('space:document:retrieve', extra) };
    const [status] = await call(t, { kind: 'status' }, { user });
    assert(status.account);
    assert(!JSON.stringify(status).includes(user.userOpenId));
    const [result] = await call(
      t,
      {
        kind: 'save',
        account: status.account,
        folder,
        note,
        canList: true,
        canDelete: true,
        owner: 'wrong',
      },
      { user, accessCheck: { owner: user.userOpenId, canList, canDelete } }
    );
    assert.equal(result.checked, true, extra);
  }
});

test(
  '仅本次飞书写入跟随系统给飞书指定的本机 HTTPS 代理，保留显式设置，失败时沿用原环境',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const [status] = await call(t, { kind: 'status' });
    const local = {
      kCFProxyTypeKey: 'kCFProxyTypeHTTPS',
      kCFProxyHostNameKey: '127.0.0.1',
      kCFProxyPortNumberKey: 8765,
    };
    for (const route of [
      { decision: local, expected: 'http://127.0.0.1:8765' },
      { decision: local, env: { HTTPS_PROXY: 'http://localhost:3456' }, expected: 'http://localhost:3456' },
      { decision: local, env: { no_proxy: 'open.feishu.cn' }, expected: '' },
      { decision: { ...local, kCFProxyHostNameKey: 'outside.invalid' }, expected: '' },
      { decision: { ...local, kCFProxyTypeKey: 'kCFProxyTypeAutoConfigurationURL' }, expected: '' },
      { decision: { ...local, kCFProxyUsernameKey: 'test' }, expected: '' },
      { decision: { ...local, kCFProxyPortNumberKey: 65536 }, expected: '' },
      { decision: null, expected: '' },
    ]) {
      const rows = await call(t, { kind: 'save', folder, account: status.account, note }, { route });
      assert.equal(rows.at(-1).kind, 'done', JSON.stringify(route));
      assert.equal(rows.at(-1).missing, 0);
    }
  }
);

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

test('兼容新版 CLI 的 identities.user 状态，旧格式账号校验保持一致', async (t) => {
  const nested = {
    appId: profile.appId,
    brand: 'feishu',
    identity: 'user',
    identities: {
      user: {
        status: 'ready',
        available: true,
        openId: profile.userOpenId,
        userName: profile.userName,
        tokenStatus: 'valid',
        scope: profile.scope,
      },
    },
  };
  const [oldStatus] = await call(t, { kind: 'status' });
  const [newStatus] = await call(t, { kind: 'status' }, { user: nested });
  assert.equal(newStatus.account, oldStatus.account);
  assert.equal(newStatus.name, '样例');
  assert(!JSON.stringify(newStatus).includes(profile.userOpenId));
  const [saved] = await call(t, {
    kind: 'save',
    account: newStatus.account,
    folder,
    note,
  }, { user: nested, accessCheck: { owner: profile.userOpenId, canList: true, canDelete: false } });
  assert.equal(saved.checked, true);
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
  assert(rows.some((r) => r.kind === 'progress' && r.url === 'https://www.feishu.cn/docx/testDoc123'));
  assert.deepEqual(
    rows.filter((r) => r.kind !== 'progress').map((r) => r.kind),
    ['image', 'done']
  );
  assert.equal(rows.at(-1).url, 'https://www.feishu.cn/docx/testDoc123');
  assert.equal(rows.at(-1).missing, 0);
});

test('长连接按文件块传输原视频并完成绑定，不把视频地址传给飞书 CLI', async (t) => {
  const [status] = await call(t, { kind: 'status' });
  const videoNote = {
    url: 'https://x.com/test/status/54321',
    title: '视频帖子',
    videos: 1,
    blocks: [
      {
        type: 'video',
        index: 1,
        options: [
          {
            url: 'https://video.twimg.com/ext_tw_video/54321/pu/vid/avc1/1280x720/clip.mp4',
            width: 1280,
            height: 720,
          },
        ],
      },
      { type: 'p', runs: [{ text: '视频之后的文字' }] },
    ],
  };
  const rows = await call(t, {
    kind: 'save',
    folder,
    account: status.account,
    note: videoNote,
  });
  assert.deepEqual(
    rows.filter((row) => row.kind !== 'progress').map((row) => row.kind),
    ['video', 'done']
  );
  assert.equal(rows.at(-1).missing, 0);
  assert.equal(rows.at(-1).url, 'https://www.feishu.cn/docx/testDoc123');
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
