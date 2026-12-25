(() => {
  const { link, image, variants } = Zhiye;
  const POST = 'article[data-testid="tweet"],article[role="article"],main article';
  const RICH = '[data-testid="twitterArticleRichTextView"],.x-article-body,[data-testid="twitterArticleReadView"] .public-DraftEditor-content';
  const VIEW = '[data-testid="twitterArticleReadView"],.x-article';
  const QUOTE = '[data-testid="quoteTweet"],[data-testid="quotedTweet"]';
  const PLAYER = '[data-testid="videoPlayer"],[data-testid="videoComponent"],[data-testid="videoPoster"],video,img[src*="video_thumb/"]';
  const SKIP = 'script,style,noscript,template,form,button,nav,svg,[hidden],[role="textbox"],[contenteditable="true"],[data-zy-x-download],[data-testid="User-Name"],[data-testid="socialContext"],[data-testid="tweetTextShowMoreLink"],[data-testid="card.wrapper"],[data-testid="placementTracking"]';
  const pathId = (value) => String(value || '').match(/\/(?:status(?:es)?|article)\/(\d+)/)?.[1] || '';
  const route = () => pathId(location.pathname);
  const text = (el) => el?.textContent?.trim() || '';
  function own(root, selector) {
    return [...root.querySelectorAll(selector)].filter((el) => {
      const nested = el.closest(QUOTE + ',article');
      return !nested || nested === root || !root.contains(nested);
    });
  }
  function postLink(root) {
    const times = own(root, 'a[href*="/status/"] time');
    const anchors = times.map((el) => el.closest('a')).concat(own(root, 'a[href*="/status/"]'));
    for (const a of anchors) {
      if (!a.querySelector('time') && a.closest('[data-testid="tweetText"],div[lang][dir],' + RICH)) continue;
      const url = link(a.getAttribute('href'), location.href);
      if (!Zhiye.xPage.test(url)) continue;
      const match = new URL(url).pathname.match(/^\/((?:i\/web|[\w]+)\/status\/\d+)/);
      if (match) return 'https://x.com/' + match[1];
    }
    return '';
  }
  function source(root) {
    const anchor = postLink(root);
    if (anchor) return anchor;
    if (!route()) return '';
    const m = location.pathname.match(/^\/(?:[\w]+\/status|i\/web\/status|i\/article|[\w]+\/article)\/\d+/);
    return m ? 'https://x.com' + m[0] : '';
  }
  function isQuote(el, root) {
    const q = el.closest(QUOTE + ',[role="link"]:not(a)');
    if (!q || root === q || !root.contains(q)) return false;
    return q.matches(QUOTE) || !!q.querySelector('[data-testid="User-Name"]');
  }
  function playerRoot(el) {
    const root = el.closest(POST + ',' + VIEW + ',.x-article-body,[role="dialog"]');
    if (!root || isQuote(el, root) || root.closest('[data-testid="placementTracking"]')) return null;
    if (root.matches('[role="dialog"]') && !route()) return null;
    return root;
  }
  function playerBox(el) {
    const wrapper = el.closest('[data-testid="tweetPhoto"]') || el.closest('[data-testid="videoComponent"]') ||
      el.closest('[data-testid="videoPlayer"]') || el.closest('[data-testid="videoPoster"]') || el;
    if (!wrapper.matches('video,img')) return wrapper;
    const parent = wrapper.parentElement;
    if (!parent) return null;
    if (wrapper.matches('img')) {
      const group = wrapper.closest('[role="group"]');
      const video = group?.querySelector('video');
      if (video && group.querySelectorAll('video').length === 1) return playerBox(video);
    }
    // An unwrapped video can be a direct sibling of text or other videos.
    // Treat that element alone as the media block, never the entire article.
    if (parent.matches('article,' + RICH) || parent.querySelector(':scope > p, :scope > figcaption') ||
        parent.querySelectorAll(':scope > video').length > 1) return wrapper;
    return parent;
  }
  function boxes(root) {
    const all = new Set();
    for (const el of root.querySelectorAll(PLAYER)) {
      if (el.closest('article') && root.matches('article') && el.closest('article') !== root) continue;
      if (isQuote(el, root) || el.closest('[data-testid="card.wrapper"]')) continue;
      const box = playerBox(el);
      if (box && (box === root || root.contains(box))) all.add(box);
    }
    return [...all].filter((box) => ![...all].some((outer) => outer !== box && outer.contains(box)));
  }
  function lookup(box, request) {
    let rows = [];
    const receive = (e) => {
      try {
        if (typeof e.detail === 'string' && e.detail.length < 300000) rows = variants(JSON.parse(e.detail));
      } catch { /* A malformed page event cannot start a download. */ }
    };
    box.addEventListener('zy-x-media-reply', receive);
    try {
      box.dispatchEvent(new CustomEvent('zy-x-media-query', { detail: JSON.stringify(request), bubbles: true }));
    } finally { box.removeEventListener('zy-x-media-reply', receive); }
    return rows;
  }
  function videoAt(box, id, index, count) {
    const v = box.matches('video') ? box : box.querySelector('video');
    const thumb = box.matches('img') ? box : box.querySelector('[data-testid="videoPoster"] img, img[src*="video_thumb/"],img[src*="tweet_video_thumb/"]');
    const poster = image(v?.poster) || image(thumb?.currentSrc || thumb?.src) ||
      image(box.querySelector('[style*="video_thumb/"]')?.style.backgroundImage?.match(/url\(["']?([^"')]+)/)?.[1]);
    const rows = lookup(box, { id, index, count, poster });
    const sources = [v?.currentSrc, v?.src, ...[...box.querySelectorAll('source')].map((s) => s.src)];
    const ref = Zhiye.mediaKey(poster);
    const options = variants([...rows, ...sources.map((url) => ({ url }))]).filter((item) =>
      !ref || !Zhiye.mediaKey(item.url) || ref === Zhiye.mediaKey(item.url));
    const title = [v?.title, v?.getAttribute('aria-label'), box.getAttribute('aria-label'),
      text(box.closest('figure')?.querySelector('figcaption'))].map(Zhiye.mediaTitle).find(Boolean) || '';
    return { type: 'video', poster, options, title, index: index + 1 };
  }
  // The new X layout uses two plain status links in the same flex row.
  // Older pages use <time> and an /analytics link or a separate views label.
  function detailPlacement() {
    const id = route();
    if (!id) return null;
    const area = document.querySelector('[data-testid="primaryColumn"]') || document.querySelector('main') || document;
    const root = [...area.querySelectorAll(POST)].find((el) => pathId(postLink(el)) === id);
    if (!root) return null;
    const links = own(root, 'a[href*="/status/"]').filter((a) => pathId(a.href) === id &&
      !a.closest('div[lang][dir],[data-testid="tweetText"],' + RICH));
    const time = links.find((a) => a.querySelector('time') || /\d{1,2}:\d\d/.test(text(a)));
    if (!time) return null;
    const views = /浏览|观看|閱讀|查看|檢視|表示|조회|views?|vues?|visualizaciones|aufrufe|просмотр/i;
    let row = time.parentElement;
    for (let i = 0; row && row !== root && i < 6; i++, row = row.parentElement) {
      if (row.querySelector('article,video,[data-testid="tweetText"],[role="group"],[data-testid="tweetPhoto"]')) break;
      const second = links.find((a) => a !== time && row.contains(a) &&
        (a.pathname.includes('/analytics') || views.test(text(a)) || /\d/.test(text(a))));
      if (second || views.test(text(row))) {
        const players = boxes(root);
        return { row, players: players.length <= 4 ? players : [], root, id };
      }
    }
    return null;
  }
  function actionBar(root) {
    let best = null;
    let buttons = 0;
    for (const group of own(root, '[role="group"]')) {
      if (group.closest('[data-testid="tweetPhoto"],[data-testid="videoPlayer"],[data-testid="videoComponent"],figure')) continue;
      const count = group.querySelectorAll('button,[role="button"]').length;
      if (count >= 3 && count > buttons) {
        best = group;
        buttons = count;
      }
    }
    return best;
  }
  function feedPlacements() {
    if (route() || /^\/(?:messages|i\/chat)(?:\/|$)/.test(location.pathname)) return [];
    const area = document.querySelector('[data-testid="primaryColumn"]') || document.querySelector('main') || document;
    const placements = [];
    const seen = new Set();
    for (const root of area.querySelectorAll(POST)) {
      if (root.parentElement?.closest('article,' + QUOTE + ',[data-testid="placementTracking"],[role="dialog"]')) continue;
      const url = postLink(root);
      const id = pathId(url);
      if (!id || seen.has(id) || !Zhiye.xPage.test(url)) continue;
      const actions = actionBar(root);
      if (!actions?.parentElement) continue;
      seen.add(id);
      placements.push({ id, url, root, actions, row: actions.parentElement });
    }
    return placements;
  }
  function readPost(root) {
    if (!root?.isConnected) return null;
    if (!route() && root.closest('[data-testid="placementTracking"],[role="dialog"]')) return null;
    const note = collect(root);
    return note.blocks.length && note.url ? note : null;
  }
  function resolveButton(box) {
    const player = playerRoot(box);
    if (!player) return null;
    // The headline of an article is usually a sibling of the video body.
    const root = player.closest('article') || player.closest(VIEW) || player;
    const list = boxes(root);
    const i = list.indexOf(box);
    if (i < 0) return null;
    const note = collect(root, list);
    const clip = note.blocks.find((b) => b.type === 'video' && b.index === i + 1) || videoAt(box, note.id, i, list.length);
    return { id: note.id, count: list.length, ...clip, suggestedTitle: Zhiye.videoTitle(note, clip) };
  }
  function blockType(el) {
    if (el.matches('h1,h2,h3,h4,h5,h6,p,pre,blockquote,figcaption')) return el.localName;
    if (el.matches('li')) return el.parentElement?.matches('ol') ? 'ol' : 'ul';
    if (el.matches('[role="heading"]')) return 'h' + (Number(el.getAttribute('aria-level')) || 2);
    const kinds = {
      'header-one': 'h1', 'header-two': 'h2', 'header-three': 'h3', 'header-four': 'h4',
      'unordered-list-item': 'ul', 'ordered-list-item': 'ol', blockquote: 'blockquote',
      'code-block': 'pre', unstyled: 'p',
    };
    for (const cls of el.classList) if (cls.startsWith('longform-') && kinds[cls.slice(9)]) return kinds[cls.slice(9)];
    return '';
  }
  function formatted(el, current) {
    const style = { ...current };
    if (el.matches('strong,b') || /bold|[6-9]00/.test(el.style.fontWeight)) style.bold = true;
    if (el.matches('i,em') || el.style.fontStyle === 'italic') style.italic = true;
    if (el.matches('s,del,strike') || el.style.textDecoration.includes('line-through')) style.strike = true;
    if (el.matches('code')) style.code = true;
    if (el.matches('a[href]')) style.href = link(el.getAttribute('href'), location.href);
    return style;
  }
  function collect(root, players = boxes(root)) {
    const url = source(root);
    const id = pathId(url);
    const rich = own(root, RICH)[0] || (root.matches(RICH) ? root : null);
    const heading = own(root, '[data-testid="twitter-article-title"],[data-testid="twitterArticleTitle"],.longform-title,.x-article-title,h1')
      .find((el) => !rich?.contains(el));
    const title = rich ? text(heading) : '';
    const name = own(root, '[data-testid="User-Name"],[data-testid="UserName"],.x-article-author')[0];
    const handle = text(name).match(/@[\w]{1,15}/)?.[0] || url.match(/x\.com\/(\w+)\/status\//)?.[1]?.replace(/^/, '@') || '';
    const profile = handle && own(root, 'a[href]').find((a) =>
      a.pathname.toLowerCase() === '/' + handle.slice(1).toLowerCase() && text(a) && !text(a).startsWith('@'));
    const author = text(profile) || text(name?.querySelector('a')) || text(name).split(/[@·]/)[0].trim() || handle;
    const timeLabel = text(own(root, 'a[href*="/status/"]').find((a) => pathId(a.href) === id &&
      !a.closest('div[lang][dir],[data-testid="tweetText"]') && /\d{1,2}:\d\d/.test(text(a)))).slice(0, 65);
    const time = own(root, 'time[datetime]')[0]?.dateTime || '';
    const blocks = [];
    const bodyNodes = own(root, '[data-testid="tweetText"]');
    if (!rich && !bodyNodes.length) {
      const candidates = own(root, 'div[lang][dir],div[dir="auto"]').filter((el) =>
        !el.closest(SKIP + ',[role="group"],a,[data-testid="tweetPhoto"],[data-testid="videoPlayer"]') &&
        !isQuote(el, root) && !el.querySelector('time,article') && (el.hasAttribute('lang') || !el.querySelector('button')) && text(el));
      const fallback = candidates.find((el) => el.hasAttribute('lang')) ||
        candidates.sort((a, b) => text(b).length - text(a).length)[0];
      if (fallback) bodyNodes.push(fallback);
    }
    let current;
    const flush = () => {
      if (current && current.runs.some((r) => r.text.trim())) blocks.push(current);
      current = null;
    };
    function append(value, type, style) {
      if (!value || (!current && !value.trim())) return;
      if (current?.type !== type) flush();
      current ||= { type, runs: [] };
      const last = current.runs.at(-1);
      if (last && ['bold', 'italic', 'strike', 'code', 'href'].every((k) => last[k] === style[k])) last.text += value;
      else current.runs.push({ text: value, ...style });
    }
    function walk(el, active = false, type = 'p', style = {}) {
      if (el.nodeType === Node.TEXT_NODE) {
        if (active) append(el.data, type, style);
        return;
      }
      if (el.nodeType !== Node.ELEMENT_NODE || el.matches(SKIP) || el === heading) return;
      if (el !== root && (el.matches(QUOTE + ',article') || (el.matches('[role="link"]:not(a)') && isQuote(el, root)))) {
        const quoted = postLink(el);
        if (quoted) {
          flush();
          blocks.push({ type: 'blockquote', runs: [{ text: '查看引用的帖子', href: quoted }] });
        }
        return;
      }
      const index = players.indexOf(el);
      if (index !== -1) {
        flush();
        blocks.push(videoAt(el, id, index, players.length));
        return;
      }
      if (el.matches('img')) {
        const src = image(el.currentSrc) || image(el.src) || image(el.dataset.src);
        if (src && (/^https:\/\/pbs\.twimg\.com\/media\//.test(src) ||
          (rich && !/\/(?:profile_images|emoji|.*video_thumb|profile_banners)\//.test(src) && (active || el.closest('[data-testid="tweetPhoto"],figure'))))) {
          flush();
          blocks.push({ type: 'image', src, alt: el.alt || '' });
        } else if (active && el.alt && /emoji|twemoji/i.test(el.src + el.className)) append(el.alt, type, style);
        return;
      }
      if (el.matches('br') && active) { append('\n', type, style); return; }
      if (el.matches('hr,.longform-divider') && active) { flush(); blocks.push({ type: 'hr' }); return; }
      if (el.getAttribute('aria-hidden') === 'true' && !el.querySelector('img,video')) return;
      const start = rich ? el === rich : bodyNodes.includes(el);
      const reading = active || start;
      const kind = reading && blockType(el);
      const breakHere = start || kind || (active && el.matches('div,section,[data-block="true"]') && !el.matches('[data-offset-key]'));
      if (breakHere) flush();
      const nestedStyle = reading ? formatted(el, style) : style;
      const next = kind && !(kind === 'p' && ['ul', 'ol', 'blockquote', 'pre'].includes(type)) ? kind : type;
      for (const child of el.childNodes) walk(child, reading, next, nestedStyle);
      if (breakHere) flush();
    }
    walk(root);
    flush();
    return { id, url, title, author, handle, time, timeLabel, article: !!rich, blocks,
      truncated: !!own(root, '[data-testid="tweetTextShowMoreLink"],[data-testid="tweet-show-more"]')[0] ||
        bodyNodes.some((el) => [...el.querySelectorAll('button')].some((btn) => /显示更多|展开全文|Show more/i.test(text(btn)))) };
  }

  function readPage() {
    if (/^\/(?:messages|i\/chat)(?:\/|$)/.test(location.pathname)) return [];
    const area = document.querySelector('[data-testid="primaryColumn"]') || document.querySelector('main') || document;
    const rich = [...area.querySelectorAll(RICH)].find((el) => !el.closest('form,[role="textbox"],[contenteditable="true"]'));
    const article = rich?.closest(VIEW + ',article') || rich?.parentElement;
    const id = route();
    if (article && (!id || !postLink(article) || pathId(postLink(article)) === id || location.pathname.includes('/article/'))) {
      const note = collect(article);
      if (note.blocks.length) return [note];
    }
    let roots = [...area.querySelectorAll(POST)].filter((el) =>
      !el.parentElement?.closest('article,' + QUOTE + ',[data-testid="placementTracking"]'));
    if (id) {
      const match = roots.find((el) => pathId(postLink(el)) === id);
      const primary = roots.find((el) => !postLink(el) && el.querySelector('[data-testid="tweetText"],[data-testid="tweetPhoto"],video'));
      roots = match ? [match] : primary ? [primary] : [];
    } else {
      roots = roots.filter((el) => {
        const r = el.getBoundingClientRect();
        return r.bottom > 0 && r.top < innerHeight;
      }).sort((a, b) => {
        const distance = (node) => Math.abs(node.getBoundingClientRect().top - innerHeight * .18);
        return distance(a) - distance(b);
      }).slice(0, 12);
    }
    return roots.map((root) => collect(root)).filter((note) => note.blocks.length && note.url);
  }
  globalThis.ZhiyeCapture = Object.freeze({
    readPage, readPost, playerBox, playerRoot, resolveButton, detailPlacement, feedPlacements, PLAYER,
  });
  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (msg?.kind !== 'zy-read' || sender.id !== chrome.runtime.id) return;
    try { respond({ notes: readPage() }); }
    catch { respond({ error: '未能读出原文，请刷新 X 页面后重试。' }); }
  });
})();
