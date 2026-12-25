(() => {
  const { PLAYER, playerBox, playerRoot, resolveButton, detailPlacement } = ZhiyeCapture;
  const buttons = new WeakMap();
  const controls = new Map();
  const badge = '下载视频';
  const svgNS = 'http://www.w3.org/2000/svg';
  const noPosts = () => /^\/(?:messages|i\/chat)(?:\/|$)/.test(location.pathname);
  function create(box, parent, number) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.zyXDownload = '';
    const title = '下载此视频的最高可用清晰度 MP4';
    btn.title = title;
    const name = number ? badge + ' ' + number : badge;
    btn.setAttribute('aria-label', name);
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', 'M12 3v12m-5-5 5 5 5-5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3');
    svg.append(path);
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
        if (!box.isConnected || live?.id !== stream.id || live.index !== stream.index || live.poster !== stream.poster) {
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
        kind: 'zy-download', url: stream.options[0].url, id: stream.id, index: stream.index,
        title: stream.options.find((option) => option.title)?.title || stream.suggestedTitle, count: stream.count,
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
      setTimeout(() => {
        btn.disabled = false;
        delete btn.dataset.state;
        label.textContent = badge;
        btn.title = control.title;
      }, ok ? 2000 : 3800);
    }
  }
  // Only user gestures on controls owned by this isolated script can initiate a download.
  for (const kind of ['click', 'pointerdown', 'mousedown', 'dblclick', 'keydown', 'keyup']) {
    document.addEventListener(kind, (event) => {
      const btn = event.target.closest?.('[data-zy-x-download]');
      const control = buttons.get(btn);
      if (!control || !event.isTrusted) return;
      if (kind.startsWith('key') && !['Enter', ' '].includes(event.key)) return;
      event.stopPropagation();
      if (kind === 'click') {
        event.preventDefault();
        activate(btn, control);
      }
    }, true);
  }
  let scheduled = false;
  let lastURL = '';
  let slot;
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
    lastURL = location.href;
    const detail = visible.size ? detailPlacement() : null;
    if (slot && slot.parentElement !== detail?.row) {
      slot.remove();
      slot = null;
    }
    if (detail && !slot) {
      slot = document.createElement('span');
      slot.dataset.zyXSlot = '';
      detail.row.append(slot);
    }
    const parent = (box) => detail?.players.includes(box) ? slot : box.matches('video,img') ? box.parentElement : box;
    const number = (box) => parent(box) === slot && detail.players.length > 1 ? detail.players.indexOf(box) + 1 : 0;
    for (const [box, btn] of controls) {
      if (!visible.has(box) || btn.parentElement !== parent(box) || buttons.get(btn).number !== number(box)) {
        controls.delete(box);
        buttons.delete(btn);
        btn.remove();
        box.classList.remove('zy-x-position');
      }
    }
    for (const box of visible) if (!controls.has(box)) create(box, parent(box), number(box));
  }
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(sync);
  }
  const watch = new MutationObserver((changes) => {
    if (lastURL !== location.href) { schedule(); return; }
    const targets = PLAYER + ',[data-zy-x-download],time,a[href*="/status/"]';
    for (const change of changes) {
      if (change.type === 'attributes' || [...change.addedNodes, ...change.removedNodes].some((node) =>
        node.nodeType === 1 && (node.matches(targets) || node.querySelector(targets)))) {
        schedule();
        break;
      }
    }
  });
  const observe = () => watch.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-testid'] });
  window.addEventListener('pagehide', () => watch.disconnect());
  window.addEventListener('popstate', schedule);
  window.addEventListener('pageshow', () => { observe(); schedule(); });
  observe();
  sync();
})();
