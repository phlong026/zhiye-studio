import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { normalize, format } from '../x-notes/layout.js';
const { JSDOM } = createRequire(import.meta.url)('jsdom');
const load = (file) => readFileSync(new URL('../x-notes/' + file, import.meta.url), 'utf8');
const post = (id, body) => '<article data-testid="tweet"><div data-testid="User-Name"><a href="/writer">编辑小周</a><span>@writer</span><a href="/writer/status/' + id + '"><time datetime="2026-12-12T12:00:00Z"></time></a></div>' + body + '</article>';
const photo = '<div data-testid="tweetPhoto"><img alt="院子" src="https://pbs.twimg.com/media/abc?format=jpg&amp;name=small"></div>';
const player = (id) => '<div data-testid="tweetPhoto"><div data-testid="videoComponent"><div data-testid="videoPlayer"><video src="blob:https://x.com/123" poster="https://pbs.twimg.com/ext_tw_video_thumb/' + id + '/a.jpg?name=small"></video></div></div></div>';
const mp4 = (id, size = '1280x720') => 'https://video.twimg.com/ext_tw_video/' + id + '/vid/' + size + '/video.mp4?tag=1';
const media = (id) => ({
  type: 'video', media_url_https: 'https://pbs.twimg.com/ext_tw_video_thumb/' + id + '/a.jpg',
  video_info: { variants: [
    { url: mp4(id, '320x180'), bitrate: 280000 },
    { url: 'https://video.twimg.com/' + id + '/pl/index.m3u8' },
    { url: mp4(id), bitrate: 2100000 },
  ] },
});
const payload = { data: { tweet: { rest_id: '123', legacy: { extended_entities: { media: [media(41), media(42)] } } } } };
const graphql = 'https://x.com/i/api/graphql/hash/TweetDetail?features=1';
const buttons = '[data-zy-x-download]';
const tick = () => new Promise((resolve) => setImmediate(resolve));
const stats = (id = '123', views = '7,295 Views') =>
  '<div class="stats"><a href="/writer/status/' + id + '"><time datetime="2026-12-24T21:00:00Z">9:00 PM</time></a>' +
  '<span>·</span><a href="/writer/status/' + id + '/analytics">' + views + '</a></div>';

async function page(t, body, path = '/writer/status/123', data = payload, sendMessage, setup) {
  const dom = new JSDOM('<main>' + body + '</main>', { url: 'https://x.com' + path, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  t.after(() => { w.dispatchEvent(new w.Event('pagehide')); w.close(); });
  setup?.(w);
  const messages = [];
  const handlers = [];
  const gestures = {};
  const add = w.document.addEventListener.bind(w.document);
  w.document.addEventListener = (type, fn, ...args) => {
    if (gestures[type]) gestures[type].push(fn);
    else gestures[type] = [fn];
    return add(type, fn, ...args);
  };
  w.chrome = {
    runtime: {
      id: 'test',
      onMessage: { addListener(fn) { handlers.push(fn); } },
      sendMessage(message) {
        messages.push(message);
        return sendMessage ? sendMessage(message) : Promise.resolve({ id: 1 });
      },
    },
  };
  w.fetch = async () => Response.json(data);
  w.eval(load('media-index.js'));
  const response = await w.fetch(graphql);
  assert.deepEqual(await response.json(), data, 'X must still be able to consume its own response');
  await new Promise((resolve) => setTimeout(resolve, 12));
  for (const file of ['shared.js', 'capture.js', 'inline.js']) w.eval(load(file));
  const receive = (message, sender = { id: 'test' }) => {
    let result;
    for (const handler of handlers) {
      handler(message, sender, (value) => {
        if (result === undefined) result = value;
      });
    }
    return result;
  };
  const read = () => {
    const result = receive({ kind: 'zy-read' });
    assert(!result.error, result.error);
    return result.notes.map((item) => normalize(item)).filter(Boolean);
  };
  const frame = () => new Promise((done) => w.requestAnimationFrame(() => w.requestAnimationFrame(done)));
  const press = (type, target, key = '') => {
    for (const handler of gestures[type] || [])
      handler({
        type, target, key, isTrusted: true, preventDefault() {}, stopPropagation() {},
      });
  };
  return { w, doc: w.document, read, frame, messages, receive, press };
}

test('选中详情页主帖，多条视频独立匹配，过滤回复、引用、控件和 m3u8', async (t) => {
  const { read, doc, frame, messages, w } = await page(t, post(101, '<div data-testid="tweetText">别人的帖子</div>') +
    post(123, '<div data-testid="tweetText">检查<strong>原文</strong><br>图文混排<img src="https://abs.twimg.com/emoji/a.svg" alt="🌴"></div>' +
    photo + player(42) + player(41) + '<div data-testid="quoteTweet">' + post(456, player(44) + photo) + '</div>') + post(124, photo));
  const notes = read();
  assert.equal(notes.length, 1);
  const n = notes[0];
  assert.equal(n.author, '编辑小周');
  assert.equal(n.handle, '@writer');
  assert.equal(n.images, 1);
  assert.equal(n.videos, 2);
  assert.match(format(n), /检查<strong>原文<\/strong><br>图文混排🌴/);
  assert.doesNotMatch(format(n), /别人的帖子|下载视频|\.m3u8|blob:/);
  assert.equal(n.blocks[2].options[0].url, mp4(42));
  assert.equal(n.blocks[3].options[0].url, mp4(41));
  assert.equal(n.blocks[3].options.length, 2);
  await frame();
  const controls = [...doc.querySelectorAll(buttons)];
  assert.equal(controls.length, 3, '主帖两段视频，引用帖一段视频');
  assert.equal(w.ZhiyeCapture.resolveButton(controls[2].parentElement).id, '456');
  const current = w.ZhiyeCapture.resolveButton(controls[1].parentElement);
  assert.equal(current.index, 2);
  assert.equal(current.options[0].url, mp4(41));
  controls[0].click();
  assert.equal(messages.length, 0, 'scripted clicks do not download');
});

test('长文保留标题、图文视频交替、格式、列表、代码和超链接', async (t) => {
  const { read } = await page(t, '<div data-testid="twitterArticleReadView"><h1>如何做庭院</h1><div data-testid="twitterArticleRichTextView">' +
    '<div class="longform-header-two">第一步</div><p>段落 <a href="https://example.org"><em>来源</em></a></p>' + photo +
    '<p>窗边</p>' + player(41) + '<blockquote><p>保留视野</p></blockquote><ol><li>甲</li><li><strong>乙</strong></li></ol><pre>if (x &lt; 3)</pre>' +
    '<hr><p>结尾</p></div><button>关注</button></div>', '/i/article/888');
  const [note] = read();
  assert.equal(note.title, '如何做庭院');
  assert.equal(note.id, '888');
  assert.deepEqual(note.blocks.map((b) => b.type), ['h2', 'p', 'image', 'p', 'video', 'blockquote', 'ol', 'ol', 'pre', 'hr', 'p']);
  assert.match(format(note), /<a href="https:\/\/example.org\/".*<em>来源<\/em><\/a>/);
  assert.match(format(note), /<ol><li>甲<\/li><li><strong>乙<\/strong><\/li><\/ol>/);
  assert.match(format(note), /if \(x &lt; 3\)/);
  assert.match(format(note, null, false), /窗边[\s\S]+视频 01[\s\S]+保留视野/);
});

test('动态加载、移除和复用播放器不会产生重复按钮', async (t) => {
  const { w, doc, frame } = await page(t, post(123, '<div data-testid="tweetText">动态</div>'), '/home');
  const el = doc.querySelector('article');
  assert.equal(el.querySelectorAll(buttons).length, 0);
  el.insertAdjacentHTML('beforeend', player(41));
  await frame();
  const btn = el.querySelector(buttons);
  assert(btn);
  el.querySelector('video').poster = 'https://pbs.twimg.com/ext_tw_video_thumb/42/a.jpg';
  assert.equal(w.ZhiyeCapture.resolveButton(btn.parentElement).options[0].url, mp4(42));
  el.querySelector('[data-testid="videoComponent"]').remove();
  await frame();
  assert.equal(el.querySelectorAll(buttons).length, 0);
  el.insertAdjacentHTML('beforeend', player(42));
  await frame();
  assert.equal(el.querySelectorAll(buttons).length, 1);
});

test('纯 HLS 页面不误存封面、其他视频或播放列表为 MP4', async (t) => {
  const { read } = await page(t, post(123, player(999) + '<a data-testid="tweetTextShowMoreLink">显示更多</a>'));
  const [n] = read();
  assert.equal(n.truncated, true);
  assert.equal(n.blocks[0].options.length, 0);
  assert.match(format(n), /暂无 MP4/);
});

test('原生 source 与新版正文，标题、链接不会注入 HTML', async (t) => {
  const { read } = await page(t, post(123, '<div dir="auto" lang="zh">安全 &lt;script&gt; <a href="javascript:alert(0)">内容</a></div>' +
    '<div data-testid="videoPlayer"><video><source src="' + mp4(5) + '"></video></div>'), undefined, {});
  const [n] = read();
  assert.equal(n.blocks[1].options[0].url, mp4(5));
  assert.match(format(n), /安全 &lt;script&gt; 内容/);
  assert.doesNotMatch(format(n), /javascript:/);
});

test('新版 X 详情页在浏览量右侧同一行显示下载，无播放器遮挡，作者与时间来自原帖', async (t) => {
  const html = '<article><div><a href="/writer"><img src="https://pbs.twimg.com/profile_images/x/img.jpg"></a>' +
    '<a href="/writer"><div dir="auto">编辑小周</div></a><a href="/writer">@writer</a></div>' +
    '<div dir="auto" lang="zh">一条新帖 <a href="/someone/status/456">参考</a></div>' +
    '<div role="group" aria-label="视频"><div class="relative"><video poster="https://pbs.twimg.com/ext_tw_video_thumb/41/a.jpg" src="blob:https://x.com/a"></video>' +
    '<div><img alt="视频缩略图" src="https://pbs.twimg.com/ext_tw_video_thumb/41/a.jpg"></div></div></div>' +
    '<div class="stats"><span><a href="/writer/status/123">4:37 · 2026年2月25日</a></span>' +
    '<span>·</span><a href="/writer/status/123"><div>97.6万</div><div>浏览</div></a></div></article>';
  const { read, doc, frame } = await page(t, html);
  await frame();
  const stats = doc.querySelector('.stats');
  assert.equal(stats.lastElementChild.previousElementSibling.textContent, '97.6万浏览');
  assert.equal(stats.lastElementChild.querySelector(buttons)?.textContent, '下载视频');
  assert.equal(doc.querySelectorAll(buttons).length, 1);
  assert.equal(doc.querySelector('[aria-label="视频"]').querySelector(buttons), null);
  const [n] = read();
  assert.equal(n.time, '4:37 · 2026年2月25日');
  assert.equal(n.author, '编辑小周');
  assert.equal(n.id, '123');
  assert.equal(n.videos, 1);
  assert.match(format(n), /一条新帖/);
  assert.doesNotMatch(format(n), /97.6万|下载视频/);
  stats.remove();
  await frame();
  assert.equal(doc.querySelector('[aria-label="视频"]').querySelectorAll(buttons).length, 1);
});

test('旧版时间和 analytics 链接加载后移入浏览量一行，多个视频按顺序编号', async (t) => {
  const { doc, frame } = await page(t, '<article data-testid="tweet">' + player(41) + player(42) + '</article>');
  const el = doc.querySelector('article');
  assert.equal(el.querySelectorAll(buttons).length, 2);
  el.insertAdjacentHTML('beforeend', '<div id="metadata"><a href="/writer/status/123"><time>4:37</time></a><a href="/writer/status/123/analytics">40 Views</a></div>');
  await frame();
  assert.deepEqual([...el.querySelectorAll('#metadata ' + buttons)].map((b) => b.getAttribute('aria-label')), ['下载视频 1', '下载视频 2']);
  assert.equal(el.querySelectorAll('#metadata [data-zy-x-feishu]').length, 1);
  assert.equal(el.querySelectorAll(buttons).length, 2);
});

test('新版文章保留封面、独立视频前后的文字，排除页面上的待发草稿', async (t) => {
  const { read } = await page(t, '<div role="textbox"><div class="public-DraftEditor-content">未发布的文字</div></div>' +
    '<article><a href="/writer">周设计</a><a href="/writer/article/123/media/666"><img src="https://pbs.twimg.com/media/cover.jpg"></a>' +
    '<h1>一篇长文</h1><div class="x-article-body"><p>视频之前</p><video controls src="' + mp4(51) +
    '"></video><p>视频之后</p></div><a href="/writer/status/123">4:37 · 2026年2月25日</a></article>');
  const [n] = read();
  assert.equal(n.author, '周设计');
  assert.equal(n.title, '一篇长文');
  assert.deepEqual(n.blocks.map((b) => b.type), ['image', 'p', 'video', 'p']);
  assert.match(format(n), /视频之前[\s\S]+video\.twimg\.com[\s\S]+视频之后/);
  assert.doesNotMatch(format(n), /未发布/);
});

test('同帖不同视频按封面各取名称，明确提供的文件名和标题优先于原帖首句', async (t) => {
  const data = { data: { tweet: { rest_id: '123', legacy: { extended_entities: { media: [
    { ...media(41), original_filename: '原始文件 01.mp4', additional_media_info: { title: '另一个标题' } },
    { ...media(42), additional_media_info: { title: '屋顶花园' } },
  ] } } } } };
  const { doc, w, read } = await page(t, post(123, '<div data-testid="tweetText">花园视频合集</div>' + player(42) + player(41)), undefined, data);
  const controls = doc.querySelectorAll(buttons);
  const names = [...controls].map((btn) => w.ZhiyeCapture.resolveButton(btn.parentElement).suggestedTitle);
  assert.deepEqual(names, ['屋顶花园', '原始文件 01']);
  const [note] = read();
  const clips = note.blocks.filter((b) => b.type === 'video');
  assert.deepEqual(clips.map((b) => Zhiye.videoTitle(note, b)), names);
  assert.equal(Zhiye.fileKey(note.id, 1, names[0], note.videos), '屋顶花园-01.mp4');
});

test('过滤通用的播放器标签和网址，原帖首句命名，避免采用引用帖内容', async (t) => {
  const { doc, w, read } = await page(t, post(123, '<div data-testid="tweetText">https://t.co/demo<br>这栋别墅的庭院怎么布置？第二句</div>' +
    player(41).replace('<video ', '<video aria-label="视频" ') + '<div data-testid="quoteTweet">' + post(321, '<div data-testid="tweetText">另一篇</div>') + '</div>'));
  const [n] = read();
  assert.equal(Zhiye.videoTitle(n, n.blocks.find((b) => b.type === 'video')), '这栋别墅的庭院怎么布置');
  assert.equal(w.ZhiyeCapture.resolveButton(doc.querySelector(buttons).parentElement).suggestedTitle, '这栋别墅的庭院怎么布置');
});

test('独立视频的名称和长文标题的先后顺序一致', async (t) => {
  const { doc, w, read } = await page(t, '<article><h1>自建房设计</h1><div class="x-article-body"><p>正文</p>' +
    player(41) + player(42).replace('<video ', '<video title="施工记录" ') + '</div></article>');
  const [n] = read();
  const titles = [...doc.querySelectorAll(buttons)].map((el) => w.ZhiyeCapture.resolveButton(el.parentElement).suggestedTitle);
  assert.deepEqual(titles, ['自建房设计', '施工记录']);
  assert.deepEqual(n.blocks.filter((b) => b.type === 'video').map((b) => Zhiye.videoTitle(n, b)), titles);
});

test('文字和图文笔记在主帖浏览量右侧显示推送到飞书，推荐内容不会多出按钮', async (t) => {
  const documentUrl = 'https://www.feishu.cn/docx/inlineDoc123';
  let state = null;
  const opens = [];
  const runtime = async (message) => {
    if (message.kind === 'zy-feishu-inline-state') return { configured: true, state };
    if (message.kind === 'zy-feishu-inline-save') {
      assert.equal(message.note.id, '123');
      state = { kind: 'done', url: documentUrl };
      return { ...state, missing: 0, reused: false };
    }
    if (message.kind === 'zy-open-feishu-doc') {
      opens.push(message.url);
      return { ok: true };
    }
    return { id: 1 };
  };
  const html = '<article><div data-testid="User-Name"><a href="/writer">编辑小周</a><span>@writer</span></div>' +
    '<div data-testid="tweetText">一篇图文混排笔记</div>' + photo +
    '<div data-testid="quoteTweet"><article><div data-testid="tweetText">引用内容</div>' + stats('456', '20 Views') + '</article></div>' +
    stats() +
    '</article><article><div data-testid="User-Name"><a href="/other">推荐作者</a></div>' +
    '<div data-testid="tweetText">推荐内容</div>' + stats('124', '30 Views') + '</article>';
  const { doc, frame, messages, press } = await page(t, html, '/writer/status/123', payload, runtime);
  await frame();
  await tick();
  const push = doc.querySelectorAll('[data-zy-x-feishu]');
  assert.equal(push.length, 1);
  assert.equal(push[0].textContent, '推送到飞书');
  assert.match(push[0].closest('.stats').textContent, /7,295 Views/);
  assert.equal(push[0].parentElement, push[0].closest('.stats').lastElementChild);
  assert.equal(push[0].parentElement.firstElementChild, push[0]);
  const open = doc.querySelector('[data-zy-x-feishu-open]');
  assert(open);
  assert.equal(open.hidden, true);
  press('click', push[0]);
  await tick();
  assert.equal(push[0].textContent, '已保存到飞书');
  assert.equal(open.hidden, false);
  assert.equal(open.textContent, '打开飞书文档');
  assert.equal(open.tagName, 'BUTTON');
  assert.equal(open.type, 'button');
  assert.equal(open.hasAttribute('href'), false);
  assert.equal(open.title, '在新标签页打开这篇飞书文档');
  assert.equal(open.parentElement, push[0].parentElement);
  assert.equal(open.previousElementSibling, push[0]);
  const saved = messages.find((message) => message.kind === 'zy-feishu-inline-save');
  assert.equal(saved.note.url, 'https://x.com/writer/status/123');
  assert.deepEqual([...saved.note.blocks].map((block) => block.type), ['p', 'image']);
  press('click', open);
  await tick();
  assert.deepEqual(opens, [documentUrl]);
  press('click', push[0]);
  await tick();
  assert.deepEqual(opens, [documentUrl, documentUrl]);
  assert.equal(messages.filter((message) => message.kind === 'zy-feishu-inline-save').length, 1);
});

test('X 长文识别正文标题和段落，旧帖已有文档时显示已保存状态和打开入口', async (t) => {
  const documentUrl = 'https://www.feishu.cn/docx/articleDoc123';
  const runtime = async (message) => {
    if (message.kind === 'zy-feishu-inline-state')
      return { configured: true, state: { kind: 'done', url: documentUrl, reused: true } };
    if (message.kind === 'zy-open-feishu-doc') return { ok: true };
    return { id: 1 };
  };
  const html = '<article><div data-testid="User-Name"><a href="/writer">编辑小周</a></div>' +
    '<div data-testid="twitterArticleReadView"><h1>完整长文标题</h1>' +
    '<div data-testid="twitterArticleRichTextView"><h2>第一节</h2><p>正文段落</p>' + photo + '</div></div>' +
    stats('888', '1.2 万 Views') + '</article>';
  const { doc, frame, press } = await page(t, html, '/writer/status/888', payload, runtime);
  await frame();
  await tick();
  const push = doc.querySelector('[data-zy-x-feishu]');
  assert(push);
  assert.equal(push.textContent, '已保存到飞书');
  const open = doc.querySelector('[data-zy-x-feishu-open]');
  assert(open);
  assert.equal(open.hidden, false);
  assert.equal(open.tagName, 'BUTTON');
  assert.equal(open.hasAttribute('href'), false);
  press('click', push);
  await tick();
  assert.equal(push.title, '点击打开飞书文档');
});

test('后台推送进度会直接更新到主帖按钮，完成后保持后台会话状态', async (t) => {
  const runtime = async (message) => {
    if (message.kind === 'zy-feishu-inline-state') return { configured: true, state: null };
    return { id: 1 };
  };
  const html = '<article><div data-testid="User-Name"><a href="/writer">编辑小周</a></div>' +
    '<div data-testid="tweetText">等待后台保存</div>' + stats() + '</article>';
  const { doc, frame, messages, receive, press } = await page(t, html, '/writer/status/123', payload, runtime);
  await frame();
  await tick();
  const push = doc.querySelector('[data-zy-x-feishu]');
  const open = doc.querySelector('[data-zy-x-feishu-open]');
  receive({ kind: 'zy-feishu-state', id: '123', state: { kind: 'progress', message: '正在上传飞书 3 / 8…' } });
  assert.equal(push.textContent, '正在推送 3/8');
  assert.equal(push.disabled, true);
  assert.equal(open.hidden, true);
  receive({
    kind: 'zy-feishu-state',
    id: '123',
    state: { kind: 'progress', message: '正在上传飞书 3 / 8…', url: 'https://www.feishu.cn/docx/partialDoc123' },
  });
  assert.equal(open.hidden, true);
  assert.equal(open.hasAttribute('href'), false);
  press('click', open);
  await tick();
  assert(!messages.some((message) => message.kind === 'zy-open-feishu-doc'));
  receive({
    kind: 'zy-feishu-state',
    id: '123',
    state: { kind: 'done', url: 'https://www.feishu.cn/docx/progressDoc123' },
  });
  assert.equal(push.textContent, '已保存到飞书');
  assert.equal(push.disabled, false);
  assert.equal(open.hidden, false);
  assert.equal(open.hasAttribute('href'), false);
  press('click', open);
  await tick();
  assert(messages.some((message) => message.kind === 'zy-open-feishu-doc'));
});

test('未展开的 X 长帖不会把截断正文推送到飞书', async (t) => {
  const html =
    '<article><div data-testid="User-Name"><a href="/writer">编辑小周</a></div>' +
    '<div data-testid="tweetText">只显示了第一段…<button data-testid="tweetTextShowMoreLink">Show more</button></div>' +
    stats() +
    '</article>';
  const { doc, frame, messages, press } = await page(
    t,
    html,
    '/writer/status/123',
    payload,
    async (message) => {
      if (message.kind === 'zy-feishu-inline-state') return { configured: true, state: null };
      return { id: 1 };
    }
  );
  await frame();
  await tick();
  const push = doc.querySelector('[data-zy-x-feishu]');
  assert(push);
  press('click', push);
  await tick();
  assert(!messages.some((message) => message.kind === 'zy-feishu-inline-save'));
  assert.equal(push.textContent, '展开全文后推送');
  assert.match(push.title, /显示更多/);
});

test('未配置飞书时主帖按钮提示配置，后台没有返回时显示重新推送', async (t) => {
  const runtime = async (message) => {
    if (message.kind === 'zy-feishu-inline-state') return { configured: false, state: null };
    if (message.kind === 'zy-feishu-open-settings') return { ok: true };
    if (message.kind === 'zy-open-feishu-doc') {
      opens.push(message.url);
      return { ok: true };
    }
    return { id: 1 };
  };
  const opens = [];
  const html = '<article><div data-testid="User-Name"><a href="/writer">编辑小周</a></div>' +
    '<div data-testid="tweetText">纯文字笔记</div>' + stats() + '</article>';
  const { doc, frame, messages, receive, press } = await page(t, html, '/writer/status/123', payload, runtime);
  await frame();
  await tick();
  const push = doc.querySelector('[data-zy-x-feishu]');
  assert.equal(push.textContent, '配置飞书');
  press('click', push);
  await tick();
  assert(messages.some((message) => message.kind === 'zy-feishu-open-settings'));
  assert.equal(push.textContent, '配置飞书');
  receive({
    kind: 'zy-feishu-state',
    id: '123',
    state: { kind: 'error', message: '连接中断', url: 'https://www.feishu.cn/docx/partialDoc123' },
  });
  assert.equal(push.textContent, '重新推送');
  assert.match(push.title, /复用上次创建/);
  const open = doc.querySelector('[data-zy-x-feishu-open]');
  assert.equal(open.hidden, false);
  assert.equal(open.textContent, '打开飞书文档');
  assert.equal(open.tagName, 'BUTTON');
  assert.equal(open.hasAttribute('href'), false);
  press('click', open);
  await tick();
  assert.deepEqual(opens, ['https://www.feishu.cn/docx/partialDoc123']);
  receive({
    kind: 'zy-feishu-state',
    id: '123',
    state: { kind: 'error', message: '原帖读取失败' },
  });
  assert.equal(open.hidden, true);
  receive({
    kind: 'zy-feishu-state',
    id: '123',
    state: { kind: 'error', message: '无效链接', url: 'https://example.com/docx/not-feishu' },
  });
  assert.equal(open.hidden, true);
  assert.equal(open.hasAttribute('href'), false);
  press('click', open);
  await tick();
  assert.deepEqual(opens, ['https://www.feishu.cn/docx/partialDoc123']);
});

test('较晚返回的旧会话状态不会覆盖已经完成的后台推送结果', async (t) => {
  let resolveState;
  const runtime = (message) => {
    if (message.kind === 'zy-feishu-inline-state')
      return new Promise((resolve) => {
        resolveState = resolve;
      });
    if (message.kind === 'zy-feishu-inline-save')
      return Promise.resolve({ kind: 'done', url: 'https://www.feishu.cn/docx/freshDoc123' });
    return Promise.resolve({ id: 1 });
  };
  const html = '<article><div data-testid="User-Name"><a href="/writer">编辑小周</a></div>' +
    '<div data-testid="tweetText">后台收稿</div>' + stats() + '</article>';
  const { doc, frame, press } = await page(t, html, '/writer/status/123', payload, runtime);
  await frame();
  const push = doc.querySelector('[data-zy-x-feishu]');
  press('click', push);
  await tick();
  assert.equal(push.textContent, '已保存到飞书');
  resolveState({ configured: true, state: null });
  await tick();
  assert.equal(push.textContent, '已保存到飞书');
});

test('后台推送有视频或其他媒体未转存时，X 页面按钮不把它误报成缺图', async (t) => {
  const runtime = (message) => {
    if (message.kind === 'zy-feishu-inline-state') return Promise.resolve({ configured: true, state: null });
    if (message.kind === 'zy-feishu-inline-save')
      return Promise.resolve({
        kind: 'done',
        url: 'https://www.feishu.cn/docx/videoFallback123',
        missing: 1,
        warning: '部分视频未能转存，已保留原帖链接。',
      });
    return Promise.resolve({ id: 1 });
  };
  const html =
    '<article><div data-testid="User-Name"><a href="/writer">编辑小周</a></div>' +
    '<div data-testid="tweetText">视频回退</div>' + stats() + '</article>';
  const { doc, frame, press } = await page(t, html, '/writer/status/123', payload, runtime);
  await frame();
  const push = doc.querySelector('[data-zy-x-feishu]');
  assert.match(push.title, /图文或视频/);
  press('click', push);
  await tick();
  assert.equal(push.textContent, '已保存（缺 1 项）');
  assert.match(push.title, /部分视频未能转存，已保留原帖链接/);
  assert.match(push.title, /点击打开飞书文档/);
  assert.doesNotMatch(push.textContent + push.title, /缺图|缺 \d+ 图|张图片/);
});

test('非 Mac 系统不在 X 主帖显示只能由本机助手完成的飞书按钮', async (t) => {
  const html = '<article><div data-testid="User-Name"><a href="/writer">编辑小周</a></div>' +
    '<div data-testid="tweetText">普通帖子</div>' + stats() + '</article>';
  const { doc, frame } = await page(
    t,
    html,
    '/writer/status/123',
    payload,
    undefined,
    (w) => Object.defineProperty(w.navigator, 'platform', { value: 'Win32' })
  );
  await frame();
  await tick();
  assert.equal(doc.querySelector('[data-zy-x-feishu]'), null);
});

const feedActions = '<div role="group" class="feed-actions">' +
  '<button data-testid="reply">Reply</button><button data-testid="retweet">Repost</button>' +
  '<button data-testid="like">Like</button><button data-testid="bookmark">Bookmark</button>' +
  '<button aria-label="Share">Share</button></div>';
const feedPost = (id, body) =>
  '<article data-testid="tweet"><div data-testid="User-Name">' +
  '<a href="/writer">编辑小周</a><span>@writer</span>' +
  '<a href="/writer/status/' + id + '"><time datetime="2026-12-25T00:00:00Z">1h</time></a></div>' +
  body + feedActions + '</article>';

test('首页信息流每条顶层主帖独立推送并显示打开飞书文档入口', async (t) => {
  const states = new Map();
  const opens = [];
  const saved = [];
  const runtime = async (message) => {
    if (message.kind === 'zy-feishu-inline-state') {
      assert.match(message.id, /^\d+$/);
      assert.equal(message.url, 'https://x.com/writer/status/' + message.id);
      return { configured: true, state: states.get(message.id) || null };
    }
    if (message.kind === 'zy-feishu-inline-save') {
      saved.push(message.note);
      const url = 'https://www.feishu.cn/docx/doc' + message.note.id;
      states.set(message.note.id, { kind: 'done', url });
      return { kind: 'done', url, missing: 0 };
    }
    if (message.kind === 'zy-open-feishu-doc') {
      opens.push(message.url);
      return { ok: true };
    }
    return { id: 1 };
  };
  const html =
    feedPost('123', '<div data-testid="tweetText">主帖一</div>' + photo +
      '<div data-testid="quoteTweet">' + feedPost('456', '<div data-testid="tweetText">引用帖</div>') + '</div>') +
    '<div data-testid="placementTracking">' + feedPost('789', '<div data-testid="tweetText">广告帖</div>') + '</div>' +
    feedPost('124', '<div data-testid="tweetText">主帖二</div>');
  const { doc, frame, press, messages } = await page(t, html, '/home', payload, runtime);
  await frame();
  await tick();
  const articles = [...doc.querySelectorAll('article[data-testid="tweet"]')].filter(
    (el) => !el.parentElement.closest('article,[data-testid="placementTracking"]')
  );
  assert.equal(articles.length, 2);
  assert.equal(doc.querySelectorAll('[data-zy-x-slot]').length, 2);
  assert.equal(doc.querySelectorAll('[data-zy-x-feishu]').length, 2);
  for (const article of articles) {
    const slot = article.querySelector('[data-zy-x-slot]');
    const actions = [...article.querySelectorAll('.feed-actions')].find((el) => el.closest('article') === article);
    assert.equal(slot.hasAttribute('data-zy-x-feed'), true);
    assert.equal(slot.nextElementSibling, actions);
    assert.equal(slot.firstElementChild, article.querySelector('[data-zy-x-feishu]'));
    assert.equal(slot.lastElementChild, article.querySelector('[data-zy-x-feishu-open]'));
  }
  const push = articles.map((el) => el.querySelector('[data-zy-x-feishu]'));
  const open = articles.map((el) => el.querySelector('[data-zy-x-feishu-open]'));
  assert.deepEqual(push.map((el) => el.textContent), ['推送到飞书', '推送到飞书']);
  assert.deepEqual(open.map((el) => el.hidden), [true, true]);

  press('click', push[0]);
  await tick();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].id, '123');
  assert.equal(saved[0].url, 'https://x.com/writer/status/123');
  assert.deepEqual([...saved[0].blocks].map((block) => block.type), ['p', 'image']);
  assert.equal(push[0].textContent, '已保存到飞书');
  assert.equal(open[0].hidden, false);
  assert.equal(push[1].textContent, '推送到飞书');
  assert.equal(open[1].hidden, true);

  press('click', open[0]);
  await tick();
  assert.deepEqual(opens, ['https://www.feishu.cn/docx/doc123']);
  press('click', push[1]);
  await tick();
  assert.equal(saved.length, 2);
  assert.equal(saved[1].id, '124');
  assert.equal(push[1].textContent, '已保存到飞书');
  assert.equal(open[1].hidden, false);
  assert.equal(open[0].hidden, false);
  press('click', open[1]);
  await tick();
  assert.deepEqual(opens, ['https://www.feishu.cn/docx/doc123', 'https://www.feishu.cn/docx/doc124']);
  assert.equal(messages.filter((message) => message.kind === 'zy-feishu-inline-save').length, 2);
});

test('首页信息流按帖子编号更新进度，完成后只给对应主帖显示打开入口', async (t) => {
  const runtime = async (message) => {
    if (message.kind === 'zy-feishu-inline-state') {
      return {
        configured: true,
        state:
          message.id === '123'
            ? {
                kind: 'progress',
                message: '正在上传飞书 3 / 8…',
                url: 'https://www.feishu.cn/docx/partialDoc123',
              }
            : null,
      };
    }
    return { id: 1 };
  };
  const html =
    feedPost('123', '<div data-testid="tweetText">正在保存的帖子</div>') +
    feedPost('124', '<div data-testid="tweetText">未保存的帖子</div>');
  const { doc, frame, receive, press, messages } = await page(t, html, '/home', payload, runtime);
  await frame();
  await tick();
  const [first, second] = [...doc.querySelectorAll('article[data-testid="tweet"]')];
  const push1 = first.querySelector('[data-zy-x-feishu]');
  const open1 = first.querySelector('[data-zy-x-feishu-open]');
  const push2 = second.querySelector('[data-zy-x-feishu]');
  const open2 = second.querySelector('[data-zy-x-feishu-open]');
  assert.equal(push1.textContent, '正在推送 3/8');
  assert.equal(push1.disabled, true);
  assert.equal(open1.hidden, true);
  assert.equal(push2.textContent, '推送到飞书');
  assert.equal(open2.hidden, true);

  receive({
    kind: 'zy-feishu-state',
    id: '123',
    state: { kind: 'progress', message: '正在上传飞书 4 / 8…', url: 'https://www.feishu.cn/docx/partialDoc123' },
  });
  assert.equal(push1.textContent, '正在推送 4/8');
  assert.equal(open1.hidden, true);
  receive({ kind: 'zy-feishu-state', id: '124', state: { kind: 'done', url: 'https://www.feishu.cn/docx/doc124' } });
  assert.equal(push2.textContent, '已保存到飞书');
  assert.equal(open2.hidden, false);
  assert.equal(push1.textContent, '正在推送 4/8');
  assert.equal(open1.hidden, true);
  receive({ kind: 'zy-feishu-state', id: '123', state: { kind: 'done', url: 'https://www.feishu.cn/docx/doc123' } });
  assert.equal(push1.textContent, '已保存到飞书');
  assert.equal(open1.hidden, false);
  receive({ kind: 'zy-feishu-state', id: '123', state: { kind: 'progress', message: '正在上传飞书 5 / 8…' } });
  assert.equal(push1.textContent, '已保存到飞书');
  assert.equal(open1.hidden, false);
  press('click', open1);
  await tick();
  press('click', open2);
  await tick();
  assert.deepEqual(
    messages.filter((message) => message.kind === 'zy-open-feishu-doc').map((message) => message.url),
    ['https://www.feishu.cn/docx/doc123', 'https://www.feishu.cn/docx/doc124']
  );
});

test('首页主帖重绘后仍为每条帖子保留唯一飞书入口', async (t) => {
  const runtime = async (message) => {
    if (message.kind === 'zy-feishu-inline-state') return { configured: true, state: null };
    return { id: 1 };
  };
  const html =
    feedPost('123', '<div data-testid="tweetText">第一条</div>') +
    feedPost('124', '<div data-testid="tweetText">第二条</div>');
  const { doc, frame } = await page(t, html, '/home', payload, runtime);
  await frame();
  await tick();
  const first = doc.querySelector('article[data-testid="tweet"]');
  assert.equal(doc.querySelectorAll('[data-zy-x-slot]').length, 2);
  first.querySelector('[data-zy-x-slot]').remove();
  await frame();
  await tick();
  assert.equal(doc.querySelectorAll('[data-zy-x-slot]').length, 2);
  assert.equal(first.querySelectorAll('[data-zy-x-feishu]').length, 1);
  assert.equal(first.querySelectorAll('[data-zy-x-feishu-open]').length, 1);
  assert.equal(first.querySelector('[data-zy-x-slot]').nextElementSibling, first.querySelector('.feed-actions'));
});
