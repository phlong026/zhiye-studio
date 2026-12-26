// Serve from an isolated loopback page. Exercise assistant -> fetchAsset -> native message encoding.
// No requests leave this page, and the mock port never writes a document.
import { assistant } from '../../extensions/x-notes/feishu.js';

export async function measureMedia() {
  const originalFetch = globalThis.fetch, originalRuntime = chrome.runtime;
  const results = { browser: navigator.userAgent, native: typeof Uint8Array.prototype.toBase64 === 'function' };
  try {
    for (const kind of ['image','video']) {
      const image = kind === 'image';
      const bytes = new Uint8Array((image ? 1 : 6) * 1024 * 1024);
      for (let i=0; i<bytes.length; i++) bytes[i]=i%251;
      bytes.set(image ? [255,216,255] : [0,0,0,24,102,116,121,112,105,115,111,109]);
      const block = image ? {type:kind,src:'https://pbs.twimg.com/media/a.jpg'} :
        {type:kind,options:[{url:'https://video.twimg.com/vid/test.mp4'}]};
      const note = { blocks: [block] };
      let receive, media;
      globalThis.fetch = async () => new Response(bytes);
      chrome.runtime = { connectNative: () => ({
        onDisconnect:{addListener(){}}, onMessage:{addListener(listener){ receive=listener; }},
        disconnect(){},
        postMessage(message) {
          if (message.kind==='save') receive({kind,index:0});
          else {
            media=message.media;
            receive({kind:'done',url:'https://www.feishu.cn/docx/demo123'});
          }
        }
      }) };
      const times=[];
      for (let i=-3;i<25;i++) {
        media=null;
        const start=performance.now();
        const result=await assistant({kind:'save',note});
        const elapsed=performance.now()-start;
        if (result.kind!=='done'||media?.ext!==(image?'jpg':'mp4')) throw Error('missing bytes');
        const decoded=atob(media.data);
        if (decoded.length!==bytes.length) throw Error('length mismatch');
        for (let j=0;j<bytes.length;j++) if (decoded.charCodeAt(j)!==bytes[j]) throw Error('byte mismatch');
        if (i>=0) times.push(+elapsed.toFixed(3));
      }
      const sorted=[...times].sort((a,b)=>a-b);
      results[kind]={bytes:bytes.length,p50:sorted[12],p95:sorted[23],times};
    }
    return results;
  } finally {
    globalThis.fetch=originalFetch;
    if (originalRuntime) chrome.runtime=originalRuntime;
    else delete chrome.runtime;
  }
}
