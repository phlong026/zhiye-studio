(() => {
  const { PLAYER, playerBox, playerRoot, resolveButton, detailPlacement, feedPlacements, readPost } = ZhiyeCapture;
  const buttons = new WeakMap();
  const controls = new Map();
  const feishuOwners = new WeakMap();
  const feishus = new Map();
  const badge = '下载视频';
  const feishuBadge = '推送到飞书';
  const feishuOpenLabel = '打开飞书文档';
  const svgNS = 'http://www.w3.org/2000/svg';
  const platform = navigator.userAgentData?.platform || navigator.platform || '';
  const canUseFeishu = platform
    ? /^Mac/i.test(platform)
    : /Macintosh|Mac OS X|darwin/i.test(navigator.userAgent || '');
  const noPosts = () => /^\/(?:messages|i\/chat)(?:\/|$)/.test(location.pathname);
  let recognized = null;
  let slot;
  let scheduled = false;
  let lastURL = '';

  function postId(value) {
    try {
      return new URL(value, location.href).pathname.match(/\/(?:status(?:es)?|article)\/(\d+)/)?.[1] || '';
    } catch {
      return '';
    }
  }

  function docLink(value) {
    return /^https:\/\/www\.feishu\.cn\/docx\/[A-Za-z0-9]+$/.test(value || '') ? value : '';
  }

  function icon(d) {
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
    return svg;
  }

  function create(box, parent, number) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.zyXDownload = '';
    const title = '下载此视频的最高可用清晰度 MP4';
    btn.title = title;
    const name = number ? badge + ' ' + number : badge;
    btn.setAttribute('aria-label', name);
    const svg = icon('M12 3v12m-5-5 5 5 5-5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3');
    const label = document.createElement('span');
    label.setAttribute('aria-live', 'polite');
    label.textContent = badge;
    btn.append(svg, label);
    if (number) {
      const num = document.createElement('small');
      num.textContent = number;
      btn.append(num);
    }
    buttons.set(btn, { box, label, title, number });
    controls.set(box, btn);
    if (parent === box && getComputedStyle(box).position === 'static') box.classList.add('zy-x-position');
    if (parent === box.parentElement && box.matches('video,img')) {
      btn.dataset.zyXAfter = '';
      box.after(btn);
    } else parent.append(btn);
  }

  function createFeishu(note, placement) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.zyXFeishu = '';
    btn.title = '将当前 X 主帖和图片保存到已配置的飞书文件夹';
    const svg = icon('M12 15V3m0 0L7.5 7.5M12 3l4.5 4.5M5 14v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5');
    const label = document.createElement('span');
    label.setAttribute('aria-live', 'polite');
    label.textContent = feishuBadge;
    btn.append(svg, label);
    const open = document.createElement('button');
    open.type = 'button';
    open.dataset.zyXFeishuOpen = '';
    open.textContent = feishuOpenLabel;
    open.hidden = true;
    open.title = '在新标签页打开这篇飞书文档';
    open.prepend(icon('M14 4h6v6m0-6-9 9M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5'));
    const controller = {
      btn,
      label,
      open,
      id: String(note.id),
      url: note.url,
      kind: placement.kind,
      root: placement.root,
      actions: placement.actions || null,
      row: placement.row || null,
      slot: placement.slot,
      busy: false,
      finished: false,
      state: null,
      version: 0,
      pollTimer: 0,
    };
    feishuOwners.set(btn, controller);
    feishuOwners.set(open, controller);
    controller.slot.append(btn, open);
    feishus.set(controller.id, controller);
    refreshFeishuState(controller);
    return controller;
  }

  function destroyFeishu(controller) {
    if (!controller || feishus.get(controller.id) !== controller) return;
    clearTimeout(controller.pollTimer);
    controller.pollTimer = 0;
    controller.btn.remove();
    controller.open.remove();
    if (controller.kind === 'feed') controller.slot.remove();
    feishus.delete(controller.id);
  }

  function closeDetailFeishu() {
    for (const controller of [...feishus.values()]) {
      if (controller.kind === 'detail') destroyFeishu(controller);
    }
  }

  function progressLabel(message) {
    const count = String(message || '').match(/(?:读取原图|上传飞书)\D*(\d+)\s*\/\s*(\d+)/);
    if (count) return '正在推送 ' + count[1] + '/' + count[2];
    if (/核对/.test(message)) return '正在核对同名文档';
    if (/正文|续存|写入/.test(message)) return '正在写入飞书';
    if (/连接/.test(message)) return '正在连接飞书';
    return '正在推送到飞书';
  }

  function renderFeishu(controller, state) {
    if (!controller || feishus.get(controller.id) !== controller) return;
    const { btn, label, open } = controller;
    const kind = state?.kind;
    let text = feishuBadge;
    let title = '将当前 X 主帖的图文或视频保存到已配置的飞书文件夹';
    let mode = '';
    if (kind === 'setup' || kind === 'settings' || state?.settings) {
      text = '配置飞书';
      title = state.message || '请先选择要保存到的飞书云空间文件夹';
    } else if (kind === 'progress') {
      text = progressLabel(state.message);
      title = state.message || '正在后台保存，关闭本页也会继续';
      mode = 'busy';
    } else if (kind === 'done' && state.url) {
      const missing = Number(state.missing) || 0;
      if (missing) {
        text = '已保存（缺 ' + missing + ' 项）';
        title =
          '已保存，' +
          (state.warning || missing + ' 项媒体未能转存，已保留原链接。') +
          '点击打开飞书文档';
      } else {
        text = '已保存到飞书';
        title = '点击打开飞书文档';
      }
      mode = 'ok';
    } else if (kind === 'error') {
      text = state.label || '重新推送';
      title = state.message || '推送未完成，请重试';
      if (state.url) title += '。重试会先核对并复用上次创建的文档。';
      mode = 'error';
    }
    controller.state = state;
    controller.version++;
    btn.disabled = !!controller.busy || kind === 'progress';
    if (kind === 'progress') btn.setAttribute('aria-busy', 'true');
    else btn.removeAttribute('aria-busy');
    if (mode) btn.dataset.state = mode;
    else delete btn.dataset.state;
    label.textContent = text;
    btn.title = title;
    const link = kind === 'progress' ? '' : docLink(state?.url);
    open.hidden = !link;
    clearTimeout(controller.pollTimer);
    controller.pollTimer = 0;
    if (kind === 'progress' && !controller.busy) {
      controller.pollTimer = setTimeout(() => {
        controller.pollTimer = 0;
        refreshFeishuState(controller);
      }, 1800);
    }
  }

  async function refreshFeishuState(current) {
    if (!current || feishus.get(current.id) !== current) return;
    const version = current.version;
    try {
      const result = await chrome.runtime.sendMessage({
        kind: 'zy-feishu-inline-state',
        id: current.id,
        url: current.url,
      });
      if (feishus.get(current.id) !== current || current.busy || current.finished || current.version !== version) return;
      if (result?.configured === false) renderFeishu(current, { kind: 'setup' });
      else renderFeishu(current, result?.state || null);
    } catch {
      if (feishus.get(current.id) !== current || current.busy || current.finished || current.version !== version) return;
      if (!current.state) renderFeishu(current, { kind: 'error', message: '读取不到飞书配置，请刷新原帖后重试。' });
      else if (current.state.kind === 'progress') {
        current.pollTimer = setTimeout(() => {
          current.pollTimer = 0;
          refreshFeishuState(current);
        }, 2500);
      }
    }
  }

  function readDetailNote(detail, fresh = false) {
    const href = location.href;
    if (!fresh && recognized?.root === detail.root && recognized.href === href) return recognized.note;
    let note = null;
    try {
      note =
        ZhiyeCapture.readPage().find(
          (item) => String(item.id) === String(detail.id) && postId(item.url) === String(detail.id)
        ) || null;
    } catch {
      // X may replace the detail DOM while navigating.
    }
    recognized = note ? { root: detail.root, href, note } : null;
    return note;
  }

  function readControllerNote(controller) {
    if (controller.kind === 'detail') {
      const detail = noPosts() ? null : detailPlacement();
      if (!detail || String(detail.id) !== String(controller.id)) return null;
      return readDetailNote(detail, true);
    }
    const note = readPost(controller.root);
    return note && String(note.id) === String(controller.id) && postId(note.url) === String(controller.id) ? note : null;
  }

  async function activateFeishu(current) {
    if (!current || current.busy || feishus.get(current.id) !== current) return;
    if (current.state?.kind === 'done' && current.state.url) {
      try {
        const result = await chrome.runtime.sendMessage({ kind: 'zy-open-feishu-doc', url: current.state.url });
        if (result?.error && feishus.get(current.id) === current) current.btn.title = result.error;
      } catch {
        if (feishus.get(current.id) === current) current.btn.title = '无法打开飞书文档，请检查浏览器标签页设置';
      }
      return;
    }
    if (current.state?.kind === 'setup' || current.state?.kind === 'settings' || current.state?.settings) {
      current.busy = true;
      renderFeishu(current, current.state);
      try {
        const result = await chrome.runtime.sendMessage({ kind: 'zy-feishu-open-settings' });
        if (result?.error && feishus.get(current.id) === current) current.btn.title = result.error;
      } catch {
        if (feishus.get(current.id) === current) current.btn.title = '无法打开飞书设置，请刷新原帖后重试';
      } finally {
        if (feishus.get(current.id) === current) {
          current.busy = false;
          renderFeishu(current, current.state);
        }
      }
      return;
    }
    const note = noPosts() ? null : readControllerNote(current);
    if (!note) {
      renderFeishu(current, { kind: 'error', message: '原帖尚未加载完整，请展开后重试。' });
      return;
    }
    if (note.truncated) {
      renderFeishu(current, {
        kind: 'error',
        label: '展开全文后推送',
        message: '原帖正文尚未展开，请先点击“显示更多”，等全文显示后再推送。',
      });
      return;
    }
    current.busy = true;
    current.finished = false;
    renderFeishu(current, { kind: 'progress', message: '正在连接飞书…' });
    try {
      const result = await chrome.runtime.sendMessage({ kind: 'zy-feishu-inline-save', note });
      if (feishus.get(current.id) !== current) return;
      current.finished = true;
      current.busy = false;
      renderFeishu(current, result || { kind: 'error', message: '后台没有返回保存结果。' });
    } catch {
      if (feishus.get(current.id) === current) {
        current.finished = true;
        current.busy = false;
        renderFeishu(current, { kind: 'error', message: '连接后台失败，请刷新原帖后重试。' });
      }
    }
  }

  async function openFeishu(current) {
    const url = current?.state?.kind === 'progress' ? '' : docLink(current?.state?.url);
    if (!current || !url || feishus.get(current.id) !== current) return;
    try {
      const result = await chrome.runtime.sendMessage({ kind: 'zy-open-feishu-doc', url });
      if (result?.error && feishus.get(current.id) === current) current.open.title = result.error;
    } catch {
      if (feishus.get(current.id) === current) current.open.title = '无法打开飞书文档，请检查浏览器标签页设置';
    }
  }

  async function activate(btn, control) {
    if (btn.disabled || noPosts()) return;
    const { box, label } = control;
    btn.disabled = true;
    let ok = false;
    try {
      const stream = resolveButton(box);
      if (stream?.id && !stream.options.length) {
        label.textContent = '正在查找…';
        const reply = await chrome.runtime.sendMessage({ kind: 'zy-lookup', id: stream.id });
        const live = resolveButton(box);
        if (
          !box.isConnected ||
          live?.id !== stream.id ||
          live.index !== stream.index ||
          live.poster !== stream.poster
        ) {
          label.textContent = '请重新点击';
          return;
        }
        stream.options = live.options.length ? live.options : Zhiye.matchVideo(reply?.videos, stream, stream.count);
      }
      if (!stream?.options.length) {
        label.textContent = '未找到 MP4';
        btn.title = '请先播放视频再试，或刷新原帖。仅有流媒体时无法下载。';
        return;
      }
      const result = await chrome.runtime.sendMessage({
        kind: 'zy-download',
        url: stream.options[0].url,
        id: stream.id,
        index: stream.index,
        title: stream.options.find((option) => option.title)?.title || stream.suggestedTitle,
        count: stream.count,
      });
      if (!Number.isInteger(result?.id)) throw new Error(result?.error);
      ok = true;
      label.textContent = '已开始下载';
      btn.title = '可在浏览器的下载列表查看进度';
    } catch {
      label.textContent = '请刷新重试';
      btn.title = '下载未启动，请刷新原帖并检查浏览器下载设置';
    } finally {
      btn.dataset.state = ok ? 'ok' : 'error';
      setTimeout(
        () => {
          btn.disabled = false;
          delete btn.dataset.state;
          label.textContent = badge;
          btn.title = control.title;
        },
        ok ? 2000 : 3800
      );
    }
  }

  // Only user gestures on controls owned by this isolated script can initiate work.
  for (const kind of ['click', 'pointerdown', 'mousedown', 'dblclick', 'keydown', 'keyup']) {
    document.addEventListener(
      kind,
      (event) => {
        const download = event.target.closest?.('[data-zy-x-download]');
        const push = event.target.closest?.('[data-zy-x-feishu]');
        const open = event.target.closest?.('[data-zy-x-feishu-open]');
        const pushOwner = push ? feishuOwners.get(push) : null;
        const openOwner = open ? feishuOwners.get(open) : null;
        const control = download ? buttons.get(download) : null;
        if (
          (!control || !event.isTrusted) &&
          !(pushOwner && event.isTrusted) &&
          !(openOwner && event.isTrusted)
        )
          return;
        if (kind.startsWith('key') && !['Enter', ' '].includes(event.key)) return;
        event.stopPropagation();
        if (kind !== 'click') return;
        event.preventDefault();
        if (openOwner) openFeishu(openOwner);
        else if (pushOwner) activateFeishu(pushOwner);
        else if (control) activate(download, control);
      },
      true
    );
  }

  chrome.runtime.onMessage.addListener((message, sender) => {
    if (message?.kind !== 'zy-feishu-state' || sender?.id !== chrome.runtime.id) return;
    const controller = feishus.get(String(message.id));
    if (!controller) return;
    if (message.state?.kind === 'progress' && (controller.finished || controller.state?.kind === 'done')) return;
    renderFeishu(controller, message.state);
  });

  function createFeedFeishu(placement) {
    const feedSlot = document.createElement('span');
    feedSlot.dataset.zyXSlot = '';
    feedSlot.dataset.zyXFeed = '';
    placement.actions.before(feedSlot);
    return createFeishu(
      { id: placement.id, url: placement.url },
      {
        kind: 'feed',
        root: placement.root,
        actions: placement.actions,
        row: placement.row,
        slot: feedSlot,
      }
    );
  }

  function syncFeed() {
    if (!canUseFeishu) {
      for (const controller of [...feishus.values()]) {
        if (controller.kind === 'feed') destroyFeishu(controller);
      }
      return;
    }
    const placements = noPosts() ? [] : feedPlacements();
    const byId = new Map(placements.map((placement) => [String(placement.id), placement]));
    for (const controller of [...feishus.values()]) {
      if (controller.kind !== 'feed') continue;
      const placement = byId.get(controller.id);
      if (!placement || placement.url !== controller.url || placement.root !== controller.root)
        destroyFeishu(controller);
    }
    for (const placement of placements) {
      const id = String(placement.id);
      let controller = feishus.get(id);
      if (!controller) controller = createFeedFeishu(placement);
      if (!controller || controller.kind !== 'feed') continue;
      controller.actions = placement.actions;
      controller.row = placement.row;
      const feedSlot = controller.slot;
      if (
        !feedSlot.isConnected ||
        feedSlot.parentElement !== placement.actions.parentElement ||
        feedSlot.nextElementSibling !== placement.actions
      ) {
        placement.actions.before(feedSlot);
      }
      if (
        controller.btn.parentElement !== feedSlot ||
        controller.btn.nextElementSibling !== controller.open ||
        controller.open.parentElement !== feedSlot
      ) {
        feedSlot.append(controller.btn, controller.open);
      }
    }
  }

  function sync() {
    scheduled = false;
    const visible = new Set();
    if (!noPosts()) {
      for (const el of document.querySelectorAll(PLAYER)) {
        const box = playerBox(el);
        if (!box || !playerRoot(box) || box.closest('[data-testid="card.wrapper"]')) continue;
        if ([...visible].some((other) => other.contains(box))) continue;
        for (const other of visible) if (box.contains(other)) visible.delete(other);
        visible.add(box);
      }
    }
    const detail = noPosts() ? null : detailPlacement();
    const note = detail && canUseFeishu ? readDetailNote(detail) : null;
    const inlinePlayers = detail && [...visible].some((box) => detail.players.includes(box));
    const needSlot = !!(detail && (note || inlinePlayers));
    if (slot && (!needSlot || slot.parentElement !== detail?.row)) {
      closeDetailFeishu();
      slot.remove();
      slot = null;
    }
    if (detail && needSlot && !slot) {
      slot = document.createElement('span');
      slot.dataset.zyXSlot = '';
      detail.row.append(slot);
    }
    lastURL = location.href;
    const parent = (box) => (detail?.players.includes(box) ? slot : box.matches('video,img') ? box.parentElement : box);
    const number = (box) => (parent(box) === slot && detail.players.length > 1 ? detail.players.indexOf(box) + 1 : 0);
    for (const [box, btn] of controls) {
      if (!visible.has(box) || btn.parentElement !== parent(box) || buttons.get(btn).number !== number(box)) {
        controls.delete(box);
        buttons.delete(btn);
        btn.remove();
        box.classList.remove('zy-x-position');
      }
    }
    for (const box of visible) if (!controls.has(box)) create(box, parent(box), number(box));
    if (detail && note && slot) {
      for (const controller of [...feishus.values()]) {
        if (controller.kind === 'detail' && (controller.id !== String(note.id) || controller.url !== note.url))
          destroyFeishu(controller);
      }
      let controller = feishus.get(String(note.id));
      if (
        controller &&
        (controller.kind !== 'detail' ||
          controller.url !== note.url ||
          controller.root !== detail.root ||
          controller.row !== detail.row)
      ) {
        destroyFeishu(controller);
        controller = null;
      }
      if (!controller) {
        controller = createFeishu(note, {
          kind: 'detail',
          root: detail.root,
          row: detail.row,
          slot,
        });
      }
      controller.root = detail.root;
      controller.row = detail.row;
      if (
        controller.btn.parentElement !== slot ||
        controller.btn.nextElementSibling !== controller.open ||
        controller.open.parentElement !== slot
      )
        slot.append(controller.btn, controller.open);
    } else {
      closeDetailFeishu();
    }
    syncFeed();
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(sync);
  }

  const watch = new MutationObserver((changes) => {
    if (lastURL !== location.href) {
      schedule();
      return;
    }
    const targets =
      PLAYER +
      ',[data-zy-x-download],[data-zy-x-feishu],time,a[href*="/status/"],' +
      '[data-testid="tweetText"],[data-testid="twitterArticleRichTextView"],.x-article-body';
    for (const change of changes) {
      if (
        change.type === 'attributes' ||
        (change.target?.nodeType === 1 && change.target.matches?.(targets)) ||
        [...change.addedNodes, ...change.removedNodes].some(
          (node) => node.nodeType === 1 && (node.matches(targets) || node.querySelector(targets))
        )
      ) {
        schedule();
        break;
      }
    }
  });
  const observe = () =>
    watch.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-testid'],
    });
  window.addEventListener('pagehide', () => {
    for (const controller of feishus.values()) {
      clearTimeout(controller.pollTimer);
      controller.pollTimer = 0;
    }
    watch.disconnect();
  });
  window.addEventListener('popstate', schedule);
  window.addEventListener('pageshow', () => {
    observe();
    schedule();
  });
  observe();
  sync();
})();
