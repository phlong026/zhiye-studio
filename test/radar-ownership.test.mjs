import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/platform/core/store.mjs';
import { Radar } from '../server/features/collection/application/radar.mjs';
import { digest, extractionPrompt, inputOf } from '../server/features/collection/application/radar-facts.mjs';

const now=1800000000000;
function fixture(t) {
  const store=new Store(':memory:');
  t.after(()=>store.close());
  const radar=new Radar(store,null,()=>false,{clock:()=>now,accountContext:()=>({})});
  radar.save('feed','来源',['简报甲和乙','甲','乙'].map((title,i)=>({title,url:'https://example.org/'+i})));
  const db=store.db;
  const group=groups=>db.prepare('INSERT OR REPLACE INTO radar_judgment VALUES (1,?,?,?,?)')
    .run('test',now,3,JSON.stringify(groups));
  return {radar,db,group};
}
const a={eventId:'a',ids:[1,2],title:'甲',evidence:{1:'甲',2:'甲'}};
const b={eventId:'b',ids:[1,3],title:'乙',evidence:{1:'乙',3:'乙'}};

test('首次打开工作区可直接用素材编号建创作，不依赖提前浏览事件页',async t=>{
  const {radar}=fixture(t);
  const {selection}=await radar.prepareCuratedTopics({itemIds:[1]});
  assert.equal(selection.items[0].id,1);
  assert.equal(selection.items[0].radarFacts,undefined);
});

test('同一简报参与两个事件，批注展示、交接、清空不越界',t=>{
  const {radar,group}=fixture(t);
  group([a,b]);
  radar.saveCreativeNote('a','成本');
  radar.saveCreativeNote('b','权限');
  const read=()=>Object.fromEntries(radar.list('events').items.map(e=>[e.id,e.creativeNote]));
  assert.deepEqual(read(),{a:'成本',b:'权限'});
  assert.deepEqual(radar.curatedSelection({eventIds:['b']}).items.map(i=>i.radarCreativeNote),['权限','权限']);
  radar.saveCreativeNote('b','');
  assert.deepEqual(read(),{a:'成本',b:''});
});

test('单条批注随唯一归组继承，分拆歧义时保留原记录，不能误删',t=>{
  const {radar,group,db}=fixture(t);
  radar.saveCreativeNote('1','简报原注');
  group([a]);
  assert.equal(radar.list('events').items.find(e=>e.id==='a').creativeNote,'简报原注');
  group([a,b]);
  radar.saveCreativeNote('b','');
  assert.equal(db.prepare("SELECT content FROM radar_creative_notes WHERE event_id='1'").get()?.content,'简报原注');
  group([a]);
  radar.saveCreativeNote('a','更新');
  assert.equal(radar.list('events').items.find(e=>e.id==='a').creativeNote,'更新');
});

test('复用事实按当前原文、素材、事件证据匹配，拒绝串用、过期或有歧义的事实',t=>{
  const {db,radar,group}=fixture(t);
  group([a,b]);
  radar.list('events');
  const one=['甲方','更新','产品','产品更新','甲场','甲'];
  const two=['乙方','发布','工具','发布','乙场','乙'];
  const write=(id,facts)=>{
    const row=db.prepare('SELECT * FROM radar_items WHERE id=?').get(id);
    db.prepare('INSERT OR REPLACE INTO radar_facts VALUES (?,?,?)').run(id,digest([extractionPrompt,inputOf(row)]),JSON.stringify(facts));
  };
  write(1,[one,two]);
  const select=()=>radar.curatedSelection({eventIds:['b']}).items.map(item=>item.radarFacts);
  assert.deepEqual(select(),[two,undefined]);
  write(1,[two,two]);
  assert.deepEqual(select(),[undefined,undefined]);
  write(3,[two]);
  assert.deepEqual(select(),[undefined,two]);
  db.exec("UPDATE radar_items SET title='另一件事' WHERE id=3");
  assert.deepEqual(select(),[undefined,undefined]);
});

test('上一热度桶包括七天边界与零值，排除当前桶和过期数据，分组与单帖一致',t=>{
  const {db,radar,group}=fixture(t);
  group([a]);
  const put=db.prepare('INSERT INTO radar_heat(event_id,observed,score) VALUES(?,?,?)');
  const first=now-7*86400000;
  put.run('a',first,0);
  put.run('a',now,89);
  put.run('3',first-1,99);
  const scores=()=>Object.fromEntries(radar.list('events').items.map(event=>[event.id,event.previousScore]));
  assert.deepEqual(scores(),{a:0,3:null});
  put.run('3',now-600000,24);
  put.run('3',now-300000,10);
  assert.deepEqual(scores(),{a:0,3:10});
});

test('一次刷新只批量读取一次批注和逐事件反馈，空白工作区不残留上轮数据',t=>{
  const {db,radar}=fixture(t);
  radar.saveCreativeNote('1','原注');
  const prepare=db.prepare.bind(db),reads=[];
  db.prepare=sql=>{reads.push(sql);return prepare(sql);};
  assert.equal(radar.list('events').items.find(i=>i.id===1).creativeNote,'原注');
  assert.equal(reads.filter(q=>q.includes('FROM radar_creative_notes')).length,1);
  assert.equal(reads.filter(q=>q.includes('FROM radar_feedback WHERE event_id=')).length,0);
  radar.saveCreativeNote('1','');
  assert.equal(radar.list('events').items.find(i=>i.id===1).creativeNote,'');
});

test('已明确选中的事件优先于简报首个归组，不能多关联另一个事件',t=>{
  const {radar,db,group}=fixture(t);
  group([a,b]);
  const selection=radar.curatedSelection({eventIds:['b']});
  assert.deepEqual(radar.curatedSelection({eventIds:['b'],itemIds:[1]}).link.eventIds,['b']);
  const batch=radar.store.createBatch({title:'单一归属',date:'2026-12-26'});
  const result=radar.linkBatch(batch.id,selection.link);
  assert.deepEqual(result.eventIds,['b']);
  assert.equal(db.prepare('SELECT count(*) AS n FROM radar_event_links WHERE batch_id=?').get(batch.id).n,1);
});
