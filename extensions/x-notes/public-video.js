import './shared.js';

// If X server-rendered a public post before the page could observe its video
// metadata, ask public post services for the same post, without cookies.
const pending = new Map();
const responseLimit = 3_000_000;
const features = [
  'tfw_timeline_list:',
  'tfw_follower_count_sunset:true',
  'tfw_tweet_edit_backend:on',
  'tfw_refsrc_session:on',
  'tfw_fosnr_soft_interventions_enabled:on',
  'tfw_show_birdwatch_pivots_enabled:on',
  'tfw_show_business_verified_badge:on',
  'tfw_duplicate_scribes_to_settings:on',
  'tfw_use_profile_image_shape_enabled:on',
  'tfw_show_blue_verified_badge:on',
  'tfw_legacy_timeline_sunset:true',
  'tfw_show_gov_verified_badge:on',
  'tfw_show_business_affiliate_badge:on',
  'tfw_tweet_edit_frontend:on',
].join(';');

async function boundedJson(response) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > responseLimit) return;
  if (!response.body?.getReader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).length > responseLimit) return;
    return JSON.parse(text);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > responseLimit) {
        await reader.cancel().catch(() => {});
        return;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock?.();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function publicJson(url) {
  const response = await fetch(url, {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    signal: AbortSignal.timeout(7000),
  });
  if (!response.ok) return null;
  return boundedJson(response);
}

function syndicationVideos(post, id) {
  if (!post || String(post.id_str || '') !== id) return [];
  const media = post.mediaDetails || post.extended_entities?.media || [];
  const videos = media.filter((m) => m.type === 'video' || m.type === 'animated_gif' || m.video_info);
  if (!videos.length && post.video?.variants) videos.push(post.video);
  return videos
    .slice(0, 30)
    .map((m) => ({
      poster: Zhiye.image(m.media_url_https || m.poster),
      options: Zhiye.variants(m.video_info?.variants || m.variants).map((v) => ({
        ...v,
        title:
          [
            m.original_filename,
            m.original_file_name,
            m.originalFileName,
            m.originalFilename,
            m.video_info?.original_filename,
            m.additional_media_info?.title,
            m.additionalMediaInfo?.title,
            m.video_info?.title,
            m.title,
            v.title,
          ]
            .map(Zhiye.mediaTitle)
            .find(Boolean) || '',
      })),
    }))
    .filter((row) => row.options.length);
}

function fixTweetVideos(post, id) {
  const tweet = post?.tweet || post?.status;
  if (!tweet || String(tweet.id || '') !== id) return [];
  const media = tweet.media && typeof tweet.media === 'object' ? tweet.media : {};
  let videos = Array.isArray(media.videos) ? media.videos : [];
  if (!videos.length && Array.isArray(media.all)) {
    videos = media.all.filter((item) => item?.type === 'video' || item?.variants || item?.video_info);
  }
  return videos
    .slice(0, 30)
    .map((video) => ({
      poster: Zhiye.image(
        video.thumbnail_url || video.thumbnailUrl || video.thumbnail || video.media_url_https || video.poster || ''
      ),
      options: Zhiye.variants(
        Array.isArray(video.variants)
          ? video.variants
          : video.video_info?.variants || (video.url ? [video] : [])
      ),
    }))
    .filter((row) => row.options.length);
}

export async function publicVideos(id) {
  if (!/^\d{1,24}$/.test(id)) return [];
  if (pending.has(id)) return pending.get(id);
  const task = (async () => {
    try {
      const url = new URL('https://cdn.syndication.twimg.com/tweet-result');
      const token = (Number(id) / 1e15 * Math.PI).toString(36).replace(/[.0]/g, '');
      url.search = new URLSearchParams({ id, lang: 'en', features, token });
      const rows = syndicationVideos(await publicJson(url), id);
      if (rows.length) return rows;
    } catch {
      // Fall through to the second public source when X rejects or omits MP4.
    }
    try {
      return fixTweetVideos(await publicJson(new URL('https://api.fxtwitter.com/status/' + id)), id);
    } catch {
      return [];
    }
  })().catch(() => []).finally(() => pending.delete(id));
  pending.set(id, task);
  return task;
}
