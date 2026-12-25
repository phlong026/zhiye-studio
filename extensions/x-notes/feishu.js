import { fetchAsset } from './archive.js';
import { feishuFolder } from './feishu-folder.js';

const host = 'cn.zhiye.feishu';
export const jobKey = (config, note) => 'feishu:' + config.account + ':' + config.folder + ':' + note.id;
export const docLink = (url) => (/^https:\/\/www\.feishu\.cn\/docx\/[A-Za-z0-9]+$/.test(url) ? url : '');

async function photo(src, signal) {
  for (const url of new Set([Zhiye.original(src), src])) {
    try {
      const { data, ext } = await fetchAsset(url, false, signal, 20 * 1024 * 1024, () => {});
      const bytes = new Uint8Array(await data.arrayBuffer());
      let encoded = '';
      // All but the final chunk must be a multiple of 3 to avoid Base64 padding.
      for (let i = 0; i < bytes.length; i += 24576) {
        encoded += btoa(String.fromCharCode(...bytes.subarray(i, i + 24576)));
      }
      return { data: encoded, ext };
    } catch {
      signal.throwIfAborted();
    } // Try the preview image before retaining its link.
  }
  return null;
}

// Only extension pages and the service worker can open native ports.
export function assistant(request, progress = () => {}) {
  return new Promise((resolve) => {
    let port,
      timer,
      url = '',
      stopped = false;
    const controller = new AbortController();
    const images = request.note?.blocks.filter((b) => b.type === 'image') || [];
    function finish(result) {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      controller.abort();
      port?.disconnect();
      resolve(result);
    }
    function fail() {
      finish({
        kind: 'error',
        url,
        message: url
          ? '连接中断，请打开文档检查已保存的内容。'
          : '未连接到飞书助手。请先在 Mac 上运行安装包内的「安装飞书助手.command」。',
      });
    }
    function resetTimer() {
      clearTimeout(timer);
      timer = setTimeout(fail, request.kind === 'login' ? 250000 : 130000);
    }
    try {
      port = chrome.runtime.connectNative(host);
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        fail();
      });
      port.onMessage.addListener(async (msg) => {
        if (stopped) return;
        resetTimer();
        try {
          if (msg.kind === 'authorize' && request.kind === 'login') {
            const auth = new URL(msg.url);
            if (
              !['https://accounts.feishu.cn', 'https://open.feishu.cn', 'https://passport.feishu.cn'].includes(
                auth.origin
              ) ||
              auth.username ||
              auth.password
            )
              return fail();
            await chrome.tabs.create({ url: auth.href });
          } else if (msg.kind === 'image' && request.kind === 'save') {
            const src = images[msg.index]?.src;
            if (!src) return fail();
            const media = await photo(src, controller.signal);
            if (!stopped) port.postMessage({ kind: 'photo', media });
          } else if (msg.kind === 'progress') {
            url = docLink(msg.url) || url;
            progress({ kind: 'progress', message: msg.message, url });
          } else if (msg.kind === 'done' || msg.kind === 'error') {
            if (request.kind !== 'save') return finish(msg);
            const link = docLink(msg.url) || url;
            if (msg.kind === 'done' && !link) return fail();
            finish({
              kind: msg.kind,
              url: link,
              message: msg.message || '',
              missing: msg.missing || 0,
              reused: !!msg.reused,
              resumed: !!msg.resumed,
              removed: msg.removed || 0,
              warning: msg.warning || '',
              settings: !!msg.settings,
            });
          } else fail();
        } catch {
          fail();
        }
      });
      resetTimer();
      port.postMessage(request);
    } catch {
      fail();
    }
  });
}

const active = new Map();
export function saveToFeishu({ note, config }) {
  if (
    !config?.account ||
    !config.folder ||
    feishuFolder(config.folder) !== config.folder ||
    !note?.id ||
    !Zhiye.xPage.test(note.url) ||
    !Array.isArray(note.blocks)
  ) {
    return Promise.resolve({ kind: 'error', message: '请重新读取原帖并确认飞书设置。' });
  }
  const key = jobKey(config, note);
  if (active.has(key)) return active.get(key);
  async function remember(state) {
    try {
      await chrome.storage.session.set({ [key]: state });
    } catch {
      // Cloud writes and browser session storage can succeed independently.
      state.warning = '浏览器无法记录本次状态，请保留文档链接。';
      console.warn('知页无法更新飞书任务状态');
      try {
        await chrome.storage.session.remove(key);
      } catch {
        console.warn('知页无法清除旧的飞书任务状态');
      }
    }
  }
  const task = (async () => {
    const prior = (await chrome.storage.session.get(key))[key];
    const previousUrl = docLink(prior?.url);
    await remember({ kind: 'progress', message: '正在连接飞书…', url: previousUrl });
    const result = await assistant(
      { kind: 'save', folder: config.folder, account: config.account, note, previousUrl },
      remember
    );
    await remember(result);
    return result;
  })().finally(() => active.delete(key));
  active.set(key, task);
  return task;
}
