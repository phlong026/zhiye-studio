import { renderCard, wechatHtml, markdown } from './exports.mjs';

export function makeEditor({
  $,
  esc,
  i,
  btn,
  tool,
  toast,
  request,
  platforms,
  icons,
  state,
  render,
  submitJob,
  reload,
  openDialog,
  closeDialog,
}) {
  let current = null,
    dirty = false,
    selected = [],
    inputs = [],
    cardIndex = 0;
  const platformIds = Object.keys(platforms);
  const stamp = (at) =>
    new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const draftLabel = (mode) => ({ ai: 'AI 草稿', outline: '本地提纲', import: '外部导入' })[mode];
  const pill = (platform) => `<span class="pill ${platform}">${i(icons[platform], 16)}${platforms[platform]}</span>`;
  const selectedSources = (items) =>
    items.length
      ? `<div class="refs">${items.map((it) => `<div>${i('link', 15)}<span class="truncate">${esc(it.title)}</span>${it.url ? `<a target="_blank" rel="noreferrer" href="${esc(it.url)}" title="查看原文">${i('external-link', 15)}</a>` : ''}</div>`).join('')}</div>`
      : '';
  const ideaFields = (
    items,
    topic
  ) => `<label>选题<input name="title" required maxlength="1000" placeholder="这次想写什么？" value="${esc(topic?.title || items[0]?.title)}"></label>
    <label>切入角度<textarea name="angle" rows="3" maxlength="3000" placeholder="想写给谁看？加上你的观点、经验或需要解答的问题。">${esc(topic?.angle)}</textarea></label>${selectedSources(items)}`;
  function topicForm(items, topic) {
    openDialog(
      topic?.id ? '编辑选题' : '存为选题',
      ideaFields(items, topic),
      async (data) => {
        await request('topic', {
          ...data,
          id: topic?.id,
          version: topic?.version,
          itemIds: items.map((it) => it.id),
          ideaJobId: topic?.ideaJobId,
          ideaKey: topic?.ideaKey,
        });
        closeDialog();
        await render('topics');
        toast('选题已保存');
      },
      '保存选题'
    );
  }

  function compose(items, topic = null, platform = 'wechat', preferred = []) {
    let submitting = false;
    inputs = items;
    openDialog(
      '新建创作',
      `${ideaFields(items, topic)}
      <fieldset><legend>目标平台</legend><div class="choices">${platformIds.map((id) => `<label class="option"><input type="radio" name="platform" value="${id}" ${id === platform ? 'checked' : ''}>${i(icons[id])}${platforms[id]}</label>`).join('')}</div></fieldset>
      <fieldset><legend>组合技能 <small>按勾选顺序交给模型</small></legend><div id="skill-choice"></div></fieldset>
      <p class="hint">本机 Codex 将在后台生成，消耗账号额度。提交后可关闭页面，成稿会自动存入草稿箱。</p>
      <details class="handoff"><summary>用 DSH 或其他助手创作</summary>
        <p class="hint">复制含所选素材和技能的指令，交给你信任的助手。将返回的 JSON 粘贴到下方，导入时不会调用模型。</p>
        ${btn('copy-prompt', '复制指令', 'copy')}
        <textarea id="external" aria-label="外部助手成稿" rows="4" placeholder="粘贴包含 title、body、cards 的 JSON"></textarea>
        ${btn('import-result', '导入成稿', 'upload', 'primary')}
      </details>
      <div class="dialog-buttons compose-buttons">${btn('outline', '本地提纲', 'file-text')}<button class="btn primary" type="submit">${i('sparkles', 17)}AI 生成</button></div>`,
      null,
      null,
      true
    );
    const form = $('#dialog-form');
    const refreshSkills = (initial = false) => {
      const platform = form.elements.platform.value;
      const valid = state().skills.filter((s) => s.platforms.includes(platform));
      if (initial)
        selected = preferred.length
          ? preferred.filter((id) => valid.some((s) => s.id === id))
          : ['facts', platform, 'review'];
      $('#skill-choice').innerHTML = valid
        .map((s) => {
          const n = selected.indexOf(s.id);
          return `<button type="button" data-skill="${s.id}" title="${esc(s.description)}" class="skill-choice ${n !== -1 ? 'chosen' : ''}" aria-pressed="${n !== -1}"><span>${n !== -1 ? n + 1 : i('plus', 13)}</span>${esc(s.name)}</button>`;
        })
        .join('');
    };
    refreshSkills(true);
    form.onchange = (e) => {
      if (e.target.name === 'platform') {
        preferred = [];
        refreshSkills(true);
      }
    };
    form.onclick = (e) => {
      const control = e.target.closest('[data-skill]');
      if (!control) return;
      const id = control.dataset.skill;
      selected = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
      refreshSkills();
    };
    async function submit(mode) {
      if (submitting || !form.reportValidity()) return;
      const req = {
        ...Object.fromEntries(new FormData(form)),
        itemIds: inputs.map((it) => it.id),
        topicId: topic?.id,
        skillIds: selected,
        mode,
      };
      const error = form.querySelector('.dialog-error');
      error.textContent = '';
      try {
        if (mode === 'prompt') {
          const { prompt } = await request('prompt', req);
          await navigator.clipboard.writeText(prompt);
          form.querySelector('[data-action="copy-prompt"]').textContent = '已复制';
          return;
        }
        if (mode === 'import') {
          let raw = form.querySelector('#external').value.trim();
          if (raw.startsWith('```') && raw.endsWith('```')) raw = raw.slice(3, -3).trim().replace(/^json/i, '');
          try {
            req.result = JSON.parse(raw);
          } catch {
            throw Error('未识别成稿，请粘贴助手返回的完整 JSON。');
          }
        }
        if (mode !== 'ai' && current && dirty && !confirm('修改尚未保存，切换到新稿会丢失当前修改。确认继续？')) return;
        submitting = true;
        form.querySelectorAll('button,input,textarea').forEach((el) => (el.disabled = true));
        if (mode === 'ai') {
          await submitJob({ ...req, kind: 'draft' }, form);
          return;
        }
        const draft = await request('compose', req);
        if (!form.isConnected || !form.closest('dialog').open) {
          toast('草稿已存入草稿箱');
          return;
        }
        closeDialog();
        dirty = false;
        await render('editor', '', draft);
      } catch (err) {
        if (!form.isConnected) toast('请从草稿箱查看最新状态');
        else error.textContent = err.message;
      } finally {
        submitting = false;
        form.querySelectorAll('button,input,textarea').forEach((el) => (el.disabled = false));
      }
    }
    form.onsubmit = (e) => {
      e.preventDefault();
      submit('ai');
    };
    form.querySelector('[data-action="import-result"]').onclick = () => submit('import');
    form.querySelector('[data-action="outline"]').onclick = () => submit('outline');
    form.querySelector('[data-action="copy-prompt"]').onclick = () => submit('prompt');
  }

  function skillForm(skill) {
    const custom = !skill || skill.custom;
    openDialog(
      skill ? (custom ? '编辑技能' : '内置技能') : '添加技能',
      `
      ${custom ? `<label class="import">${i('upload', 17)}导入 SKILL.md 或文本<input type="file" accept=".md,.txt" id="file"></label>` : ''}
      <label>名称<input name="name" required maxlength="60" value="${esc(skill?.name)}" ${custom ? '' : 'readonly'}></label>
      <label>简介<input name="description" maxlength="500" value="${esc(skill?.description)}" ${custom ? '' : 'readonly'}></label>
      <fieldset><legend>适用平台</legend><div class="options">${platformIds.map((id) => `<label><input name="platforms" type="checkbox" value="${id}" ${!skill || skill.platforms.includes(id) ? 'checked' : ''} ${custom ? '' : 'disabled'}>${platforms[id]}</label>`).join('')}</div></fieldset>
      <label>写作指令<textarea rows="8" name="instructions" maxlength="24000" required ${custom ? '' : 'readonly'}>${esc(skill?.instructions)}</textarea></label>
      <p class="hint">只读取技能中的文字指令，不执行附件、外部脚本或发布操作。请勿粘贴密钥。</p>`,
      custom
        ? async (values, form) => {
            const platforms = new FormData(form).getAll('platforms');
            await request('skill', { ...values, id: skill?.id, version: skill?.version, platforms });
            closeDialog();
            await render('skills');
            toast('技能已保存');
          }
        : null,
      '保存技能',
      true
    );
    if (custom)
      $('#file').onchange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const form = $('#dialog-form');
        if (file.size > 100000) {
          form.querySelector('.dialog-error').textContent = '技能文件超过 100 KB';
          return;
        }
        const contents = (await file.text()).replaceAll('\r\n', '\n').trim();
        const end = contents.startsWith('---\n') ? contents.indexOf('\n---', 4) : -1;
        const meta = end > 0 ? contents.slice(4, end).split('\n') : [];
        const get = (key) =>
          meta
            .find((row) => row.startsWith(key + ':'))
            ?.slice(key.length + 1)
            .trim();
        form.elements.name.value = get('name') || file.name.split('.')[0];
        form.elements.description.value = get('description') || '';
        form.elements.instructions.value = end > 0 ? contents.slice(end + 4).trim() : contents;
      };
  }
  function draftValues() {
    const cards = [...document.querySelectorAll('.card-edit')].map((row) => ({
      title: row.querySelector('.card-title').value,
      text: row.querySelector('.card-text').value,
    }));
    const design = cards.length ? { signature: $('#signature').value, theme: $('#theme').value } : {};
    return { ...current, ...design, title: $('#title').value, body: $('#body').value, cards };
  }
  function preview() {
    const values = draftValues();
    const target = $('#preview');
    $('#chars').textContent = Array.from(values.body.trim()).length + ' 字';
    if (values.platform === 'xhs') {
      try {
        const canvas = renderCard(
          values.cards[cardIndex],
          cardIndex,
          values.cards.length,
          values.theme,
          values.signature
        );
        target.replaceChildren(canvas);
        $('#index').textContent = cardIndex + 1 + ' / ' + values.cards.length;
      } catch (err) {
        target.textContent = err.message;
      }
    } else if (values.platform === 'wechat') target.innerHTML = wechatHtml(values);
    else target.innerHTML = `<h2>${esc(values.title)}</h2><div class="x-copy">${esc(values.body)}</div>`;
  }
  function editorPage(draft, header) {
    current = draft;
    dirty = false;
    cardIndex = 0;
    const { title, body, items, cards, platform } = draft;
    header(
      '编辑草稿',
      btn('back', '草稿箱', 'arrow-left', 'bare') +
        btn('adapt', '另写版本', 'stack-2') +
        btn('save-draft', '保存', 'device-floppy', 'primary')
    );
    $('#page').innerHTML = `<div class="editor">
      <section id="copy">
        <div class="editor-status">${pill(platform)}<span>${draftLabel(draft.mode)}</span><span id="saved">已保存</span><span id="chars"></span></div>
        <textarea rows="1" id="title" aria-label="稿件标题" maxlength="1000">${esc(title)}</textarea>
        <textarea id="body" aria-label="正文" maxlength="150000">${esc(body)}</textarea>
        ${items.length ? `<details><summary>参考素材（${items.length}）</summary>${selectedSources(items)}</details>` : ''}
        ${cards.map((card, n) => `<div class="card-edit"><b>第 ${n + 1} 页${n === 0 ? ' · 封面' : ''}</b><textarea class="card-title" rows="1" aria-label="第 ${n + 1} 页标题" maxlength="140">${esc(card.title)}</textarea><textarea class="card-text" aria-label="第 ${n + 1} 页正文" rows="3" maxlength="1200">${esc(card.text)}</textarea></div>`).join('')}
      </section>
      <section class="proof"><div class="proof-top"><b>${cards.length ? '图卡预览' : '文章预览'}</b>${cards.length ? `<input id="signature" aria-label="图卡署名" placeholder="署名（可选）" maxlength="16" value="${esc(draft.signature)}"><select id="theme" aria-label="图卡风格"><option value="ink">松柏绿</option><option value="paper">杏仁黄</option></select>` : ''}</div>
        <div id="preview" class="preview ${platform}"></div>
        ${cards.length ? `<div class="pager">${tool('prev-card', '上一张', 'chevron-left')}<span id="index"></span>${tool('next-card', '下一张', 'chevron-right')}${btn('png', '下载本页', 'photo')}${btn('bundle', '整组下载', 'download', 'primary')}</div>` : ''}
        <div class="exports">${btn('copy-draft', platform === 'wechat' ? '复制公众号排版' : '复制正文', 'copy', 'primary')}${btn('download', '导出 Markdown', 'download')}</div></section>
      </div>`;
    const onEdit = (e) => {
      dirty = true;
      $('#saved').textContent = '有修改未保存';
      const card = e.target.closest('.card-edit');
      if (card) cardIndex = [...document.querySelectorAll('.card-edit')].indexOf(card);
      preview();
    };
    $('#copy').oninput = onEdit;
    if (cards.length) {
      $('#theme').value = draft.theme || 'ink';
      $('#theme').onchange = onEdit;
      $('#signature').oninput = onEdit;
    }
    preview();
  }
  function download(blob, name) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  }
  function jobRow(job) {
    const failed = job.status === 'failed';
    const status = failed ? '生成失败' : job.status === 'running' ? '生成中' : '排队中';
    return `<div class="record job">
      ${job.kind === 'draft' ? pill(job.platform) : `<span class="pill">${i('sparkles', 16)}选题</span>`}
      <div class="record-body"><b class="plain-title">${esc(job.title)}</b>
      <small class="${failed ? 'danger' : 'job-status'}">${status} · ${stamp(job.createdAt)}</small>
      ${failed ? `<p class="danger">${esc(job.error)}</p>` : ''}</div>
      <div class="actions">${failed ? btn('job-retry', '重试', 'refresh', '', job.id) : ''}
        ${btn('job-cancel', failed ? '移除' : '取消生成', '', 'bare', job.id)}</div>
    </div>`;
  }
  function suggestions(job) {
    return `<section class="recommendations">
      <div class="recommendation-head"><b>${i('sparkles', 16)} AI 推荐 · 待选</b>
        <small>${stamp(job.createdAt)}</small>${btn('job-cancel', '移除本组', '', 'bare', job.id)}</div>
      <div class="idea-grid">${job.suggestions
        .map(
          (idea) => `<button class="idea" data-action="accept-idea" data-id="${job.id}" data-key="${idea.key}">
        <b>${esc(idea.title)}</b><p>${esc(idea.angle)}</p>
        <span>${idea.items.length} 条素材 · 编辑选题 ${i('arrow-up-right', 14)}</span>
      </button>`
        )
        .join('')}</div>
    </section>`;
  }
  function view(page, draft, { header, empty }) {
    const { skills, topics, drafts, jobs } = state();
    const tasks = jobs.filter((job) => job.kind === (page === 'topics' ? 'ideas' : 'draft'));
    const ready = tasks.filter((job) => job.status === 'ready');
    const ongoing = tasks.filter((job) => job.status !== 'ready');
    if (page === 'editor') return editorPage(draft, header);
    const content = (count, body) =>
      ($('#page').innerHTML = `<section class="workspace"><div class="sub-title">${count}</div>${body}</section>`);
    if (page === 'topics') {
      header('选题库', btn('topic-new', '新建选题', 'plus', 'primary'));
      content(
        '已保存 ' +
          topics.length +
          ' 个选题' +
          (ready.length ? ' · ' + ready.reduce((n, job) => n + job.suggestions.length, 0) + ' 个待选' : ''),
        `${ready.map(suggestions).join('')}<div class="rows">${ongoing.map(jobRow).join('')}${
          topics
            .map(
              (
                t
              ) => `<div class="record"><div class="record-body"><button class="plain-title" data-action="edit-topic" data-id="${t.id}">${esc(t.title)}</button>
        <p>${esc(t.angle || t.items.map((it) => it.sourceName).join(' · '))}</p>
        <small>${t.items.length} 条素材 · ${drafts.filter((d) => d.topicId === t.id).length} 份草稿 · ${stamp(t.updatedAt)}</small></div>
        <div class="actions">${tool('edit-topic', '编辑选题', 'edit', t.id)}${btn('from-topic', '开始创作', 'feather', '', t.id)}</div></div>`
            )
            .join('') ||
          (tasks.length
            ? ''
            : empty(
                'bulb',
                '准备写点什么？',
                '从资讯流选取一条或多条素材，也可以先记下想法。',
                btn('go', '浏览资讯', 'news', 'primary', 'feed')
              ))
        }</div>`
      );
    } else if (page === 'drafts') {
      header('草稿箱', btn('compose', '新建创作', 'plus', 'primary'));
      content(
        '共 ' + drafts.length + ' 份草稿',
        `<div class="rows">${ongoing.map(jobRow).join('')}${
          drafts
            .map(
              (d) => `<button class="record draft" data-action="open-draft" data-id="${d.id}">${pill(d.platform)}
        <div class="record-body"><b class="plain-title">${esc(d.title)}</b><small>${draftLabel(d.mode)} · ${stamp(d.updatedAt)} 更新</small></div>${i('chevron-right')}</button>`
            )
            .join('') ||
          (tasks.length
            ? ''
            : empty(
                'files',
                '还没有草稿',
                '从一条资讯或一个选题开始写作。',
                btn('compose', '新建创作', 'feather', 'primary')
              ))
        }</div>`
      );
    } else {
      header('技能库', btn('skill-new', '添加技能', 'plus', 'primary'));
      content(
        '共 ' + skills.length + ' 个技能，在创作时按顺序组合使用。',
        `<div class="skill-grid">${skills.map((s) => `<button class="tile" data-action="skill" data-id="${s.id}"><span class="tile-top"><span class="tile-icon">${i(icons[s.id] || 'puzzle', 23)}</span><small>${s.custom ? '自定义' : '内置'}</small></span><b>${esc(s.name)}</b><p>${esc(s.description || s.instructions.slice(0, 90))}</p><span>${s.platforms.map((p) => platforms[p]).join(' · ')}</span></button>`).join('')}</div>`
      );
    }
  }
  async function action(action, id, button) {
    const topic = state().topics.find((t) => t.id === id);
    switch (action) {
      case 'accept-idea': {
        const job = state().jobs.find((j) => j.id === id);
        const idea = job?.suggestions?.find((item) => item.key === button.dataset.key);
        if (!idea) return toast('推荐已更新，请重新打开选题库');
        return topicForm(idea.items, { ...idea, ideaJobId: id, ideaKey: idea.key });
      }
      case 'back':
        return render('drafts');
      case 'topic-new':
        return topicForm([]);
      case 'edit-topic':
        return topicForm(topic.items, topic);
      case 'from-topic':
        return compose(topic.items, topic);
      case 'adapt':
        return compose(
          current.items,
          { title: current.topic, angle: current.angle, id: current.topicId },
          current.platform,
          current.skillIds
        );
      case 'skill-new':
        return skillForm();
      case 'skill':
        return skillForm(state().skills.find((s) => s.id === id));
      case 'open-draft':
        return render('editor', '', await request('draft?id=' + id));
      case 'save-draft': {
        const payload = draftValues();
        const saved = await request('save', payload);
        if (current?.id !== payload.id) return;
        dirty = JSON.stringify(payload) !== JSON.stringify(draftValues());
        current = saved;
        $('#saved').textContent = dirty ? '有修改未保存' : '已保存';
        await reload();
        toast('已保存到草稿箱');
        break;
      }
      case 'copy-draft': {
        const values = draftValues();
        if (current.platform === 'wechat') {
          await navigator.clipboard.write([
            new ClipboardItem({
              'text/html': new Blob([wechatHtml(values)], { type: 'text/html' }),
              'text/plain': new Blob([values.title + '\n\n' + values.body], { type: 'text/plain' }),
            }),
          ]);
        } else await navigator.clipboard.writeText(values.body);
        toast(current.platform === 'wechat' ? '已复制，可粘贴到微信公众号编辑器' : '已复制正文');
        break;
      }
      case 'download': {
        const values = draftValues();
        download(new Blob([markdown(values)], { type: 'text/markdown' }), values.title.slice(0, 68) + '.md');
        break;
      }
      case 'prev-card':
      case 'next-card':
        cardIndex = (cardIndex + (action === 'next-card' ? 1 : -1) + current.cards.length) % current.cards.length;
        preview();
        break;
      case 'bundle': {
        button.disabled = true;
        try {
          const { title, body, cards, theme, signature } = draftValues();
          const images = cards.map((card, n) => {
            const canvas = renderCard(card, n, cards.length, theme, signature);
            return canvas.toDataURL('image/png').split(',')[1];
          });
          const zip = await request('bundle', { title, body, images });
          download(zip, (title.trim().slice(0, 68) || '知页') + '.zip');
        } finally {
          button.disabled = false;
        }
        break;
      }
      case 'png': {
        const canvas = $('#preview canvas');
        if (!canvas) throw Error('请先修改图卡内容');
        const filename = '知页-' + String(cardIndex + 1).padStart(2, '0') + '.png';
        canvas.toBlob((blob) => (blob ? download(blob, filename) : toast('导出失败，请重试')));
        break;
      }
    }
  }
  function reset() {
    current = null;
    dirty = false;
  }
  return {
    action,
    view,
    topicForm,
    compose,
    reset,
    dirty: () => dirty,
    canLeave: () => !dirty || confirm('修改尚未保存，确认离开？'),
  };
}
