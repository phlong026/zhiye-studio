import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { normalizeSource, collectSource, providerStatus } from './sources.mjs';
import { skills, buildPrompt, outlineDraft, generateDraft, suggestTopics } from './writing.mjs';
import { createJobs } from './jobs.mjs';

const platforms = ['wechat', 'x', 'xhs'];
const initialFeeds = [
  ['少数派', 'https://sspai.com/feed'],
  ['爱范儿', 'https://www.ifanr.com/feed'],
  ['IT之家', 'https://www.ithome.com/rss/'],
];

function check(value, reason) {
  if (!value) throw new Error(reason);
  return value;
}
function field(value, name, max, optional = false) {
  const str = typeof value === 'string' ? value.trim() : '';
  check(optional || str, '请填写' + name);
  check(str.length <= max, name + '太长，最多 ' + max + ' 字');
  return str;
}
function ids(value, max = 12) {
  check(
    Array.isArray(value) && value.length <= max && value.every((id) => typeof id === 'string'),
    '条目错误或超过 ' + max + ' 项'
  );
  return [...new Set(value)];
}
function link(value) {
  if (!value) return '';
  check(URL.canParse(value), '请提供有效网址');
  const url = new URL(value);
  check(['https:', 'http:'].includes(url.protocol) && !url.password && !url.username, '只支持不带凭证的 HTTP(S) 网址');
  url.hash = '';
  return url.href;
}

export function createStudio({
  filename,
  defaults = true,
  collect = collectSource,
  generate = generateDraft,
  suggest = suggestTopics,
}) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS sources (
      id TEXT PRIMARY KEY, type TEXT, name TEXT, value TEXT, enabled INTEGER DEFAULT 1,
      minutes INTEGER, checkedAt INTEGER DEFAULT 0, error TEXT DEFAULT '', UNIQUE(type,value)
    );
    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY, sourceId TEXT, sourceName TEXT, type TEXT, title TEXT,
      url TEXT, summary TEXT, author TEXT, publishedAt TEXT, imageUrl TEXT,
      saved INTEGER DEFAULT 0, read INTEGER DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS item_url ON items(url) WHERE url != '';
    CREATE INDEX IF NOT EXISTS item_date ON items(publishedAt DESC);
    CREATE INDEX IF NOT EXISTS item_source ON items(sourceId);
    CREATE INDEX IF NOT EXISTS item_saved_date ON items(publishedAt) WHERE saved=1;
    CREATE INDEX IF NOT EXISTS item_unread_date ON items(publishedAt) WHERE read=0;
    CREATE TRIGGER IF NOT EXISTS sync_source_name AFTER UPDATE OF name ON sources
    WHEN NEW.name != OLD.name
    BEGIN
      UPDATE items SET sourceName=NEW.name WHERE sourceId=NEW.id;
    END;
    CREATE TABLE IF NOT EXISTS records (
      kind TEXT NOT NULL, id TEXT PRIMARY KEY, content TEXT, updatedAt INTEGER, version INTEGER DEFAULT 1
    );
    -- One index serves the job lanes, small record lists and the draft projection.
    -- Keep rowid as the explicit tie-breaker in queries, regardless of title.
    CREATE INDEX IF NOT EXISTS record_list ON records(
      kind,updatedAt,json_extract(content,'$.title'),json_extract(content,'$.platform'),
      json_extract(content,'$.mode'),json_extract(content,'$.topicId'),id,version
    );
  `);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const keys = {};
  const keyVersions = { wechat: 0, x: 0 };
  const inflight = new Map();
  // 1 启用、0 暂停；有历史素材的已取消订阅用 NULL 保留归属，重订时复用原 ID。
  const findSource = (id) => get('SELECT * FROM sources WHERE id=? AND enabled IS NOT NULL', id);
  const source = (id) => check(findSource(id), '找不到订阅源');
  const sources = () =>
    all(`SELECT s.*, (SELECT count(*) FROM items WHERE sourceId=s.id) AS count
    FROM sources s WHERE enabled IS NOT NULL ORDER BY rowid`);
  const minutes = (n) => {
    check([0, 30, 60, 180, 360, 1440].includes(n), '刷新周期无效');
    return n;
  };
  function addSource(input) {
    const { type, name, value } = normalizeSource(input);
    const row = get(
      `INSERT INTO sources(id,type,name,value,minutes) VALUES (?,?,?,?,?)
      ON CONFLICT(type,value) DO UPDATE SET name=excluded.name,minutes=excluded.minutes,enabled=1,checkedAt=0,error=''
      WHERE sources.enabled IS NULL RETURNING *`,
      randomUUID(),
      type,
      name,
      value,
      minutes(input.minutes ?? 0)
    );
    return check(row, '这个来源已存在');
  }
  // 第一次打开才添加订阅。用户主动移除后，即便清空所有来源也不重建。
  if (!get('PRAGMA user_version').user_version) {
    db.exec('BEGIN');
    if (defaults) for (const [name, value] of initialFeeds) addSource({ name, value, type: 'rss', minutes: 60 });
    db.exec('PRAGMA user_version = 1; COMMIT');
  }
  function changeSource(input) {
    const current = source(input.id);
    if (input.remove === true) {
      if (get('SELECT 1 FROM items WHERE sourceId=? LIMIT 1', current.id))
        run("UPDATE sources SET enabled=NULL,minutes=0,error='' WHERE id=?", current.id);
      else run('DELETE FROM sources WHERE id=?', current.id);
      return { removed: true };
    }
    run(
      'UPDATE sources SET enabled=?, minutes=?, name=? WHERE id=?',
      Number(input.enabled ?? !!current.enabled) ? 1 : 0,
      minutes(input.minutes ?? current.minutes),
      field(input.name ?? current.name, '名称', 120),
      current.id
    );
    return source(current.id);
  }
  function addItem(input, origin) {
    const id = randomUUID();
    const url = link(field(input.url, '网址', 4096, true));
    const date = origin && Date.parse(input.publishedAt) ? new Date(input.publishedAt) : new Date();
    const imageUrl = origin && input.imageUrl ? link(input.imageUrl) : '';
    const title = field(input.title, '素材标题', 1000);
    const summary = field(input.summary, '素材正文', 30000, true);
    const author = field(input.author, '作者', 200, true);
    // 同址公告可能改稿。只刷新原订阅的内容，保留收藏、已读、首次发布时间和素材引用。
    const row = get(
      `INSERT INTO items
      (id,sourceId,sourceName,type,title,url,summary,author,publishedAt,imageUrl) VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(url) WHERE url != '' DO UPDATE SET
        title=excluded.title, summary=excluded.summary, author=excluded.author, imageUrl=excluded.imageUrl
      WHERE items.sourceId=excluded.sourceId AND items.type!='manual'
        AND (items.title,items.summary,items.author,items.imageUrl)
          IS NOT (excluded.title,excluded.summary,excluded.author,excluded.imageUrl)
      RETURNING *`,
      id,
      origin?.id || '',
      origin?.name || '手动录入',
      origin?.type || 'manual',
      title,
      url,
      summary,
      author,
      date.toISOString(),
      imageUrl
    );
    if (origin) return row && (row.id === id ? 'added' : 'updated');
    return check(row, '此链接已在资讯流中');
  }
  async function syncOne(s, current) {
    const key = keys[s.type];
    const checkedAt = () => Math.max(Date.now(), s.checkedAt + 1);
    try {
      const rows = await collect(s, { keys: key ? { [s.type]: key } : {} });
      const origin = current();
      if (!origin) return { added: 0, updated: 0 };
      const counts = { added: 0, updated: 0 };
      db.exec('BEGIN');
      try {
        for (const row of rows) {
          const change = addItem(row, origin);
          if (change) counts[change]++;
        }
        run("UPDATE sources SET checkedAt=?,error='' WHERE id=?", checkedAt(), s.id);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return counts;
    } catch (err) {
      if (!current()) return { added: 0, updated: 0 };
      const message = String(err.message || '采集失败');
      const error = (key ? message.replaceAll(key, '[已隐藏]') : message).slice(0, 240);
      run('UPDATE sources SET checkedAt=?,error=? WHERE id=?', checkedAt(), error, s.id);
      return { added: 0, updated: 0, error };
    }
  }
  async function refresh(id, due = false) {
    const eligible = (s) => s.enabled && (!due || (s.minutes > 0 && Date.now() - s.checkedAt >= s.minutes * 60000));
    const list = id ? [source(id)] : sources().filter(eligible);
    const versions = { ...keyVersions };
    let added = 0,
      updated = 0;
    const errors = [];
    for (const planned of list) {
      // 前一项等待期间，后一项可能已被单独刷新、停用或更换授权。请求前和入库前都复查。
      const current = () => {
        const s = findSource(planned.id);
        if (!s || s.checkedAt !== planned.checkedAt || versions[s.type] !== keyVersions[s.type]) return;
        if (id ? s.enabled !== planned.enabled : !eligible(s)) return;
        return s;
      };
      const s = current();
      if (!s) continue;
      let job = inflight.get(s.id);
      if (!job?.current()) {
        job = {
          current,
          promise: syncOne(s, current).finally(() => {
            if (inflight.get(s.id) === job) inflight.delete(s.id);
          }),
        };
        inflight.set(s.id, job);
      }
      const result = await job.promise;
      added += result.added;
      updated += result.updated;
      if (result.error) errors.push(s.name + ' · ' + result.error);
    }
    return { added, updated, errors };
  }
  function feed({ filter, sourceId, q = '', offset = 0 } = {}) {
    const where = ['1=1'];
    const params = [];
    if (filter === 'saved') where.push('saved=1');
    if (filter === 'unread') where.push('read=0');
    if (sourceId) {
      where.push('sourceId=?');
      params.push(sourceId);
    }
    if (q.trim()) {
      where.push("instr(lower(title || ' ' || summary || ' ' || sourceName || ' ' || author), lower(?)) > 0");
      params.push(field(q, '检索词', 200));
    }
    const clause = ' FROM items WHERE ' + where.join(' AND ');
    const { total } = get('SELECT COUNT(*) AS total' + clause, ...params);
    const start = Math.max(0, Math.floor(Number(offset)) || 0);
    const items = all(
      'SELECT *' + clause + ' ORDER BY publishedAt DESC, rowid DESC LIMIT 30 OFFSET ?',
      ...params,
      start
    );
    return { items, total };
  }
  function mark({ id, read, saved }) {
    check(
      run(
        'UPDATE items SET read=coalesce(?,read), saved=coalesce(?,saved) WHERE id=?',
        typeof read === 'boolean' ? Number(read) : null,
        typeof saved === 'boolean' ? Number(saved) : null,
        id
      ).changes,
      '找不到素材'
    );
    return { id };
  }
  function loadItems(itemIds) {
    const selected = ids(itemIds);
    if (!selected.length) return [];
    const rows = all('SELECT * FROM items WHERE id IN (' + selected.map(() => '?').join(',') + ')', ...selected);
    return selected.map((id) =>
      check(
        rows.find((row) => row.id === id),
        '找不到选中的素材'
      )
    );
  }
  function decode(row) {
    return { ...JSON.parse(row.content), id: row.id, updatedAt: row.updatedAt, version: row.version };
  }
  const record = (kind, id) =>
    decode(check(get('SELECT * FROM records WHERE kind=? AND id=?', kind, id), '未找到这条记录'));
  const records = (kind) =>
    all('SELECT * FROM records WHERE kind=? ORDER BY updatedAt DESC,rowid DESC', kind).map(decode);
  function save(kind, data, id, version) {
    const json = JSON.stringify(data);
    if (id) {
      const out = run(
        'UPDATE records SET content=?, updatedAt=?, version=version+1 WHERE id=? AND kind=? AND version=?',
        json,
        Date.now(),
        id,
        kind,
        version
      );
      check(out.changes, '这份内容已更新，请重新打开最新版本后再修改');
    } else {
      id = randomUUID();
      run('INSERT INTO records(kind,id,content,updatedAt) VALUES (?,?,?,?)', kind, id, json, Date.now());
    }
    return record(kind, id);
  }
  const catalog = () => [...skills, ...records('skill')];
  function saveSkill(input) {
    const allowed = ids(input.platforms, 3);
    check(allowed.length && allowed.every((p) => platforms.includes(p)), '请选择技能适用平台');
    return save(
      'skill',
      {
        name: field(input.name, '技能名称', 60),
        description: field(input.description, '简介', 500, true),
        instructions: field(input.instructions, '技能指令', 24000),
        platforms: allowed,
        custom: true,
      },
      input.id,
      input.version
    );
  }
  function reference({ id, title, url, sourceName }) {
    return { id, title, url, sourceName };
  }
  function saveTopic(input) {
    const items = loadItems(input.itemIds);
    const topic = {
      title: field(input.title, '选题', 1000),
      angle: field(input.angle, '切入角度', 3000, true),
      itemIds: items.map((i) => i.id),
      items: items.map(reference),
    };
    if (!input.ideaJobId && !input.ideaKey) return save('topic', topic, input.id, input.version);
    check(!input.id && input.ideaJobId && input.ideaKey, '请重新选择一条推荐');
    db.exec('BEGIN IMMEDIATE');
    try {
      jobs.accept(input.ideaJobId, input.ideaKey, topic.itemIds);
      const result = save('topic', topic);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function brief(input) {
    check(platforms.includes(input.platform), '请选择目标平台');
    const available = catalog();
    const selected = ids(input.skillIds).map((id) =>
      check(
        available.find((s) => s.id === id),
        '技能不存在'
      )
    );
    check(selected.length && selected.every((s) => s.platforms.includes(input.platform)), '请选择适用的技能');
    return {
      topic: field(input.title, '选题', 1000),
      angle: field(input.angle, '切入角度', 3000, true),
      platform: input.platform,
      items: loadItems(input.itemIds),
      skills: selected,
    };
  }
  function validateContent(platform, input) {
    check(input && typeof input === 'object' && !Array.isArray(input), '请提供包含标题与正文的 JSON 对象');
    const cards = input.cards ?? [];
    check(
      Array.isArray(cards) && (platform === 'xhs' ? cards.length >= 3 && cards.length <= 9 : !cards.length),
      '小红书图卡需 3 至 9 张'
    );
    return {
      title: field(input.title, '标题', 1000),
      body: field(input.body, '正文', 150000),
      cards: cards.map((card) => ({
        title: field(card?.title, '图卡标题', 140),
        text: field(card?.text, '图卡正文', 1200),
      })),
    };
  }
  function ideaItems(input) {
    const items = loadItems(input.itemIds);
    check(items.length && items.every((item) => item.type !== 'manual'), '请选择公开的订阅资讯');
    return items.map((item) => ({
      ...reference(item),
      type: item.type,
      summary: Array.from(item.summary).slice(0, 400).join(''),
    }));
  }
  async function ideas(input, signal) {
    return suggest(ideaItems(input), { signal });
  }
  function prompt(input) {
    const example = {
      title: '标题',
      body: '正文',
      cards: input.platform === 'xhs' ? [{ title: '页面标题', text: '页面内容' }] : [],
    };
    return (
      buildPrompt(brief(input)) + '\n请直接返回 JSON 对象，不要使用代码围栏。字段示例为 ' + JSON.stringify(example)
    );
  }
  async function compose(input, signal) {
    const b = brief(input);
    check(['ai', 'outline', 'import'].includes(input.mode), '生成方式无效');
    if (input.topicId) record('topic', input.topicId);
    let result = input.result;
    if (input.mode === 'ai') result = await generate(b, { signal });
    if (input.mode === 'outline') result = outlineDraft(b);
    signal?.throwIfAborted();
    return save('draft', draftContent(b, input.topicId, input.mode, result));
  }
  function draftContent(b, topicId, mode, result) {
    return {
      ...validateContent(b.platform, result),
      platform: b.platform,
      topic: b.topic,
      topicId: topicId || '',
      mode,
      angle: b.angle,
      skillIds: b.skills.map((s) => s.id),
      skillNames: b.skills.map((s) => s.name),
      items: b.items.map(reference),
    };
  }
  const jobs = createJobs({
    db,
    prepare(input) {
      if (input.kind === 'ideas') {
        const items = ideaItems(input);
        const title = items[0].title + (items.length > 1 ? ' 等 ' + items.length + ' 条素材' : '');
        return { title, payload: { items } };
      }
      const b = brief(input);
      if (input.topicId) record('topic', input.topicId);
      return { title: b.topic, platform: b.platform, payload: { brief: b, topicId: input.topicId || '' } };
    },
    async execute(kind, payload, signal) {
      if (kind === 'draft') {
        const result = await generate(payload.brief, { signal });
        return draftContent(payload.brief, payload.topicId, 'ai', result);
      }
      const results = await suggest(payload.items, { signal });
      check(results.length, '未得到推荐选题，请更换素材');
      return results.map(({ title, angle, itemIds }) => ({
        key: randomUUID(),
        title,
        angle,
        itemIds,
        items: itemIds.map((id) =>
          reference(
            check(
              payload.items.find((item) => item.id === id),
              '推荐选题引用了无效素材'
            )
          )
        ),
      }));
    },
  });
  function editDraft(input) {
    const { id, version, updatedAt, ...original } = record('draft', input.id);
    const next = { ...original, ...validateContent(original.platform, input) };
    if (original.platform === 'xhs') {
      next.signature = field(input.signature ?? original.signature, '署名', 16, true);
      next.theme = input.theme ?? original.theme ?? 'ink';
      check(['ink', 'paper'].includes(next.theme), '请选择可用的图卡风格');
    }
    return save('draft', next, id, input.version);
  }
  function state() {
    const drafts = all(`SELECT id,version,updatedAt,json_extract(content,'$.title') AS title,
      json_extract(content,'$.platform') AS platform, json_extract(content,'$.mode') AS mode,
      json_extract(content,'$.topicId') AS topicId FROM records WHERE kind='draft' ORDER BY updatedAt DESC,rowid DESC`);
    return {
      jobs: jobs.list(),
      sources: sources(),
      providers: providerStatus(keys),
      syncing: [...inflight.keys()],
      skills: catalog(),
      topics: records('topic'),
      drafts,
      counts: get(
        `SELECT (SELECT count(*) FROM items) total,
                (SELECT count(*) FROM items WHERE saved=1) saved,
                (SELECT count(*) FROM items WHERE read=0) unread`
      ),
    };
  }
  function configure({ type, key }) {
    check(['wechat', 'x'].includes(type), '不支持的服务');
    const value = field(key, '密钥', 512, true);
    check(!value || [...value].every((c) => c.charCodeAt(0) >= 33 && c.charCodeAt(0) <= 126), '密钥中有不支持的字符');
    if ((keys[type] || '') !== value) keyVersions[type]++;
    if (value) keys[type] = value;
    else delete keys[type];
    return providerStatus(keys);
  }
  return {
    addSource,
    changeSource,
    addItem,
    refresh,
    feed,
    mark,
    state,
    saveTopic,
    saveSkill,
    configure,
    compose,
    editDraft,
    ideas,
    prompt,
    enqueue: jobs.enqueue,
    jobs: jobs.list,
    retryJob: jobs.retry,
    cancelJob: jobs.cancel,
    waitForJob: jobs.wait,
    draft: (id) => record('draft', id),
    close: () => {
      jobs.close();
      if (db.isOpen) db.close();
    },
  };
}
