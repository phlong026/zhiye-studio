// Used in the extension page, service worker and isolated content script only.
(() => {
  const xPage = /^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com\//i;
  function link(value, base) {
    if (typeof value !== 'string' || !value || value.length > 8192) return '';
    try {
      const u = new URL(value, base);
      if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return '';
      return u.href;
    } catch { return ''; }
  }
  function cdn(value, domain) {
    const url = link(value);
    return url.startsWith('https://' + domain + '.twimg.com/') ? new URL(url) : null;
  }
  function mp4(value) {
    const u = cdn(value, 'video') || cdn(value, 'video-s');
    if (!u || !/\.mp4$/i.test(u.pathname) || /(?:^|\/)(?:seg(?:ment)?[-_]?\d+|init)(?:\.|\/)/i.test(u.pathname)) return '';
    return u.href;
  }
  function image(value) {
    return cdn(value, 'pbs')?.href || '';
  }
  function original(value) {
    const u = cdn(value, 'pbs');
    if (!u) return '';
    if (/^\/media\//.test(u.pathname)) {
      u.pathname = u.pathname.replace(/:(small|medium|large|thumb|orig)$/, '');
      u.searchParams.set('name', 'orig');
    }
    return u.href;
  }
  function variants(items) {
    const unique = new Map();
    for (const item of (Array.isArray(items) ? items : []).slice(0, 50)) {
      const url = mp4(item?.url || item?.src);
      if (!url || unique.has(url)) continue;
      const size = new URL(url).pathname.match(/\/(\d{2,5})x(\d{2,5})\//);
      const width = Number(size?.[1]) || 0;
      const height = Number(size?.[2]) || 0;
      const bitrate = Math.max(0, Number(item.bitrate || item.bit_rate) || 0);
      const label = width ? width + ' × ' + height : bitrate ? Math.round(bitrate / 1000) + ' kbps' : 'MP4';
      unique.set(url, { url, width, height, bitrate, label, title: mediaTitle(item.title) });
    }
    return [...unique.values()].sort((a, b) => b.width * b.height - a.width * a.height || b.bitrate - a.bitrate);
  }
  const mediaKey = (value) => String(value || '').match(/\/(?:ext_tw_video|amplify_video|tweet_video)(?:_thumb)?\/([^/?#.]+)/)?.[1];
  function matchVideo(rows, block, count) {
    if (!Array.isArray(rows)) return [];
    const expected = mediaKey(block.poster);
    const identify = (item) => mediaKey(item?.poster) || mediaKey(item?.options?.[0]?.url);
    let row = expected && rows.find((item) => identify(item) === expected);
    if (!row && rows.length === count) {
      const candidate = rows[block.index - 1];
      if (!expected || !identify(candidate) || identify(candidate) === expected) row = candidate;
    }
    return variants(row?.options);
  }
  function mediaTitle(value) {
    if (typeof value !== 'string') return '';
    const name = value.slice(0, 1024).normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u200b\ufeff]/gu, ' ')
      .replace(/\s+/gu, ' ').trim().replace(/\.(?:mp4|mov|m4v|webm)$/i, '').trim();
    if (!name || /^(?:(?:播放|暂停|加载|观看)?视频(?:播放器|缩略图)?|(?:play |pause )?video(?: player| thumbnail)?|GIF|media|untitled|无标题)(?:\s*\d+)?$/i.test(name)) return '';
    return /^https?:\/\//i.test(name) ? '' : name;
  }

  function videoTitle(note, clip) {
    if (fileStem(clip.customTitle)) return mediaTitle(clip.customTitle);
    const direct = clip.options?.find((o) => o.title)?.title;
    const explicit = mediaTitle(direct) || mediaTitle(clip.title) || mediaTitle(note.title);
    if (explicit) return explicit;
    for (const block of note.blocks || []) {
      if (!/^(?:p|h[1-6]|ul|ol)$/.test(block.type)) continue;
      const raw = block.runs.map((run) => run.text).join('').replace(/(?:https?:\/\/|www\.)\S+/gi, ' ');
      for (const line of raw.split(/[\r\n]+/)) {
        const cleaned = line.replace(/^(?:\s*@[\w]{1,15}\s+)+/, '').trim();
        if (!/[\p{L}\p{N}]/u.test(cleaned)) continue;
        const sentence = cleaned.split(/[。！？!?]|\.(?:\s|$)/u)[0].trim();
        const title = mediaTitle(sentence || cleaned);
        if (title) return title;
      }
    }
    const person = note.handle || (note.author !== 'X' ? note.author : '');
    return person ? [person, note.id].filter(Boolean).join('-') : '';
  }

  // Leave room for the sequence number, extension and a browser conflict suffix.
  // Iterate Unicode code points so truncation does not split surrogate pairs.
  function fileStem(value) {
    const clean = mediaTitle(value).replace(/[\\/:*?"<>|]/g, ' ').replace(/\.{2,}/g, ' ')
      .replace(/\s+/gu, ' ').replace(/^[.\s]+|[.\s]+$/gu, '');
    let result = '', length = 0;
    for (const char of clean) {
      const n = char.codePointAt(0);
      length += n < 128 ? 1 : n < 2048 ? 2 : n < 65536 ? 3 : 4;
      if (length > 174 || result.length >= 100) break;
      result += char;
    }
    result = result.replace(/[.\s\u200d]+$/gu, '');
    if (!/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(result)) return '';
    return /^(?:con|nul|prn|aux|com[1-9]|lpt[1-9])(?:\.|$)/i.test(result) ? '_' + result : result;
  }
  function fileKey(id, index, title, count = 1) {
    const key = /^\d{1,30}$/.test(String(id)) ? String(id) : 'note';
    const number = Number.isSafeInteger(index) && index > 0 && index <= 9999 ? index : 1;
    const serial = String(number).padStart(2, '0');
    const stem = fileStem(title);
    if (stem) return stem + (count > 1 || number > 1 ? '-' + serial : '') + '.mp4';
    return 'X-' + key + '-video-' + serial + '.mp4';
  }
  globalThis.Zhiye = Object.freeze({ xPage, link, mp4, image, original, variants, mediaKey, matchVideo, mediaTitle, videoTitle, fileKey });
})();
