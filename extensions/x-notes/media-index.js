// Page world. Keep only video names and renditions from X's own post responses, per document.
// Never copy request headers, post text, account data or complete responses to the extension.
(() => {
  const byPoster = new Map();
  const byPost = new Map();
  const names = new Map();
  function remember(map, key, value) {
    if (!key) return;
    map.delete(key);
    map.set(key, value);
    if (map.size > 500) map.delete(map.keys().next().value);
  }
  const mediaId = (src) => String(src || '').match(/\/(?:ext_tw_video|amplify_video|tweet_video)(?:_thumb)?\/([^/?#.]+)/)?.[1];
  const posterKey = (src) => String(src || '').split('?')[0].replace(/:\w+$/, '');
  function video(media) {
    const m = media?.media_info || media?.mediaInfo || media;
    const info = m?.video_info || m?.videoInfo || m;
    const list = info?.variants || info?.video_variants;
    if (!Array.isArray(list)) return null;
    const title = [media.original_filename, media.original_file_name, media.originalFileName,
      media.originalFilename, m.original_filename, m.originalFileName, info.original_filename,
      media.additional_media_info?.title, media.additionalMediaInfo?.title, m.additional_media_info?.title, info.title, m.title, media.title]
      .find((v) => typeof v === 'string' && v.trim())?.slice(0, 512);
    const urls = [];
    for (const v of list.slice(0, 40)) {
      const url = v?.url || v?.src;
      if (typeof url === 'string' && /^https:\/\/video(?:-s)?\.twimg\.com\/[^?#]+\.mp4(?:[?#]|$)/i.test(url)) {
        if (title) remember(names, url, title);
        urls.push({ url, bitrate: Number(v.bitrate || v.bit_rate) || 0 });
      }
    }
    const poster = m.preview_image?.original_img_url || m.original_img_url || m.poster ||
      m.media_url_https || media.media_url_https || m.thumbnail_url || m.posterImage || '';
    const id = mediaId(poster) || mediaId(urls[0]?.url) || media.id_str;
    if (urls.length) {
      remember(byPoster, posterKey(poster), urls);
      remember(byPoster, id, urls);
    }
    return { id, poster: posterKey(poster), urls };
  }
  function index(data) {
    if (!data || typeof data !== 'object') return;
    const stack = [data];
    let budget = 45000;
    while (stack.length && --budget > 0) {
      const obj = stack.pop();
      if (!obj || typeof obj !== 'object') continue;
      const legacy = obj.legacy || obj;
      const id = legacy.id_str || obj.rest_id;
      const media = legacy.extended_entities?.media || legacy.entities?.media || obj.media_entities;
      if (id && Array.isArray(media)) {
        const videos = media.map(video).filter(Boolean);
        if (videos.length) remember(byPost, String(id), videos);
      }
      if (obj.video_info || obj.videoInfo || obj.variants || obj.video_variants) video(obj);
      for (const child of Object.values(obj)) if (child && typeof child === 'object') stack.push(child);
    }
  }
  function relevant(value) {
    try {
      const u = new URL(value, location.href);
      return /^https:\/\/(?:(?:api|www|mobile)\.)?(?:x|twitter)\.com$/.test(u.origin) &&
        /^\/(?:i\/api\/)?graphql\/[^/]+\/(?:Tweet|Article|Home|UserTweets|UserMedia|SearchTimeline|Bookmarks|Likes|ListLatestTweets|CommunityTweets|ProfileSpotlights|Explore|Timeline)/.test(u.pathname);
    } catch { return false; }
  }
  function read(value) {
    try {
      if (typeof value === 'string' && value.length < 12_000_000) {
        if (!value.includes('variants')) return;
        value = JSON.parse(value);
      }
      index(value);
    } catch { /* X can change response types independently of the player. */ }
  }
  const fetchPost = window.fetch;
  if (fetchPost) {
    window.fetch = function (...args) {
      const pending = Reflect.apply(fetchPost, this, args);
      if (relevant(args[0]?.url || args[0])) {
        pending.then((r) => {
          if (r.ok && Number(r.headers.get('content-length') || 0) < 12_000_000) return r.clone().text().then(read);
        }).catch(() => {});
      }
      return pending;
    };
  }
  const open = XMLHttpRequest.prototype.open;
  function loaded() {
    try {
      if (this.status === 200 && relevant(this.responseURL)) read(this.response);
    } catch { /* Ignore non-JSON replies. */ }
  }
  XMLHttpRequest.prototype.open = function (...args) {
    const result = Reflect.apply(open, this, args);
    this.removeEventListener('load', loaded);
    if (relevant(args[1])) this.addEventListener('load', loaded, { once: true });
    return result;
  };

  // A player may be hydrated before the network observer starts. Use only media
  // fields on this player's own React props, never another post or application store.
  function playerMedia(el, query) {
    const id = mediaId(query.poster);
    const seen = new Set();
    function inspect(value, depth) {
      if (!value || typeof value !== 'object' || seen.has(value) || depth > 4 || seen.size > 140) return;
      seen.add(value);
      const found = video(value);
      if (found?.urls.length && (!id || !found.id || id === found.id)) return found.urls;
      for (const key of ['media', 'video', 'videoInfo', 'video_info', 'mediaInfo', 'media_info', 'source', 'config', 'playerConfig', 'videoConfig', 'mediaEntity', 'videoData']) {
        const match = inspect(value[key], depth + 1);
        if (match) return match;
      }
    }
    for (const node of [el.querySelector('video'), el]) {
      if (!node) continue;
      const key = Object.keys(node).find((k) => k.startsWith('__reactFiber$'));
      let fiber = key && node[key];
      for (let i = 0; fiber && i < 16; i++, fiber = fiber.return) {
        if (fiber.type === 'article') break;
        const result = inspect(fiber.memoizedProps, 0);
        if (result) return result;
      }
    }
  }
  document.addEventListener('zy-x-media-query', (event) => {
    try {
      if (!(event.target instanceof Element) || typeof event.detail !== 'string') return;
      const q = JSON.parse(event.detail);
      const key = mediaId(q.poster);
      let result = byPoster.get(posterKey(q.poster)) || byPoster.get(key);
      const videos = byPost.get(q.id);
      const item = videos?.[q.index];
      if (!result && item && videos.length === q.count && (!key || !item.id || key === item.id)) result = item.urls;
      if (!result?.length) result = playerMedia(event.target, q) || byPoster.get(key);
      if (result?.length) {
        const items = result.map((row) => ({ ...row, title: names.get(row.url) || '' }));
        event.target.dispatchEvent(new CustomEvent('zy-x-media-reply', { detail: JSON.stringify(items) }));
      }
    } catch { /* The isolated script can still use native <source> URLs. */ }
  }, true);
})();
