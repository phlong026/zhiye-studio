import './shared.js';

// If X server-rendered a public post before the page could observe its video
// metadata, ask the public embed service for the same post, without cookies.
const pending = new Map();
export async function publicVideos(id) {
  if (!/^\d{1,24}$/.test(id)) return [];
  if (pending.has(id)) return pending.get(id);
  const task = (async () => {
    const url = new URL('https://cdn.syndication.twimg.com/tweet-result');
    const token = (Number(id) / 1e15 * Math.PI).toString(36).replace(/[.0]/g, '');
    url.search = new URLSearchParams({ id, lang: 'en', token });
    const res = await fetch(url, {
      credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', signal: AbortSignal.timeout(7000),
    });
    if (!res.ok || Number(res.headers.get('content-length')) > 3_000_000) return [];
    const post = await res.json();
    if (String(post.id_str || '') !== id) return [];
    const media = post.mediaDetails || post.extended_entities?.media || [];
    const videos = media.filter((m) => m.type === 'video' || m.type === 'animated_gif' || m.video_info);
    if (!videos.length && post.video?.variants) videos.push(post.video);
    return videos.slice(0, 30).map((m) => ({
      poster: Zhiye.image(m.media_url_https || m.poster),
      options: Zhiye.variants(m.video_info?.variants || m.variants).map((v) => ({
        ...v, title: [m.original_filename, m.original_file_name, m.originalFileName, m.originalFilename, m.video_info?.original_filename,
          m.additional_media_info?.title, m.additionalMediaInfo?.title, m.video_info?.title, m.title, v.title].map(Zhiye.mediaTitle).find(Boolean) || '',
      })),
    }));
  })().catch(() => []).finally(() => pending.delete(id));
  pending.set(id, task);
  return task;
}
