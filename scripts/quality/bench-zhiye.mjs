// Node 24. Run this same harness from each target checkout. No live collection or model calls.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const load = file => import(pathToFileURL(resolve(file)));
const { createStudio } = await load('creator/studio.mjs');
const { studioServer } = await load('creator/server.mjs');
const { Store } = await load('server/platform/core/store.mjs');
const { Radar } = await load('server/features/collection/application/radar.mjs');
const { createZip } = await load('server/platform/artifacts/zip-bundle.mjs');
const { matchingNotes } = await load('extensions/feishu-mac/duplicates.mjs');
const { normalize } = await load('extensions/x-notes/layout.js');
const { feishuDocument } = await load('extensions/x-notes/feishu-blocks.js');

const temp = mkdtempSync(join(tmpdir(), 'zhiye-perf-'));
const now = 1800000000000;
const stats = { revision: execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),
  cpu: cpus()[0].model, node: process.version, sqlite: process.versions.sqlite, cases: {} };
const digest = data => createHash('sha256').update(data).digest('hex');
async function measure(name, action, n=25, batch=1) {
  const times = [];
  let hash;
  for (let i=-3; i<n; i++) {
    const start = performance.now();
    let out;
    for (let j=0; j<batch; j++) out = await action();
    const ms = (performance.now()-start)/batch;
    const token = digest(Buffer.isBuffer(out) ? out : JSON.stringify(out));
    if (!hash) hash=token;
    assert.equal(token,hash,name);
    if (i>=0) times.push(+ms.toFixed(5));
  }
  const sorted=times.toSorted((a,b)=>a-b);
  const quantile=p=>sorted[Math.ceil(p*n)-1];
  stats.cases[name]={p50:quantile(.5),p95:quantile(.95),batch,hash,times};
  console.error(name,quantile(.5),quantile(.95));
}

function seed(filename) {
  createStudio({filename,defaults:false}).close();
  const db = new DatabaseSync(filename);
  db.exec('BEGIN');
  const source=db.prepare("INSERT INTO sources(id,type,name,value) VALUES (?,'rss',?,?)");
  for (let i=0;i<60;i++) source.run('s'+i,'信息源'+i,'https://example.org/rss/'+i);
  const item=db.prepare("INSERT INTO items VALUES (?,?,?,'rss',?,?,?,'作者',?,'',?,?)");
  for (let i=0;i<12000;i++) item.run('m'+i,'s'+i%60,'信息源'+i%60,'选题'+i,'https://example.org/'+i,
    '每周编辑推荐素材和参考资料。'.repeat(40)+(i%97?'':'命中文本'),new Date(now-Math.floor(i/10)*1000).toISOString(),
    Number(i%19===0),Number(i%7!==0));
  const draft=db.prepare("INSERT INTO records(kind,id,content,updatedAt) VALUES ('draft',?,?,?)");
  for (let i=0;i<600;i++) draft.run('d'+i,JSON.stringify({title:'测试稿'+i,platform:'wechat',mode:'import',
    topicId:'',body:'长文正文与参考资料'.repeat(900),cards:[]}),now-i);
  db.exec('COMMIT');
  db.close();
}

async function studioCase(label,snapshot) {
  const filename=join(temp,label+'.sqlite');
  if(snapshot) copyFileSync(snapshot,filename);
  else seed(filename);
  const db = new DatabaseSync(filename,{readOnly:true});
  assert.equal(db.prepare("SELECT count(*) n FROM records WHERE kind='job'").get().n,0,'use a stopped, job-free snapshot');
  db.close();
  const bytes=statSync(filename).size;
  const start=performance.now();
  const studio=createStudio({filename,defaults:false});
  stats[label]={openMs:performance.now()-start,bytes,openedBytes:statSync(filename).size,
    items:studio.feed().total,drafts:studio.state().drafts.length};
  const server=studioServer(studio);
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const get=async path=>{
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{signal:AbortSignal.timeout(30000)});
    assert.equal(r.status,200);
    return r.json();
  };
  try {
    for(const path of ['state','feed','feed?filter=saved','feed?filter=unread','feed?q=命中文本','jobs'])
      await measure(label+':'+path,()=>get(path));
    if (!snapshot) {
      await measure('scale:source',()=>get('feed?sourceId=s19&offset=60'));
      await measure('scale:mark-pair',()=>{
        studio.mark({id:'m19',saved:false,read:false});
        return studio.mark({id:'m19',saved:true,read:true});
      });
      const draft=studio.draft('d0');
      let version=draft.version;
      await measure('scale:edit',()=>{
        const saved=studio.editDraft({...draft,version});
        version=saved.version;
        return saved.body;
      });
      assert.equal(studio.draft('d0').version,draft.version+28);
      stats[label].endBytes=statSync(filename).size;
    }
  } finally { await new Promise(done=>server.close(done)); studio.close(); }
}

async function radarCase(size,notes,buckets) {
  const store=new Store(':memory:');
  const radar=new Radar(store,null,()=>false,{clock:()=>now,accountContext:()=>({})});
  try {
    const db=store.db;
    for(let i=0;i<size;i+=100) radar.save('feed','测试',Array.from({length:Math.min(100,size-i)},(_,j)=>({
      title:'事件 '+(i+j),url:'https://example.org/item/'+(i+j),publishedAt:new Date(now-i-j).toISOString()
    })));
    db.exec('BEGIN');
    const note=db.prepare('INSERT INTO radar_creative_notes(event_id,item_ids_json,content,updated_at) VALUES(?,?,?,?)');
    const heat=db.prepare('INSERT INTO radar_heat(event_id,observed,score) VALUES(?,?,?)');
    for(let i=1;i<=size;i++){
      if(i<=notes) note.run(String(i),JSON.stringify([i]),'作者的批注'+i,now-i);
      for(let b=1;b<=buckets;b++) heat.run(String(i),now-b*1800000,(i+b)%100);
    }
    db.exec('COMMIT');
    const name=['radar',size,notes,buckets].join(':');
    assert.equal(radar.list('events').total,size);
    const read=mode=>JSON.stringify(radar.list(mode,0));
    await measure(name+':events',()=>read('events'));
    if(notes&&buckets){
      await measure(name+':all',()=>read('all'));
      const eventIds=Array.from({length:50},(_,i)=>String(i+1));
      await measure(name+':import50',()=>radar.curatedSelection({eventIds}));
    }
  } finally {store.close();}
}

async function mediaCase() {
  const files=Array.from({length:6},(_,i)=>{
    const name='图卡'+i+'.bin',path=join(temp,name);
    writeFileSync(path,Buffer.alloc(1024*1024,i+1));
    utimesSync(path,now/1000,now/1000);
    return {name,path};
  });
  await measure('zip:6MiB',()=>createZip(files));
  const expected=feishuDocument(normalize({title:'图文',url:'https://x.com/test/status/12345',
    blocks:Array.from({length:400},(_,i)=>i%5 ? {type:'p',runs:[{text:'段落'+i}]} :
      {type:'image',src:'https://pbs.twimg.com/media/a'+i+'.jpg'})}),new Date(now));
  const items=expected.blocks.map((block,i)=>({...block,block_id:'b'+i,parent_id:'doc01',
    ...(block.image?{image:{token:'media'+i}}:{})}));
  items.unshift({block_id:'doc01',block_type:1,page:{elements:[{text_run:{content:'图文'}}]},children:items.map(r=>r.block_id)});
  const call=async args=>args[2].endsWith('/blocks')?{items}:
    {files:[{name:'图文',type:'docx',token:'doc01',parent_token:'folder',owner_id:'owner'}]};
  const lookup=()=>matchingNotes(call,'folder','owner',expected);
  assert.equal((await lookup())[0]?.complete,true);
  await measure('feishu:match400',lookup);
}
try {
  if (process.argv[2]) await studioCase('snapshot',process.argv[2]);
  await studioCase('scale');
  await radarCase(50,0,0);
  await radarCase(500,0,0);
  await radarCase(500,250,0);
  await radarCase(500,250,336);
  await mediaCase();
  console.log(JSON.stringify(stats,null,2));
} finally {rmSync(temp,{recursive:true,force:true});}
