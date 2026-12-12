import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { collectSource, normalizeSource, providerStatus } from '../sources.mjs';

const feed = { type: 'rss', value: 'https://news.example.org/feed' };
const web = { type: 'web', value: 'https://news.example.org/' };
const addresses = [{ address: '93.184.216.34', family: 4 }];
const lookup = async () => addresses;
function response(text, statusCode = 200, headers = {}) {
  return Object.assign(Readable.from([Buffer.from(text)]), { statusCode, headers });
}
function fixture(text) {
  return { lookup, request: async () => response(text, 200, { 'content-type': 'text/html' }) };
}

test('规范化来源，拒绝本机、私网、保留地址和非公开链接', () => {
  assert.deepEqual(normalizeSource({ ...feed, name: ' 新闻 ', value: ' https://NEWS.example.org/feed#top ' }), {
    ...feed,
    name: '新闻',
  });
  assert.equal(normalizeSource(web).name, 'news.example.org');
  assert.equal(normalizeSource({ type: 'x', value: ' @openai ' }).value, '@openai');
  assert.equal(normalizeSource({ type: 'wechat', value: '微信派' }).name, '微信派');
  for (const value of [
    'ftp://example.org',
    'https://name:secret@example.org',
    'file:///etc/passwd',
    'http://localhost./',
    'http://router.local',
    'http://127.1/',
    'http://2130706433',
    'http://10.1.1.1',
    'http://169.254.169.254',
    'http://[::1]',
    'http://[::ffff:192.168.0.1]',
    'http://[fc00::1]',
  ]) {
    assert.throws(() => normalizeSource({ ...feed, value }), { name: 'Error' });
  }
  for (const input of [
    null,
    {},
    { type: 'x', value: '' },
    { type: 'x', value: '@' },
    { type: 'wechat', value: 'https://mp.weixin.qq.com.example.org/s/abc' },
    { type: 'unknown', value: 'a' },
  ]) {
    assert.throws(() => normalizeSource(input));
  }
});

test('复用见字 RSS 和 Atom 解析器，去重，保留来源，归一时间，拒绝不安全条目', async () => {
  const xml = `<rss><channel>
    <item><title>新消息</title><link>https://news.example.org/1?utm_source=rss</link><description>梗概</description><pubDate>Sat, 12 Dec 2026 10:00:00 +0800</pubDate></item>
    <item><title>重复</title><link>https://news.example.org/1</link></item>
    <item><title>本机</title><link>http://localhost/private</link></item>
  </channel></rss>`;
  const items = await collectSource({ ...feed, name: '日报' }, fixture(xml));
  assert.deepEqual(items, [
    {
      title: '新消息',
      url: 'https://news.example.org/1',
      summary: '梗概',
      author: '日报',
      publishedAt: '2026-12-12T02:00:00.000Z',
    },
  ]);
  const [entry] = await collectSource(
    feed,
    fixture('<feed><entry><title>新文章</title><link href="https://news.example.org/b"/></entry></feed>')
  );
  assert.equal(entry.url, 'https://news.example.org/b');
  assert.equal(new Date(entry.publishedAt).toISOString(), entry.publishedAt);
  await assert.rejects(collectSource(feed, fixture('<body>请求失败</body>')), /RSS|Atom/);
});

test('单篇网页采用正文、作者与发布时间，多条新闻列表保留相对链接', async () => {
  const [article] = await collectSource(
    web,
    fixture(`<title>站名</title><meta name="author" content="小张">
    <article><h1>正文题目</h1><time datetime="2026-12-12"></time>
    <script>不会显示</script><p>段落一 &amp; 二</p></article>`)
  );
  assert.equal(article.title, '正文题目');
  assert.equal(article.author, '小张');
  assert.equal(article.publishedAt, '2026-12-12T00:00:00.000Z');
  assert.match(article.summary, /段落一 & 二/);
  assert.doesNotMatch(article.summary, /不会显示/);
  const links = await collectSource(
    web,
    fixture(`<main>
    <article><h2><a href="/a">第一篇</a></h2><p>开头</p></article>
    <article><h2><a href="/b">第二篇</a></h2></article>
    <article><a href="javascript:alert(1)">无效</a></article></main>`)
  );
  assert.deepEqual(
    links.map((i) => i.url),
    ['https://news.example.org/a', 'https://news.example.org/b']
  );
  assert.equal(links[0].summary, '开头');
});

test('重定向逐跳验证全部 DNS 地址并固定连接，拒绝混合内网解析', async () => {
  const visited = [];
  await assert.rejects(
    collectSource(web, {
      lookup: async (host) =>
        host === 'other.example.org' ? [...addresses, { address: '192.168.1.5', family: 4 }] : addresses,
      request: async (url, options) => {
        visited.push(url.hostname);
        assert.equal(options.agent, false);
        options.lookup(url.hostname, { all: true }, (err, targets) => {
          assert.ifError(err);
          assert.deepEqual(targets, addresses);
        });
        return response('', 302, { location: 'https://other.example.org/' });
      },
    }),
    /内网|私网/
  );
  assert.deepEqual(visited, ['news.example.org']);
});

test('流式响应超出上限、请求超时和循环重定向都会显式失败', async () => {
  await assert.rejects(collectSource(web, { ...fixture('A'.repeat(1025)), maxBytes: 1024 }), /超过|过大/);
  await assert.rejects(collectSource(web, { lookup: () => new Promise(() => {}), timeoutMs: 15 }), /超时/);
  await assert.rejects(
    collectSource(web, { lookup, request: async () => response('', 301, { location: web.value }) }),
    /重定向/
  );
});

test('缺少服务配置时指明环境变量，不联网', async () => {
  const keys = { wechat: '', x: '' };
  assert.deepEqual(providerStatus(keys), { wechat: false, x: false });
  await assert.rejects(collectSource({ type: 'x', value: '科技' }, { keys }), /STUDIO_X_KEY/);
  await assert.rejects(collectSource({ type: 'wechat', value: '科技' }, { keys }), /STUDIO_WECHAT_KEY/);
});

test('公众号和 X 调用原插件；传入平台所需参数，仅返回可公开字段', async (t) => {
  const key = 'mock-' + t.name.length;
  const keys = { wechat: key, x: key };
  assert.deepEqual(providerStatus(keys), { wechat: true, x: true });
  const article = 'https://mp.weixin.qq.com/s/example';
  for (const [value, field] of [
    [article, 'url'],
    ['微信派', 'nickname'],
    ['gh_1234', 'ghid'],
    ['WeixinPai', 'wxid'],
  ]) {
    const [item] = await collectSource(
      { type: 'wechat', value },
      {
        keys,
        lookup,
        request: async (url, options) => {
          assert.equal(url.hostname, 'www.dajiala.com');
          const data = JSON.parse(options.body);
          assert.equal(data[field], value);
          assert.equal(data.key, key);
          return response(JSON.stringify({ code: 0, nickname: '微信派', data: [{ title: '新文章', url: article }] }));
        },
      }
    );
    assert.equal(item.author, '微信派');
    assert.equal(item.raw, undefined);
  }
  for (const [value, query] of [
    ['@openai', 'from:openai'],
    ['科技 资讯', '科技 资讯'],
  ]) {
    const [item] = await collectSource(
      { type: 'x', value },
      {
        keys,
        lookup,
        request: async (url, options) => {
          assert.equal(url.hostname, 'api.twitterapi.io');
          assert.equal(url.searchParams.get('query'), query);
          assert.equal(options.headers['x-api-key'], key);
          return response(JSON.stringify({ tweets: [{ text: 'hello', author: { userName: 'openai' }, id: '123' }] }));
        },
      }
    );
    assert.equal(item.url, 'https://x.com/openai/status/123');
    assert.equal(item.raw, undefined);
  }
});

test('带密钥请求不跟随跳转，错误不包含服务端回显', async (t) => {
  const key = 'test-only-' + t.name.length;
  const keys = { wechat: key, x: key };
  for (const type of ['wechat', 'x']) {
    let calls = 0;
    await assert.rejects(
      collectSource(
        { type, value: '新闻' },
        {
          keys,
          lookup,
          request: async () => {
            calls++;
            return response('', 307, { location: 'https://redirect.example.org' });
          },
        }
      ),
      /重定向/
    );
    assert.equal(calls, 1);
    await assert.rejects(
      collectSource(
        { type, value: '新闻' },
        { ...fixture(JSON.stringify({ code: 104, status: 'error', msg: key })), keys }
      ),
      (error) => !String(error).includes(key)
    );
  }
});

test('保留 RSS 作者和官方配图，清理转义 HTML 及 CDATA，重复条目不串图', async () => {
  const items = await collectSource(
    feed,
    fixture(`<rss><channel>
    <item><title>新消息</title><link>https://news.example.org/1</link><author>记者</author>
      <description>&lt;p class="ad"&gt;正文一&lt;/p&gt;&lt;img src="https://img.ithome.com/photo.jpg"&gt;</description></item>
    <item><title>重复</title><link>https://news.example.org/1</link></item>
    <item><title>视频</title><link>https://news.example.org/2</link><dc:creator>编辑</dc:creator>
      <image>https://s3.ifanr.com/photo.jpg</image><description><![CDATA[<p>正文二</p>]]></description></item>
    <item><title>无图</title><link>https://news.example.org/3</link>
      <description>介绍&lt;a href=&#34;https://example.org/&#34;&gt;查看全文&lt;/a&gt;&lt;img src="https://img.ithome.com.example.org/p"&gt;</description></item>
  </channel></rss>`)
  );
  assert.equal(items[0].summary, '正文一');
  assert.equal(items[0].author, '记者');
  assert.equal(items[0].imageUrl, 'https://img.ithome.com/photo.jpg');
  assert.equal(items[1].summary, '正文二');
  assert.equal(items[1].author, '编辑');
  assert.equal(items[1].imageUrl, 'https://s3.ifanr.com/photo.jpg');
  assert.equal(items[2].summary, '介绍');
  assert.equal(items[2].imageUrl, undefined);
});

test('列表页优先提取标题链接，省略年份导航', async () => {
  const items = await collectSource(
    web,
    fixture(`<main><ul>
    <li><a href="/2026">2026</a></li><li><a href="/2025">2025</a></li>
  </ul><section><h2><a href="/one">一篇文章</a></h2><h2><a href="/two">另一篇文章</a></h2></section></main>`)
  );
  assert.deepEqual(
    items.map((i) => i.title),
    ['一篇文章', '另一篇文章']
  );
});

test('临时密钥优先，异常不会暴露请求内容', async () => {
  const key = 'temporary-for-test';
  await assert.rejects(
    collectSource(
      { type: 'x', value: '@example' },
      {
        keys: { x: key },
        lookup,
        request: async () => {
          throw new Error(key);
        },
      }
    ),
    (e) => !String(e).includes(key) && !String(e).includes('STUDIO_X_KEY')
  );
});

test('网页列表保留同一卡片的时间和摘要，拒绝把导航当作正文列表', async () => {
  const cards = await collectSource(
    web,
    fixture(`<main>
    <div><h2><a href="/a">新闻 A</a></h2><time datetime="2026-11-10"></time><p>概要 A</p></div>
    <div><h2><a href="/b">新闻 B</a></h2><time datetime="2026-11-11"></time><p>概要 B</p></div>
  </main>`)
  );
  assert.equal(cards[0].publishedAt, '2026-11-10T00:00:00.000Z');
  assert.equal(cards[1].summary, '概要 B');
  const article = await collectSource(
    web,
    fixture(`<body><nav><ul>
    <li><a href="/topic">专题</a></li><li><a href="/archive">过刊</a></li>
  </ul></nav><h1>文章标题</h1><p>正文内容</p></body>`)
  );
  assert.equal(article.length, 1);
  assert.equal(article[0].title, '文章标题');
});

test('服务未返回推文列表时报告错误，有效空列表返回零条', async () => {
  const input = { type: 'x', value: '科技' };
  const keys = { x: 'mock-test' };
  await assert.rejects(collectSource(input, { ...fixture('{}'), keys }), /采集失败/);
  assert.deepEqual(await collectSource(input, { ...fixture('{"tweets":[]}'), keys }), []);
});
