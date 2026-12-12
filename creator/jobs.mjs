import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

// SQLite 保存尚未交付的任务。内存只保存两个正在执行的控制器和等候旧接口响应的连接。
export function createJobs({ db, prepare, execute }) {
  // 独立的 SQLite 锁在进程退出时由系统释放，不影响主库查询和备份。
  // 在恢复中断任务前持有它，以免重复启动的服务误将其他进程的任务标为失败。
  const file = db.location();
  const lock = file ? new DatabaseSync(file + '.jobs.lock') : null;
  try {
    lock?.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    lock?.close();
    db.close();
    if (error.errcode === 5) throw Error('该工作区已在运行，请打开已有的知页窗口');
    throw error;
  }
  const lanes = ['draft', 'ideas'];
  const running = new Map();
  const waiting = new Map();
  const read = db.prepare("SELECT * FROM records WHERE id=? AND kind='job'");
  const next = db.prepare(`SELECT * FROM records WHERE kind='job'
    AND json_extract(content,'$.status')='queued' AND json_extract(content,'$.kind')=?
    ORDER BY updatedAt,rowid LIMIT 1`);
  const update = db.prepare(`UPDATE records SET kind=?,content=?,updatedAt=? WHERE id=? AND kind='job'`);
  const remove = db.prepare("DELETE FROM records WHERE kind='job' AND id=?");
  const pending = db.prepare(`SELECT id, json_remove(content,'$.payload') AS summary
    FROM records WHERE kind='job' ORDER BY updatedAt DESC,rowid DESC`);
  let closed = false;

  function list() {
    return pending.all().map((row) => ({ id: row.id, ...JSON.parse(row.summary) }));
  }
  function lookup(id) {
    const row = read.get(id);
    if (!row) throw Error('任务已结束或已移除，请刷新查看');
    return JSON.parse(row.content);
  }
  function store(id, job, kind = 'job') {
    const updatedAt = Date.now();
    if (!update.run(kind, JSON.stringify(job), updatedAt, id).changes) throw Error('任务已被移除');
    return updatedAt;
  }
  function summary(id, { payload, ...fields }) {
    return { id, ...fields };
  }
  function enqueue(input) {
    const { kind, requestId: id = randomUUID() } = input;
    if (!lanes.includes(kind)) throw Error('请选择创作或推荐选题');
    if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
      throw Error('任务编号无效');
    const existing = db.prepare('SELECT kind FROM records WHERE id=?').get(id);
    if (existing) {
      if (existing.kind === 'job') {
        const job = lookup(id);
        if (job.kind === kind) return summary(id, job);
      }
      if (existing.kind === 'draft' && kind === 'draft') return { id, kind, status: 'ready' };
      throw Error('该任务编号已被使用');
    }
    const job = { kind, status: 'queued', createdAt: Date.now(), ...prepare(input) };
    db.prepare("INSERT INTO records(id,kind,content,updatedAt) VALUES (?,'job',?,?)").run(
      id,
      JSON.stringify(job),
      job.createdAt
    );
    schedule(kind);
    return summary(id, job);
  }

  // 兼容已经打开的旧页面。断开 HTTP 连接不会中断模型进程。
  function wait(input) {
    const { id } = enqueue({ ...input, requestId: undefined });
    const result = Promise.withResolvers();
    waiting.set(id, result);
    return result.promise;
  }

  function schedule(kind) {
    if (closed || running.has(kind)) return;
    setImmediate(() =>
      processNext(kind).catch((error) => {
        // 存储本身故障时避免无休止重试，也不输出正文、技能或 CLI 原始响应。
        console.error('后台任务调度失败', error.code || error.name);
      })
    );
  }

  async function processNext(kind) {
    if (closed || running.has(kind)) return;
    const row = next.get(kind);
    if (!row) return;
    const id = row.id;
    const job = JSON.parse(row.content);
    const controller = new AbortController();
    const { signal } = controller;
    job.status = 'running';
    store(id, job);
    running.set(kind, { id, controller });
    try {
      const result = await execute(kind, job.payload, signal);
      if (signal.aborted || closed) return;
      if (kind === 'draft') {
        // 同一行原子转为草稿。进程中断时不会出现已有草稿却仍可重试的任务。
        const updatedAt = store(id, result, 'draft');
        waiting.get(id)?.resolve({ ...result, id, version: 1, updatedAt });
      } else {
        const { payload, ...meta } = job;
        store(id, { ...meta, status: 'ready', suggestions: result });
        waiting.get(id)?.resolve(result.map(({ title, angle, itemIds }) => ({ title, angle, itemIds })));
      }
    } catch (error) {
      if (signal.aborted || closed) return;
      const message =
        error.code || error instanceof TypeError
          ? '生成失败，请检查本机服务后重试'
          : String(error.message || '生成失败').slice(0, 280);
      waiting.get(id)?.reject(new Error(message));
      store(id, { ...job, status: 'failed', error: message });
    } finally {
      waiting.delete(id);
      if (running.get(kind)?.controller === controller) {
        running.delete(kind);
        schedule(kind);
      }
    }
  }

  function cancel({ id }) {
    const job = lookup(id);
    remove.run(id);
    waiting.get(id)?.reject(new Error('已取消生成'));
    waiting.delete(id);
    const live = running.get(job.kind);
    if (live?.id === id) {
      live.controller.abort();
      running.delete(job.kind);
      schedule(job.kind);
    }
    return { id };
  }
  function retry({ id }) {
    const job = lookup(id);
    if (job.status !== 'failed') throw Error('只能重试失败的任务');
    job.status = 'queued';
    delete job.error;
    store(id, job);
    schedule(job.kind);
    return summary(id, job);
  }
  // 由保存选题的同一笔事务调用，避免在多个窗口重复采纳。
  function accept(id, key, itemIds) {
    const job = lookup(id);
    const idea = job.suggestions?.find((x) => x.key === key);
    if (!idea || JSON.stringify(itemIds) !== JSON.stringify(idea.itemIds)) throw Error('推荐已处理或引用素材不匹配');
    job.suggestions = job.suggestions.filter((x) => x.key !== key);
    if (job.suggestions.length) store(id, job);
    else remove.run(id);
  }
  function close() {
    if (closed) return;
    closed = true;
    for (const { controller } of running.values()) controller.abort();
    for (const waiter of waiting.values()) waiter.reject(new Error('本机服务已停止'));
    waiting.clear();
    lock?.close();
  }
  // 不自动重复调用可能已经产生费用的任务。尚未开始的排队项可以直接继续。
  db.exec(`UPDATE records SET content=json_set(content,'$.status','failed','$.error','本机服务中断，请手动重试')
    WHERE kind='job' AND json_extract(content,'$.status')='running'`);
  for (const kind of lanes) schedule(kind);
  return { list, enqueue, wait, cancel, retry, accept, close };
}
