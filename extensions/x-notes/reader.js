import { format, normalize, standaloneMarkdown, two } from './layout.js';
import { buildArchive, fetchAsset } from './archive.js';
import { withTitle } from './mp4-title.js';
import { feishuControls } from './feishu-controls.js';

const get = (id) => document.getElementById(id);
const make = (tag, text, cls) => {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (cls) el.className = cls;
  return el;
};
const selections = new Map();
let notes = [];
let note;
let packing;
let openSettings = new URLSearchParams(location.search).has('settings');
const feishu = feishuControls();

function status(message, problem = false) {
  get('status').classList.toggle('problem', problem);
  get('status').textContent = message;
}
function videoRow(block) {
  const title = '视频 ' + two(block.index);
  const group = make('div', '', 'track');
  const top = make('div', '', 'row');
  const jump = make('button', title + ' ↗', 'jump');
  jump.title = '定位到文中的' + title;
  jump.onclick = () => get('video-' + block.index)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  group.append(top);
  if (!block.options.length) {
    top.append(make('strong', title));
    group.append(make('p', '未找到 MP4。请在原帖播放后重新读取。'));
    return group;
  }
  top.append(jump, make('span', block.options.length + ' 种清晰度'));
  const name = make('input', '', 'video-name');
  name.type = 'text';
  name.maxLength = 120;
  name.setAttribute('aria-label', title + '文件名，不含扩展名');
  const filename = () => Zhiye.fileKey(note.id, block.index, Zhiye.videoTitle(note, block), note.videos);
  name.value = block.customTitle ?? Zhiye.videoTitle(note, block);
  name.placeholder = '填写视频名称';
  name.title = filename();
  name.oninput = () => {
    block.customTitle = name.value.trim();
    name.title = filename();
  };
  name.onblur = () => {
    if (!Zhiye.mediaTitle(name.value)) name.value = Zhiye.videoTitle(note, block);
  };
  group.append(name);
  const row = make('div', '', 'row');
  const quality = make('select');
  quality.setAttribute('aria-label', title + '清晰度');
  block.options.forEach((option, i) => quality.add(new Option(option.label, String(i))));
  quality.onchange = () => {
    selections.set(block.index, quality.selectedIndex);
    const v = get('video-' + block.index)?.querySelector('video');
    if (v) v.src = block.options[quality.selectedIndex].url;
  };
  const download = make('button', '下载 MP4');
  download.setAttribute('aria-label', '下载' + title + ' MP4');
  let preparing;
  download.onclick = async () => {
    if (preparing) { preparing.abort(); return; }
    const url = block.options[quality.selectedIndex].url;
    const file = filename();
    const embed = get('embedTitle').checked;
    try {
      if (embed) {
        preparing = new AbortController();
        const { signal } = preparing;
        name.disabled = quality.disabled = true;
        download.textContent = '取消';
        status('正在准备 ' + file + '，请保留此标签页。');
        const asset = await fetchAsset(url, true, signal, Number.MAX_SAFE_INTEGER, (loaded, size) => {
          const amount = size ? Math.floor(loaded / size * 100) + '%' : (loaded / 1048576).toFixed(1) + ' MB';
          status(title + ' 已读取 ' + amount + '，请保留此标签页。');
        });
        const result = await withTitle(asset.data, file.slice(0, -4));
        signal.throwIfAborted();
        download.disabled = true;
        await downloadBlob({ blob: result.blob, filename: file });
        const updates = { added: '已补写 MP4 标题', existing: '已保留原有标题', unsupported: '格式不支持补写，已保留原文件内容' };
        status(updates[result.state] + ' · ' + file, result.state === 'unsupported');
      } else {
        download.disabled = true;
        const result = await chrome.runtime.sendMessage({
          kind: 'zy-download', url, id: note.id, index: block.index,
          title: Zhiye.videoTitle(note, block), count: note.videos,
        });
        if (!Number.isInteger(result?.id)) throw new Error();
        status('已开始下载 ' + file);
      }
      download.textContent = '已开始';
    } catch {
      if (preparing?.signal.aborted) { status('已取消下载。'); download.textContent = '下载 MP4'; }
      else {
        status(embed ? '视频读取失败，可取消勾选补写标题后下载原文件。' : '下载未启动，请检查浏览器设置。', true);
        download.textContent = '重试下载';
      }
    } finally {
      preparing = null;
      download.disabled = true;
      name.disabled = quality.disabled = !!packing;
      window.setTimeout(() => { download.textContent = '下载 MP4'; download.disabled = false; }, 1800);
    }
  };
  row.append(quality, download);
  group.append(row);
  return group;
}
function display(lookup = true) {
  note = notes[get('posts').selectedIndex];
  feishu.show(note);
  selections.clear();
  status('');
  document.title = note.summary + ' · 知页';
  get('kind').textContent = note.article ? 'X 长文' : 'X 帖子';
  get('stats').textContent = [note.length + ' 字', note.images + ' 张图片', note.videos + ' 段视频'].join('　/　');
  get('preview').innerHTML = format(note);
  const clips = note.blocks.filter((b) => b.type === 'video');
  const pending = clips.filter((b) => !b.options.length).length;
  get('warning').hidden = !pending;
  get('warning').textContent = pending ? pending + ' 段视频没有可用 MP4，打包时会保留原帖链接。' : '';
  get('videoCount').textContent = String(clips.length);
  get('videos').hidden = !clips.length;
  get('list').replaceChildren(...clips.map(videoRow));
  get('empty').hidden = true;
  get('workspace').hidden = false;
  window.scrollTo(0, 0);
  const resolve = lookup && pending && note.id;
  get('save').disabled = get('markdown').disabled = !!resolve;
  if (resolve) lookupVideo(note, clips);
}
async function lookupVideo(selected, clips) {
  status('正在查找原帖的视频清晰度…');
  try {
    const result = await chrome.runtime.sendMessage({ kind: 'zy-lookup', id: selected.id });
    for (const clip of clips) {
      if (!clip.options.length) clip.options = Zhiye.matchVideo(result?.videos, clip, clips.length);
    }
  } catch { /* Keep the original post link in place. */ }
  if (note === selected) display(false);
}
async function downloadBlob({ blob, filename }) {
  const url = URL.createObjectURL(blob);
  try {
    await chrome.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: false });
  } finally { window.setTimeout(() => URL.revokeObjectURL(url), 60000); }
}
async function saveMarkdown() {
  get('markdown').disabled = true;
  try {
    await downloadBlob(standaloneMarkdown(note, selections));
    status('已开始下载 MD 文档，图片和视频按原文位置保留在线链接。');
  } catch { status('MD 文件下载未启动，请检查下载设置。', true); }
  finally { get('markdown').disabled = false; }
}
async function read() {
  get('refresh').disabled = true;
  try {
    const id = location.hash.slice(1);
    if (!/^\d+$/.test(id)) throw new Error();
    const response = await chrome.tabs.sendMessage(Number(id), { kind: 'zy-read' });
    const next = response?.notes?.map(normalize).filter(Boolean);
    if (!next?.length) throw new Error();
    notes = next;
    get('switcher').hidden = notes.length <= 1;
    get('posts').replaceChildren(...notes.map((item, i) => new Option(item.author + ' · ' + item.summary, String(i))));
    get('posts').selectedIndex = 0;
    display();
  } catch {
    if (note) {
      status('重新读取失败，已保留上一次的内容。请检查原帖标签页。', true);
    } else {
      get('emptyTitle').textContent = '请先打开一条 X 帖子或长文';
      get('help').textContent = '在原帖加载完成后点击浏览器工具栏的知页图标。刚安装扩展时，请先刷新已打开的 X 页面。';
      get('openX').hidden = false;
    }
  } finally {
    get('refresh').disabled = false;
    if (openSettings) {
      openSettings = false;
      feishu.settings();
    }
  }
}
function progress({ label, current, count, loaded, size }) {
  const meter = get('progress').querySelector('progress');
  if (!count) {
    meter.removeAttribute('value');
    status(label + '…');
    return;
  }
  meter.max = count;
  meter.value = current - 1 + (size ? loaded / size : 0);
  const mb = (n) => (n / 1048576).toFixed(1) + ' MB';
  status(current + ' / ' + count + '　' + label + (loaded ? ' · ' + mb(loaded) + (size ? ' / ' + mb(size) : '') : ''));
}
function busy(on) {
  for (const el of document.querySelectorAll('#save,#markdown,#refresh,select,.video-name')) el.disabled = on;
  get('progress').hidden = !on;
}
async function save() {
  if (packing) return;
  packing = new AbortController();
  busy(true);
  try {
    const css = await (await fetch(chrome.runtime.getURL('note.css'))).text();
    const { blob, failed } = await buildArchive(note, css, { signal: packing.signal, report: progress, selections });
    packing.signal.throwIfAborted();
    await downloadBlob({ blob, filename: 'X-' + (note.id || 'note') + '.zip' });
    status(failed.length ? '已打包，但' + failed.join('、') + '未能保存。对应位置保留了原帖链接。' :
      '已打包，解压后打开 index.html 即可阅读。', !!failed.length);
  } catch (err) {
    if (packing.signal.aborted) status('已取消打包。');
    else status(err instanceof RangeError ? err.message : '打包未完成，请检查网络和下载设置后重试。', true);
  } finally {
    packing = null;
    busy(false);
  }
}
async function copy() {
  const plain = format(note, null, false);
  try {
    await navigator.clipboard.write([new ClipboardItem({
      'text/html': new Blob([format(note)], { type: 'text/html' }),
      'text/plain': new Blob([plain], { type: 'text/plain' }),
    })]);
    status('已复制图文。部分编辑器会过滤视频，可单独下载 MP4。');
  } catch {
    try { await navigator.clipboard.writeText(plain); status('已复制 Markdown 正文和媒体链接。'); }
    catch { status('浏览器未允许复制，请保存整篇 ZIP。', true); }
  }
}
get('save').onclick = save;
get('markdown').onclick = saveMarkdown;
get('cancel').onclick = () => packing?.abort();
get('copy').onclick = copy;
get('refresh').onclick = read;
get('posts').onchange = display;
read();
