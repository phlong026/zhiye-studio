// One native messaging connection per request. No listener, browser cookies or API secrets.
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { saveNote, SaveError } from './save.mjs';

const cli = process.env.ZHIYE_LARK_CLI;
if (!cli || !process.env.ZHIYE_ORIGIN || process.argv[2] !== process.env.ZHIYE_ORIGIN) process.exit(1);
const scopes = [
  'docx:document:create',
  'docx:document:readonly',
  'docx:document:write_only',
  'docs:document.media:upload',
];
const loginScopes = [...scopes, 'docs:document.media:download', 'space:document:retrieve', 'space:document:delete'];

// The Go CLI reads HTTPS_PROXY but not the Mac's per-URL routing rules.
// Ask CFNetwork once per save. Never return addresses, credentials or PAC scripts.
const macRoute = `
  ObjC.import("CFNetwork");
  const url = $.NSURL.URLWithString("https://open.feishu.cn");
  const proxies = $.CFNetworkCopyProxiesForURL(url, $.CFNetworkCopySystemProxySettings());
  const first = ObjC.deepUnwrap(ObjC.castRefToObject(proxies))[0];
  first && first.kCFProxyTypeKey === "kCFProxyTypeHTTPS" &&
    first.kCFProxyHostNameKey === "127.0.0.1" &&
    !("kCFProxyUsernameKey" in first) && !("kCFProxyPasswordKey" in first)
    ? first.kCFProxyPortNumberKey : 0;
`;

async function saveEnvironment() {
  if (
    process.platform !== 'darwin' ||
    Object.keys(process.env).some((key) =>
      ['https_proxy', 'http_proxy', 'all_proxy', 'no_proxy'].includes(key.toLowerCase())
    )
  )
    return process.env;
  const port = await new Promise((resolve) => {
    execFile(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', macRoute],
      { timeout: 1500, killSignal: 'SIGKILL', maxBuffer: 4096 },
      (error, out) => resolve(error ? 0 : Number(out))
    );
  });
  return Number.isInteger(port) && port > 0 && port <= 65535
    ? { ...process.env, HTTPS_PROXY: 'http://127.0.0.1:' + port }
    : process.env;
}

function send(message) {
  const body = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([header, body]));
}

async function* messages() {
  // Read the four-byte header and payload separately. Avoid recopying a large photo for every pipe chunk.
  let header = true,
    buffer = Buffer.alloc(4),
    used = 0;
  for await (const chunk of process.stdin) {
    let offset = 0;
    while (offset < chunk.length) {
      const copied = chunk.copy(buffer, used, offset);
      offset += copied;
      used += copied;
      if (used < buffer.length) continue;
      if (header) {
        const size = buffer.readUInt32LE();
        if (!size || size > 30 * 1024 * 1024) throw new Error('数据超过限制');
        buffer = Buffer.allocUnsafe(size);
      } else {
        const message = JSON.parse(buffer.toString());
        buffer = Buffer.alloc(4);
        yield message;
      }
      header = !header;
      used = 0;
    }
  }
}
const incoming = messages();
async function readImage(index, kind = 'image') {
  const video = kind === 'video';
  send({ kind: video ? 'video' : 'image', index });
  const { value } = await incoming.next();
  if (value?.kind !== (video ? 'video' : 'photo')) throw new Error(video ? '视频传输中断' : '图片传输中断');
  return value.media;
}

// Never forward raw CLI diagnostics. They may include request content or user identifiers.
function run(args, { cwd, env } = {}) {
  return new Promise((resolve) => {
    execFile(
      cli,
      args,
      { cwd, env, timeout: 90000, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024 },
      (error, out, err) => {
        try {
          const response = JSON.parse(out || err);
          if (!error) return resolve(response);
          resolve({ ok: false, code: response?.error?.code ?? response?.code, error: { type: response?.error?.type } });
        } catch {
          resolve({ ok: false });
        }
      }
    );
  });
}

async function status(access) {
  const result = await run(['auth', 'status']);
  const profile = result.data || result;
  if (!profile.appId || profile.brand !== 'feishu') return { setup: true };
  // lark-cli 1.0.101 moved the active user fields under identities.user.
  const nested = profile.identities?.user;
  const user = nested
    ? {
        ...nested,
        userOpenId: nested.openId,
        userName: nested.userName,
        tokenStatus: nested.tokenStatus,
        scope: nested.scope,
      }
    : profile;
  if (
    profile.identity !== 'user' ||
    !user.userOpenId ||
    user.available === false ||
    user.status === 'expired' ||
    user.tokenStatus === 'expired'
  )
    return {};
  const granted = new Set(String(user.scope || '').split(' '));
  if (
    scopes.some(
      (s) =>
        !granted.has(s) &&
        !(s.startsWith('docx:') && granted.has('docx:document')) &&
        !(s === 'docs:document.media:upload' && granted.has('docs:doc'))
    )
  )
    return { missingScope: true };
  const account = createHash('sha256')
    .update(profile.appId + ':' + user.userOpenId)
    .digest('hex');
  if (access) {
    access.owner = user.userOpenId;
    access.canList =
      granted.has('space:document:retrieve') || granted.has('drive:drive:readonly') || granted.has('drive:drive');
    access.canDelete = granted.has('space:document:delete') || granted.has('drive:drive');
  }
  return { account, name: user.userName || '已登录' };
}

async function login() {
  const child = spawn(cli, ['auth', 'login', '--json', '--scope', loginScopes.join(' ')], {
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 240000,
    killSignal: 'SIGKILL',
  });
  const finished = new Promise((resolve) => {
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });
  let opened = false;
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      if (!line.trim()) continue;
      const event = JSON.parse(line);
      if (event.event !== 'device_authorization' || opened) continue;
      const url = new URL(event.verification_uri_complete);
      if (
        !['https://accounts.feishu.cn', 'https://open.feishu.cn', 'https://passport.feishu.cn'].includes(url.origin) ||
        url.username ||
        url.password
      )
        return false;
      send({ kind: 'authorize', url: url.href });
      opened = true;
    }
    return opened && (await finished);
  } catch {
    return false;
  } finally {
    if (child.exitCode == null) child.kill();
  }
}

async function handle(request) {
  if (request?.kind === 'login' && !(await login())) {
    return { kind: 'error', message: '飞书授权未完成。请确认应用权限或重新登录。' };
  }
  if (request?.kind === 'login' || request?.kind === 'status') return { kind: 'done', ...(await status()) };
  if (request?.kind !== 'save') return { kind: 'error', message: '未知操作' };
  const access = {};
  const user = await status(access);
  if (!user.account || user.account !== request.account) {
    return {
      kind: 'error',
      settings: true,
      message: user.account ? '飞书账号已变更，请重新确认文件夹。' : '请在设置中重新连接飞书。',
    };
  }
  try {
    const env = await saveEnvironment();
    const invoke = (args, options) => run(args, { ...options, env });
    const report = (state) => send({ kind: 'progress', ...state });
    const result = await saveNote(request, invoke, readImage, report, undefined, access);
    return { kind: 'done', ...result };
  } catch (e) {
    if (e instanceof SaveError) return { kind: 'error', settings: !!e.settings, message: e.message };
    return {
      kind: 'error',
      url: e.url,
      message: e.url
        ? '内容可能不完整，请打开文档检查。'
        : '未确认保存成功，请检查原帖、网络和文件夹编辑权限，重试前先查看文件夹。',
    };
  }
}
try {
  send(await handle((await incoming.next()).value));
} catch {
  send({ kind: 'error', message: '飞书助手未完成请求，请重试。' });
} finally {
  process.stdin.destroy();
}
