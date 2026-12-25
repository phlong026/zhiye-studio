import { saveToFeishu } from './feishu.js';
import './shared.js';
import { publicVideos } from './public-video.js';

chrome.action.onClicked.addListener((tab) => {
  if (Number.isInteger(tab.id)) {
    chrome.tabs.create({ url: chrome.runtime.getURL('reader.html') + '#' + tab.id, openerTabId: tab.id });
  }
});

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !msg?.kind) return;
  const page = sender.url?.split('#')[0];
  if (msg.kind === 'zy-feishu-save' && page === chrome.runtime.getURL('reader.html')) {
    saveToFeishu(msg).then(respond, () => respond({kind:'error',message:'无法更新保存状态，请检查飞书文件夹。'}));
    return true;
  }
  const allowed = Zhiye.xPage.test(page) || page === chrome.runtime.getURL('reader.html');
  if (allowed && msg.kind === 'zy-lookup') {
    publicVideos(String(msg.id)).then((videos) => respond({ videos }));
    return true;
  }
  if (msg.kind !== 'zy-download') return;
  const url = Zhiye.mp4(msg.url);
  if (!allowed || !url) {
    respond({ error: '视频地址无效，请刷新原帖' });
    return;
  }
  chrome.downloads.download({
    url,
    filename: Zhiye.fileKey(msg.id, msg.index, msg.title, msg.count),
    conflictAction: 'uniquify',
    saveAs: false,
  }).then((id) => respond({ id }), () => respond({ error: '未启动下载，请检查浏览器下载设置' }));
  return true;
});
