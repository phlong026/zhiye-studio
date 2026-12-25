import { docLink, jobKey, saveToFeishu } from './feishu.js';
import { readFeishuConfig } from './feishu-settings.js';
import { normalize } from './layout.js';
import './shared.js';
import { publicVideos } from './public-video.js';

function postId(value) {
  try {
    return new URL(value).pathname.match(/\/(?:status(?:es)?|article)\/(\d+)/)?.[1] || '';
  } catch {
    return '';
  }
}

function inlinePage(sender) {
  if (!Number.isInteger(sender?.tab?.id)) return null;
  const page = String(sender?.url || '').split('#')[0];
  // Unlike chrome.tabs.query, MessageSender omits tab.url when the extension
  // has no tabs/host permission for X. sender.url still comes from our own
  // isolated content script; cross-check tab.url whenever Chrome supplies it.
  const tab = sender.tab.url ? String(sender.tab.url).split('#')[0] : page;
  if (!Zhiye.xPage.test(page) || !Zhiye.xPage.test(tab)) return null;
  if (sender.origin && sender.origin !== new URL(page).origin) return null;
  const id = postId(page);
  const tabId = postId(tab);
  if (id) return tabId === id ? { id, url: page } : null;
  // Home timeline and other X feed pages have no status ID in the URL.
  // The content script names the clicked top-level post in its message.
  if (tabId) return null;
  return { id: '', url: page };
}

function publicFeishuState(value) {
  if (!value || typeof value !== 'object') return null;
  const result = {
    kind: value.kind === 'progress' ? 'progress' : value.kind === 'done' ? 'done' : 'error',
  };
  for (const key of ['missing', 'removed']) {
    if (Number.isSafeInteger(value[key]) && value[key] > 0) result[key] = value[key];
  }
  for (const key of ['reused', 'resumed', 'settings']) {
    if (value[key]) result[key] = true;
  }
  for (const key of ['message', 'warning']) {
    if (typeof value[key] === 'string' && value[key]) result[key] = value[key].slice(0, 300);
  }
  const url = docLink(value.url);
  if (url) result.url = url;
  return result;
}

async function completeVideos(note) {
  if (
    !note?.videos ||
    !Array.isArray(note.blocks) ||
    note.blocks.every((block) => block.type !== 'video' || Zhiye.mp4(block.options?.[0]?.url))
  ) {
    return note;
  }
  const rows = await publicVideos(note.id);
  if (!rows.length) return note;
  return {
    ...note,
    blocks: note.blocks.map((block) => {
      if (block.type !== 'video' || Zhiye.mp4(block.options?.[0]?.url)) return block;
      const options = Zhiye.matchVideo(rows, block, note.videos);
      return options.length ? { ...block, options } : block;
    }),
  };
}

function openInlineSettings(sender) {
  const tab = Number.isInteger(sender?.tab?.id) ? '#' + sender.tab.id : '';
  return chrome.tabs.create({ url: chrome.runtime.getURL('reader.html') + '?settings=1' + tab });
}

async function inlineState(message, sender) {
  const page = inlinePage(sender);
  if (!page) return { kind: 'error', message: '只支持读取 X 主帖的飞书状态。' };
  let id = page.id;
  if (!id) {
    id = String(message?.id || '');
    const url = String(message?.url || '');
    if (!/^\d+$/.test(id) || postId(url) !== id || !Zhiye.xPage.test(url)) {
      return { kind: 'error', message: '只能读取当前 X 信息流主帖的飞书状态。' };
    }
  }
  const config = await readFeishuConfig();
  if (!config) return { configured: false, state: null };
  const key = jobKey(config, { id });
  const data = await chrome.storage.session.get(key);
  return { configured: true, state: publicFeishuState(data?.[key]) };
}

async function saveInline(message, sender) {
  const page = inlinePage(sender);
  if (!page) return { kind: 'error', message: '只能从当前 X 页面推送主帖内容。' };
  const note = normalize(message?.note);
  if (!note || !note.id || postId(note.url) !== note.id) {
    return { kind: 'error', message: '原帖内容无效，请刷新后重新推送。' };
  }
  if (page.id && note.id !== page.id) {
    return { kind: 'error', message: '原帖已变化，请刷新后重新推送。' };
  }
  const config = await readFeishuConfig();
  if (!config) {
    await openInlineSettings(sender).catch(() => {});
    return { kind: 'settings', message: '请先确认飞书账号和文件夹。' };
  }
  const ready = await completeVideos(note);
  const result = await saveToFeishu({ note: ready, config }, (state) => {
    if (!Number.isInteger(sender?.tab?.id)) return;
    try {
      chrome.tabs
        .sendMessage(sender.tab.id, { kind: 'zy-feishu-state', id: note.id, state: publicFeishuState(state) })
        .catch(() => {});
    } catch {
      // The X tab may have closed; the save continues in the service worker.
    }
  });
  return publicFeishuState(result);
}

chrome.action.onClicked.addListener((tab) => {
  if (Number.isInteger(tab.id)) {
    chrome.tabs.create({ url: chrome.runtime.getURL('reader.html') + '#' + tab.id, openerTabId: tab.id });
  }
});

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !msg?.kind) return;
  const page = sender.url?.split('#')[0];
  if (msg.kind === 'zy-feishu-save' && page === chrome.runtime.getURL('reader.html')) {
    completeVideos(msg.note)
      .then((note) => saveToFeishu({ ...msg, note }))
      .then(respond, () => respond({ kind: 'error', message: '无法更新保存状态，请检查飞书文件夹。' }));
    return true;
  }
  const inline = inlinePage(sender);
  if (
    ['zy-feishu-inline-state', 'zy-feishu-inline-save', 'zy-feishu-open-settings', 'zy-open-feishu-doc'].includes(
      msg.kind
    )
  ) {
    if (!inline) {
      respond({ kind: 'error', message: '只能从当前 X 主帖发起飞书操作。' });
      return true;
    }
    if (msg.kind === 'zy-feishu-inline-state') {
      inlineState(msg, sender).then(respond, () => respond({ configured: false, state: null }));
      return true;
    }
    if (msg.kind === 'zy-feishu-inline-save') {
      saveInline(msg, sender).then(respond, () =>
        respond({ kind: 'error', message: '推送未启动，请刷新原帖后重试。' })
      );
      return true;
    }
    if (msg.kind === 'zy-feishu-open-settings') {
      Promise.resolve(openInlineSettings(sender)).then(
        () => respond({ ok: true }),
        () => respond({ error: '无法打开飞书设置' })
      );
      return true;
    }
    const url = docLink(msg.url);
    if (!url) respond({ error: '飞书文档地址无效' });
    else
      chrome.tabs.create({ url }).then(
        () => respond({ ok: true }),
        () => respond({ error: '无法打开飞书文档' })
      );
    return true;
  }
  const allowed = Zhiye.xPage.test(page) || page === chrome.runtime.getURL('reader.html');
  if (allowed && msg.kind === 'zy-lookup') {
    publicVideos(String(msg.id)).then((videos) => respond({ videos }));
    return true;
  }
  if (msg.kind !== 'zy-download') return;
  const url = Zhiye.mp4(msg.url);
  if (!allowed || !url) {
    respond({ error: '视频地址无效，请刷新原帖' });
    return;
  }
  chrome.downloads
    .download({
      url,
      filename: Zhiye.fileKey(msg.id, msg.index, msg.title, msg.count),
      conflictAction: 'uniquify',
      saveAs: false,
    })
    .then(
      (id) => respond({ id }),
      () => respond({ error: '未启动下载，请检查浏览器下载设置' })
    );
  return true;
});
