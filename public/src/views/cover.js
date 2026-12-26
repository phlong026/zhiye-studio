import { $ } from "../core/dom.js";
import { request } from "../core/http.js";
import { poll } from "../core/poll.js";
import { JOB_POLL_INTERVAL_MS } from "../core/constants.js";
import { escapeHtml, toast, providerOptions, withLoading, confirmAction } from "../core/ui.js";
import { state } from "../core/state.js";
import { articleTopicTitle, getArticleTopicId, setArticleTopicId } from "../core/article-topic.js";

let bound = false;
let coverPoller = null;
let coverExists = null; // 尚未确认是否有旧封面时必须等待读取结果
let generating = false;
let candidateLoad = 0;
let coverLoad = 0;

function syncGenerateButton() {
  const button = $("#generate-cover");
  button.disabled = generating || coverExists === null || !currentCandidateId() || Boolean(state.coverPendingTopic);
}

function bindCover() {
  if (bound) return;
  bound = true;
  $("#cover-candidate").addEventListener("change", () => {
    const id = currentCandidateId();
    if (id && id !== "daily" && state.activeBatchId) setArticleTopicId(state.activeBatchId, Number(id), { silent: true });
    candidateLoad++;
    coverPoller?.cancel();
    loadCoverState().catch((error) => toast(error.message, "error"));
  });
  $("#generate-cover").addEventListener("click", (event) => {
    const id = currentCandidateId();
    if (generating || coverExists === null || !id || state.coverPendingTopic) return;
    generating = true;
    const batchId = state.activeBatchId;
    withLoading(event.currentTarget, "正在生成…", () => generateCover().catch((error) => {
      if (id !== currentCandidateId() || batchId !== state.activeBatchId) return;
      $("#cover-status").textContent = `生成失败：${error.message}`;
      toast(error.message, "error");
    })).finally(() => {
      generating = false;
      syncGenerateButton();
    });
  });
}

function currentCandidateId() {
  return $("#cover-candidate")?.value || "";
}

function renderAiStatus(status) {
  const target = $("#cover-ai-status");
  const link = $("#cover-ai-html");
  if (!target) return;
  target.hidden = true;
  target.textContent = "";
  if (link) { link.hidden = true; link.removeAttribute("href"); }
  if (!status?.exists) return;
  if (status.aiVisualFallback) {
    target.textContent = `这是一张旧版回退封面${status.aiVisualError ? `：${status.aiVisualError}` : ""}；重新生成将使用 AI 视觉流程。`;
    target.hidden = false;
    target.className = "cover-ai-status warning";
  } else if (status.mode === "ai-visual") {
    target.textContent = "AI 视觉封面已生成（HTML/CSS 截图，不调用文生图模型）";
    target.hidden = false;
    target.className = "cover-ai-status success";
  }
  if (link && status.aiVisualHtmlAvailable) {
    link.href = coverApi(currentCandidateId(), "/ai-html");
    link.hidden = false;
  }
}

async function loadCandidates() {
  const version = ++candidateLoad;
  const batch = state.batches.find((b) => b.id === state.activeBatchId);
  const select = $("#cover-candidate");
  if (!batch) { select.innerHTML = '<option value="">暂无记录</option>'; select.value = ""; select.disabled = true; state.coverCandidates = []; return true; }
  const [candidates, documents, hotspotCandidates] = await Promise.all([
    request(`/api/batches/${encodeURIComponent(batch.id)}/candidates`),
    request(`/api/batches/${encodeURIComponent(batch.id)}/documents`),
    request(`/api/batches/${encodeURIComponent(batch.id)}/candidates?kind=hotspot`),
  ]);
  if (version !== candidateLoad || batch.id !== state.activeBatchId) return false;
  const finalIds = new Set(documents.filter((d) => d.kind === "final").map((d) => d.candidate_row_id));
  const ready = candidates.filter((c) => finalIds.has(c.id));
  // 早报与排版页同一约定：创作记录级 daily-final 文档拼成伪候选 daily（参考 editor.js/preview.js）
  const dailyFinal = documents.find((d) => d.kind === "daily-final" && d.candidate_row_id == null);
  if (dailyFinal) ready.unshift({ id: "daily", candidate_id: "早报", hotspot_title: dailyFinal.title || "每日早报", category: "每日早报", daily: true });
  const preferredId = state.coverCandidateId;
  const storedId = getArticleTopicId(batch.id);
  const storedCandidate = candidates.find((c) => Number(c.id) === Number(storedId)) || null;
  const storedHotspot = hotspotCandidates.find((c) => Number(c.id) === Number(storedId)) || null;
  const selectedHotspot = storedHotspot || ((!storedId || !storedCandidate) && hotspotCandidates.length ? hotspotCandidates[0] : null);
  // 自主写作文章也通过当前选题切换；没有热点编辑室，但同样有编辑器、排版、封面三个阶段。
  const selectedStored = selectedHotspot || (storedCandidate && !storedHotspot ? storedCandidate : null);
  const topicMode = Boolean(selectedStored);
  if (selectedStored) setArticleTopicId(batch.id, selectedStored.id, { silent: true });
  const readyIds = new Set(ready.filter((c) => c.id !== "daily").map((c) => Number(c.id)));
  const pendingTopic = selectedStored && !readyIds.has(Number(selectedStored.id)) ? selectedStored : null;
  state.coverPendingTopic = pendingTopic;
  const preferred = ready.find((c) => String(c.id) === String(preferredId)) || (preferredId ? null : ready[0]) || null;
  if (preferredId && !preferred && !topicMode) toast("该文章没有可生成封面的终稿，请先在成稿链产出 09-FINAL.md");
  state.coverCandidateId = null;
  const hotspotIds = new Set(hotspotCandidates.map((c) => Number(c.id)));
  const topicRows = [...hotspotCandidates, ...candidates.filter((c) => !hotspotIds.has(Number(c.id)))];
  if (dailyFinal) topicRows.unshift(ready[0]);
  const optionRows = topicMode ? topicRows : ready;
  select.innerHTML = optionRows.length
    ? optionRows.map((item) => `<option value="${item.id}">${escapeHtml(item.candidate_id)} · ${escapeHtml(item.hotspot_title || articleTopicTitle(item))}${topicMode && !item.daily && !readyIds.has(Number(item.id)) ? "（待终稿）" : ""}</option>`).join("")
    : '<option value="">缺少成稿终稿，请先完成成稿链</option>';
  const selected = preferredId === "daily" ? preferred : selectedStored || preferred;
  select.value = selected ? String(selected.id) : "";
  select.disabled = !optionRows.length;
  state.coverCandidates = topicMode
    ? topicRows.map((item) => ({ ...item, hotspot_title: item.hotspot_title || articleTopicTitle(item), pendingFinal: !item.daily && !readyIds.has(Number(item.id)) }))
    : ready;
  return true;
}

function renderArticleInfo() {
  const candidate = (state.coverCandidates || []).find((c) => String(c.id) === currentCandidateId());
  const info = $("#cover-article-info");
  if (!candidate) { info.innerHTML = '<div class="empty-state">没有可生成封面的文章</div>'; return; }
  info.innerHTML = `<div class="delivery-item"><small>标题</small><b>${escapeHtml(candidate.hotspot_title)}</b></div>`
    + `<div class="delivery-item"><small>分类 / 角度</small>${escapeHtml(candidate.category || "未分类")}${candidate.angle ? ` · ${escapeHtml(candidate.angle)}` : ""}</div>`;
}

function coverApi(id, suffix = "") {
  return id === "daily"
    ? `/api/batches/${encodeURIComponent(state.activeBatchId)}/daily/cover${suffix}`
    : `/api/candidates/${id}/cover${suffix}`;
}

async function loadCoverState() {
  const version = ++coverLoad;
  const batchId = state.activeBatchId;
  const id = currentCandidateId();
  const candidate = (state.coverCandidates || []).find(item => String(item.id) === id);
  state.coverPendingTopic = candidate?.pendingFinal ? candidate : null;
  const pendingTopic = state.coverPendingTopic;
  renderArticleInfo();
  const img = $("#cover-image"), empty = $("#cover-empty"), download = $("#download-cover");
  coverExists = null;
  img.hidden = true;
  img.removeAttribute("src");
  download.hidden = true;
  download.removeAttribute("href");
  empty.hidden = false;
  renderAiStatus({ exists: false });
  syncGenerateButton();
  if (!id) {
    empty.textContent = "暂无可生成封面的终稿";
    $("#cover-status").textContent = "";
    return;
  }
  if (pendingTopic) {
    empty.innerHTML = `<b>${escapeHtml(pendingTopic.candidate_id || "")} · ${escapeHtml(pendingTopic.hotspot_title || pendingTopic.title || "")}</b><br>该选题尚未生成终稿，不能生成封面。<br><a class="primary-button" href="#editor">去文章编辑器</a>`;
    $("#cover-status").textContent = "当前选题尚未完成终稿，请先保存终稿后再生成封面。";
    return;
  }
  $("#cover-status").textContent = "正在读取封面…";
  if (empty) empty.innerHTML = '当前文章尚未生成封面图<br><small>点击上方“生成封面图”</small>';
  const current = () => version === coverLoad && id === currentCandidateId() && batchId === state.activeBatchId;
  let status;
  try { status = await request(coverApi(id)); }
  catch (error) {
    if (!current()) return;
    $("#cover-status").textContent = "封面读取失败，请刷新后重试";
    throw error;
  }
  if (!current()) return;
  coverExists = status.exists;
  syncGenerateButton();
  renderAiStatus(status);
  if (status.exists) {
    const url = `${coverApi(id, "/local")}?v=${encodeURIComponent(status.modifiedAt)}`;
    img.src = url; img.hidden = false; empty.hidden = true;
    download.href = url; download.hidden = false;
    const modeLabel = status.mode === "ai-visual" ? "AI 视觉封面" : "已有封面图";
    $("#cover-status").textContent = `${modeLabel} · ${new Date(status.modifiedAt).toLocaleString("zh-CN")} · 可重新生成覆盖`;
  } else {
    img.hidden = true; empty.hidden = false; download.hidden = true;
    $("#cover-status").textContent = "尚未生成封面图";
  }
}

async function pollCoverJob(jobId, candidateId, batchId) {
  coverPoller?.cancel();
  coverPoller = poll(async () => {
    const job = await request(`/api/jobs/${jobId}`);
    if (candidateId !== currentCandidateId() || batchId !== state.activeBatchId) return true;
    const owner = job.candidateId ?? job.candidate_id;
    if (owner != null && String(owner) !== candidateId) return true;
    if (job.status === "running" || job.status === "queued") {
      $("#cover-status").textContent = job.progress || "正在生成 AI 视觉封面…";
      return false;
    }
    if (job.status === "completed") {
      toast("封面图已生成", "success");
      await loadCoverState();
    } else {
      $("#cover-status").textContent = `生成失败：${job.error || "未知错误"}`;
    }
    return true;
  }, { interval: JOB_POLL_INTERVAL_MS });
  await coverPoller.promise;
}

async function generateCover() {
  const id = currentCandidateId();
  const batchId = state.activeBatchId;
  if (!id || state.coverPendingTopic) return toast("请先选择终稿");
  if (coverExists && !await confirmAction("重新生成将覆盖当前已生成的封面图，是否继续？", { confirmText: "重新生成" })) return;
  if (id !== currentCandidateId() || batchId !== state.activeBatchId) return;
  const job = await request(coverApi(id, "/generate"), {
    method: "POST",
    body: JSON.stringify({ provider: $("#cover-provider").value || undefined }),
  });
  if (id !== currentCandidateId() || batchId !== state.activeBatchId) return;
  $("#cover-status").textContent = "AI 视觉封面任务已入队…";
  await pollCoverJob(job.id, id, batchId);
}

export default async function loadCoverView() {
  bindCover();
  coverLoad++;
  coverExists = null;
  syncGenerateButton();
  const prov = $("#cover-provider");
  if (prov) prov.innerHTML = providerOptions(state.models?.defaultProvider || "");
  if (await loadCandidates()) await loadCoverState();
}
