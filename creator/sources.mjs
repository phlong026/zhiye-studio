import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { privateIp } from '../server/platform/plugin-sdk/network.mjs';
import { parseFeed } from '../plugins/feed/collector.mjs';
import { nodeText, parseStaticHtml, selectAll } from '../plugins/declarative-web-page/collector.mjs';
import { collectWeChatAccount } from '../plugins/wechat-account/collector.mjs';
import wechat from '../plugins/wechat-account/manifest.json' with { type: 'json' };
import { collectXSearch } from '../plugins/x-search/collector.mjs';

const LIMIT = 20;
const MAX_BYTES = 2_000_000;
const TIMEOUT = 20_000;

function hostname(url) {
  return url.hostname.replace(/^\[|\]$|\.$/g, '');
}

function blocked(ip) {
  if (privateIp(ip)) return true;
  // Drop transition ranges as well as addresses outside global unicast.
  return isIP(ip) === 6 && (!/^[23][a-f0-9]{3}:/i.test(ip) || /^2002:|^2001::/i.test(ip));
}

function publicUrl(value, base) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096 || !URL.canParse(value, base)) return null;
  const url = new URL(value, base);
  const host = hostname(url);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
  if (
    isIP(host)
      ? blocked(host)
      : !host.includes('.') || /(?:^|\.)(?:localhost|localdomain|local|internal|home\.arpa)$/.test(host)
  )
    return null;
  url.hash = '';
  return url;
}

export function normalizeSource(input) {
  const type = input?.type;
  if (!['rss', 'web', 'wechat', 'x'].includes(type)) throw new Error('请选择 RSS、网页、公众号或 X 来源');
  let value = typeof input.value === 'string' ? input.value.trim() : '';
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!value || /[\r\n\0]/.test(value)) throw new Error('请填写单个来源地址、账号或搜索词');
  if (name.length > 120) throw new Error('来源名称最多 120 字');
  let fallback = value.slice(0, 120);
  if (type === 'rss' || type === 'web') {
    const url = publicUrl(value);
    if (!url) throw new Error('请输入公开 HTTP(S) 地址，不支持本机、内网或含账号密码的链接');
    fallback = url.hostname;
    value = url.href;
  } else if (type === 'wechat') {
    if (value.length > 300) throw new Error('公众号标识或链接最多 300 字');
    if (value.includes('://') || value.includes('/')) {
      const url = publicUrl(value);
      if (
        url?.hostname !== 'mp.weixin.qq.com' ||
        url.port ||
        !((url.pathname.startsWith('/s/') && url.pathname.length > 3) || (url.pathname === '/s' && url.search))
      ) {
        throw new Error('请输入公众号名称、微信号、原始 ID 或微信文章链接');
      }
      value = url.href;
      fallback = '微信公众号';
    }
  } else if (value.length > 2000 || (value.startsWith('@') && !/^@[a-zA-Z0-9_]{1,15}$/.test(value))) {
    throw new Error('请输入有效的 @账号 或不超过 2000 字的 X 搜索词');
  }
  return { type, name: name || fallback, value };
}

const KEY_NAMES = { wechat: 'STUDIO_WECHAT_KEY', x: 'STUDIO_X_KEY' };

function providerKey(type, keys) {
  return (keys?.[type] ?? process.env[KEY_NAMES[type]])?.trim();
}

export function providerStatus(keys) {
  return { wechat: Boolean(providerKey('wechat', keys)), x: Boolean(providerKey('x', keys)) };
}

function request(url, { body, ...options }) {
  const client = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.request(url, options, resolve);
    req.on('error', reject);
    req.end(body);
  });
}

class SourceRequestError extends Error {}

// Preserve the original Host and TLS name while pinning connections to this hop's checked addresses.
async function download(value, init, options, authenticated = false) {
  let url = publicUrl(String(value));
  const { signal, maxBytes } = options;
  for (let hop = 0; hop <= 3; hop++) {
    if (!url) throw new Error('来源或重定向地址为本机、内网或无效链接');
    const host = hostname(url);
    const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await options.lookup(host, { all: true });
    if (!addresses.length || addresses.some(({ address }) => blocked(address)))
      throw new Error('来源解析到本机、内网或保留地址');
    signal.throwIfAborted();
    const response = await options.request(url, {
      ...init,
      agent: false,
      signal,
      headers: { 'user-agent': 'JianziStudio/1.0', 'accept-encoding': 'identity', ...init.headers },
      lookup(_host, { all }, done) {
        if (all) done(null, addresses);
        else done(null, addresses[0].address, addresses[0].family);
      },
    });
    const { statusCode: status, headers } = response;
    try {
      if (status >= 300 && status < 400) {
        if (authenticated) throw new SourceRequestError('带密钥的请求禁止重定向');
        url = publicUrl(headers.location, url);
        continue;
      }
      if (status === 401 || status === 403) throw new SourceRequestError('来源拒绝访问，请检查授权或接口密钥');
      if (status === 429) throw new SourceRequestError('来源请求频率受限，请稍后重试');
      if (status < 200 || status >= 300) throw new SourceRequestError('来源返回 HTTP ' + status);
      if (Number(headers['content-length']) > maxBytes) throw new Error('响应超过大小限制');
      if (headers['content-encoding'] && headers['content-encoding'] !== 'identity')
        throw new Error('来源返回了不支持的压缩内容');
      const chunks = [];
      let size = 0;
      for await (const chunk of response) {
        size += chunk.length;
        if (size > maxBytes) throw new Error('响应超过大小限制');
        chunks.push(chunk);
      }
      return { url, text: Buffer.concat(chunks).toString('utf8'), status, type: headers['content-type'] || '' };
    } finally {
      response.destroy();
    }
  }
  throw new Error('来源重定向次数过多');
}

async function providerItems({ type, value }, options) {
  const isX = type === 'x';
  const variable = KEY_NAMES[type];
  const apiKey = providerKey(type, options.keys);
  if (!apiKey) throw new Error('请配置 ' + variable + (isX ? '（TwitterAPI.io）' : '（大佳拉）'));
  let networkError;
  async function fetchImpl(url, init) {
    try {
      const result = await download(url, init, options, true);
      return {
        ok: true,
        status: result.status,
        async json() {
          const data = JSON.parse(result.text);
          if (isX && !Array.isArray(data?.tweets)) throw new Error('推文列表格式错误');
          return data;
        },
      };
    } catch (error) {
      networkError = error;
      throw error;
    }
  }
  try {
    if (isX) {
      const query = value.startsWith('@') ? 'from:' + value.slice(1) : value;
      return await collectXSearch({ query, limit: LIMIT }, { apiKey }, undefined, fetchImpl);
    }
    const identifierType =
      value.startsWith('http://') || value.startsWith('https://')
        ? 'url'
        : value.startsWith('gh_')
          ? 'ghid'
          : /^[a-zA-Z][\w-]*$/.test(value)
            ? 'wxid'
            : 'nickname';
    const endpoint = wechat.configuration.properties.endpoint.default;
    return await collectWeChatAccount(
      { identifier: value, identifierType, limit: LIMIT },
      { apiKey, endpoint },
      undefined,
      fetchImpl
    );
  } catch (error) {
    // Provider errors may echo the request, including the account key.
    if (networkError instanceof SourceRequestError) throw networkError;
    if (networkError) throw new Error('连接采集服务失败，请检查网络和平台配置');
    if (error.code === 'AUTH_REQUIRED') throw new Error('平台鉴权失败，请检查 ' + variable);
    if (error.code === 'RATE_LIMITED') throw new Error('平台接口请求频率受限，请稍后重试');
    if (isX && error.code === 'OUTPUT_INVALID') return [];
    throw new Error('平台采集失败，请检查服务额度、来源和接口状态');
  }
}

function feedDetails(block) {
  const body = block.match(/<(description|summary|content:encoded|content)\b[^>]*>([\s\S]*?)<\/\1>/i)?.[2] || '';
  const author = block.match(/<(author|dc:creator)\b[^>]*>([\s\S]*?)<\/\1>/i)?.[2] || '';
  const image = block.match(/<image>\s*(https:\/\/[^<\s]+)\s*<\/image>/i)?.[1];
  const html = body
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&#34;', '"')
    .replaceAll('&quot;', '"');
  const root = parseStaticHtml(html);
  const summary = nodeText(root).split('查看全文')[0].trim();
  const details = { summary, author: nodeText(parseStaticHtml(author.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'))) };
  const candidates = [image, ...selectAll(root, 'img').map((node) => node.attrs.src)];
  for (const src of candidates) {
    const safe = publicUrl(src);
    if (safe?.protocol === 'https:' && !safe.port && ['img.ithome.com', 's3.ifanr.com'].includes(safe.hostname)) {
      details.imageUrl = safe.href;
      break;
    }
  }
  return details;
}

function feedItems({ text, url }) {
  // The feed plugin removes angle brackets before we can recover the original
  // HTML. Carry the entry's offset in its summary through URL filtering/dedup.
  const offsets = [];
  const indexed = text.replace(/<(?:item|entry)\b[^>]*>/gi, (tag, offset) => {
    offsets.push(offset);
    return tag + '<description>' + (offsets.length - 1) + '</description>';
  });
  return parseFeed(indexed, url.href)
    .slice(0, LIMIT)
    .map((item) => {
      const index = Number(item.summary);
      const details = feedDetails(text.slice(offsets[index], offsets[index + 1]));
      return { ...item, ...details };
    });
}

function pageItems({ text, url, type }) {
  if (type && !/^(?:text\/(?:html|plain)|application\/xhtml\+xml)\b/i.test(type))
    throw new Error('网页来源需要 HTML 或纯文本');
  const root = parseStaticHtml(text);
  const main = selectAll(root, 'main')[0] || selectAll(root, 'body')[0] || root;
  for (const navigation of [...selectAll(main, 'nav'), ...selectAll(main, 'footer')]) navigation.children = [];
  const articles = selectAll(main, 'article');
  const date = (node) => selectAll(node, 'time')[0]?.attrs.datetime;
  const meta = (name) =>
    selectAll(root, 'meta').find(({ attrs }) => (attrs.name || attrs.property) === name)?.attrs.content;
  const textOf = (node) => (node ? nodeText(node) : '');
  if (articles.length !== 1) {
    const headings = articles.length
      ? []
      : ['h2', 'h3', 'h4'].flatMap((tag) => selectAll(main, tag)).filter((node) => selectAll(node, 'a[href]').length);
    const rows = articles.length ? articles : headings.length > 1 ? headings : selectAll(main, 'li');
    const separateCards = rows === headings && new Set(headings.map((node) => node.parent)).size === headings.length;
    const items = [];
    for (const row of rows) {
      const link = selectAll(row, 'a[href]').find((a) => textOf(a) && !a.attrs.href.startsWith('#'));
      const target = publicUrl(link?.attrs.href, url);
      if (target && target.href !== url.href) {
        const card = separateCards ? row.parent : row;
        items.push({
          title: textOf(link),
          url: target.href,
          summary: textOf(selectAll(card, 'p')[0]),
          publishedAt: date(card),
        });
      }
    }
    if (items.length > 1) return items;
  }
  const body = articles[0] || main;
  const title = textOf(selectAll(body, 'h1')[0]) || meta('og:title') || textOf(selectAll(root, 'title')[0]);
  const summary = selectAll(body, 'p').map(nodeText).join('\n') || meta('description') || textOf(body);
  if (!summary) throw new Error('没有找到静态网页正文，请检查页面是否需要登录或运行脚本');
  return [
    {
      title: title || url.hostname,
      url: url.href,
      summary,
      author: meta('author'),
      publishedAt: meta('article:published_time') || date(body),
    },
  ];
}

async function readSource(source, options) {
  if (source.type === 'x' || source.type === 'wechat') return providerItems(source, options);
  const page = await download(source.value, {}, options);
  return source.type === 'rss' ? feedItems(page) : pageItems(page);
}

export async function collectSource(input, options = {}) {
  const source = normalizeSource(input);
  const controller = new AbortController();
  const timeout = Math.min(options.timeoutMs || TIMEOUT, TIMEOUT);
  const timer = setTimeout(() => controller.abort(new Error('来源请求超时')), timeout);
  const { signal } = controller;
  try {
    const pending = readSource(source, {
      signal,
      keys: options.keys,
      request: options.request || request,
      lookup: options.lookup || lookup,
      maxBytes: Math.min(options.maxBytes || MAX_BYTES, MAX_BYTES),
    });
    const items = await Promise.race([
      pending,
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
    ]);
    const result = new Map();
    const received = new Date().toISOString();
    for (const item of items) {
      const url = publicUrl(item.url)?.href;
      if (!url || !item.title || result.has(url)) continue;
      const date = Date.parse(item.publishedAt);
      result.set(url, {
        title: String(item.title).slice(0, 500),
        url,
        ...(item.imageUrl && { imageUrl: item.imageUrl }),
        summary: String(item.summary || '').slice(0, 6000),
        author: String(item.author || source.name).slice(0, 120),
        publishedAt: Number.isFinite(date) ? new Date(date).toISOString() : received,
      });
      if (result.size >= LIMIT) break;
    }
    return [...result.values()];
  } finally {
    clearTimeout(timer);
  }
}
