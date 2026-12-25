import { assistant, jobKey, docLink } from './feishu.js';
import { feishuFolder } from './feishu-folder.js';
import { cleanFeishuConfig, feishuSetting as setting, readFeishuConfig, storeFeishuConfig } from './feishu-settings.js';

const get = (id) => document.getElementById('feishu' + id);

export function feishuControls() {
  const platform = window.navigator.userAgentData?.platform || window.navigator.platform;
  if (platform && !platform.startsWith('Mac') && platform !== 'macOS') {
    document.querySelector('.feishu-row').hidden = document.getElementById('emptyFeishu').hidden = true;
    return { show() {}, settings() {} };
  }
  const button = get(''),
    dialog = get('Dialog'),
    folder = get('Folder');
  const login = get('Login'),
    confirm = get('Confirm'),
    link = get('Link');
  const status = get('Status'),
    error = get('Error');
  let account,
    config,
    note,
    key,
    revision = 0;
  try {
    config = cleanFeishuConfig(JSON.parse(window.localStorage.getItem(setting) || 'null'));
  } catch {
    status.textContent = '无法读取飞书设置，请检查浏览器存储权限。';
  }
  if (config) {
    storeFeishuConfig(config).catch(() => {});
  } else {
    readFeishuConfig().then((shared) => {
      if (config || !shared) return;
      config = shared;
      try {
        window.localStorage.setItem(setting, JSON.stringify(shared));
      } catch {
        // Shared storage remains available even if the page cache cannot be written.
      }
      if (note) show(note);
    });
  }

  function render(state) {
    const writing = state?.kind === 'progress';
    const done = state?.kind === 'done';
    const failed = state?.kind === 'error';
    button.disabled = writing;
    get('Label').textContent = writing
      ? '正在保存…'
      : done && !state.missing
        ? '检查重复文档'
        : state?.url
          ? '重试保存到飞书'
          : '保存到飞书云文档';
    status.classList.toggle('problem', failed || !!state?.missing);
    status.textContent = done
      ? state.missing
        ? '已保存，' + state.missing + ' 项媒体未能转存，已保留原链接。'
        : state.reused
          ? '已有完整文档，已直接使用。'
          : state.resumed
            ? '已接着上次的进度保存完成。'
            : '已保存到飞书。'
      : writing
        ? state.message + ' 可关闭此页。'
        : state?.message || (config ? '' : '首次使用请先连接飞书并指定文件夹。');
    if (state?.removed) status.textContent += '已将 ' + state.removed + ' 份残本移入回收站。';
    if (state?.warning) status.textContent += state.warning;
    const url = docLink(state?.url);
    link.hidden = !url || writing;
    if (url) link.href = url;
    else link.removeAttribute('href');
  }

  async function show(selected) {
    note = selected;
    key = config && note ? jobKey(config, note) : '';
    const current = ++revision;
    render(null);
    if (!key) return;
    try {
      const data = await chrome.storage.session.get(key);
      if (current === revision) render(data[key]);
    } catch {
      if (current === revision) status.textContent = '无法读取本次浏览器会话的保存记录。';
    }
  }
  chrome.storage?.onChanged.addListener((changes, area) => {
    if (area === 'session' && key && changes[key]) {
      revision++;
      render(changes[key].newValue);
    } else if (area === 'local' && changes[setting]) {
      const next = cleanFeishuConfig(changes[setting].newValue);
      if (JSON.stringify(next) === JSON.stringify(config)) return;
      config = next;
      try {
        if (next) window.localStorage.setItem(setting, JSON.stringify(next));
        else window.localStorage.removeItem(setting);
      } catch {
        // The shared setting still updates this already-open page.
      }
      if (note) show(note);
    }
  });
  window.addEventListener('storage', (event) => {
    if (event.key !== setting) return;
    try {
      config = cleanFeishuConfig(JSON.parse(event.newValue || 'null'));
    } catch {
      config = null;
    }
    storeFeishuConfig(config).catch(() => {});
    show(note);
  });

  let checking = false;
  async function connect(kind) {
    if (checking) return;
    checking = true;
    account = '';
    confirm.disabled = login.disabled = true;
    login.hidden = get('LoginHint').hidden = true;
    get('Account').textContent = kind === 'login' ? '请在飞书授权后回到这里。' : '正在检查本机飞书助手…';
    const result = await assistant({ kind });
    checking = false;
    account = result.account;
    confirm.disabled = !account;
    login.disabled = false;
    login.hidden = !!(result.setup || (kind === 'status' && result.kind === 'error'));
    login.textContent = account ? '重新登录' : '登录飞书';
    get('LoginHint').hidden = login.hidden || !!account;
    get('Account').textContent = account
      ? '已连接 · ' + result.name
      : result.setup
        ? '请先在终端运行 lark-cli config init，完成后重新打开设置。'
        : result.message || (result.missingScope ? '需要补充云文档和图片权限' : '飞书尚未登录或授权已过期');
  }
  function settings() {
    error.textContent = '';
    folder.value = config?.folder || '';
    get('Forget').hidden = !config;
    dialog.showModal();
    connect('status');
  }
  get('Settings').onclick = document.getElementById('emptyFeishu').onclick = settings;
  get('Cancel').onclick = () => dialog.close();
  login.onclick = () => {
    if (account && get('LoginHint').hidden) {
      get('LoginHint').hidden = false;
      login.textContent = '确认登录';
    } else connect('login');
  };
  async function configure(next) {
    const clean = next ? cleanFeishuConfig(next) : null;
    if (next && !clean) {
      error.textContent = '飞书设置无效，请重新选择文件夹。';
      return;
    }
    try {
      await storeFeishuConfig(clean);
    } catch {
      error.textContent = '设置未同步到后台，请检查浏览器存储权限后重试。';
      return;
    }
    try {
      if (clean) window.localStorage.setItem(setting, JSON.stringify(clean));
      else window.localStorage.removeItem(setting);
    } catch {
      // Shared storage remains authoritative for background saves.
    }
    config = clean;
    dialog.close();
    show(note);
  }
  get('Forget').onclick = () => configure(null);
  confirm.onclick = () => {
    const token = feishuFolder(folder.value);
    if (!token) {
      error.textContent = '请粘贴云空间的文件夹链接或 Token，不能使用文档或知识库链接。';
      folder.focus();
    } else if (account) configure({ folder: token, account });
  };
  folder.oninput = () => {
    error.textContent = '';
  };
  folder.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) confirm.click();
  };
  button.onclick = async () => {
    if (!config) return settings();
    if (button.disabled || !note) return;
    if (note.truncated) {
      render({ kind: 'error', message: '原帖正文尚未完全展开，请先展开全文并重新读取。' });
      return;
    }
    const target = key;
    revision++;
    render({ kind: 'progress', message: '正在连接飞书…' });
    try {
      const result = await chrome.runtime.sendMessage({ kind: 'zy-feishu-save', note, config });
      if (target !== key) return;
      render(result);
      if (result.settings && !dialog.open) {
        settings();
        error.textContent = result.message;
      }
    } catch {
      if (target === key) render({ kind: 'error', message: '连接中断，请先检查飞书文件夹。' });
    }
  };
  return { show, settings };
}
