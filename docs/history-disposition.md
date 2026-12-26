# 历史回归缺口逐项处置

本表取自 [历史回归清单](history-regressions.md) 的逐行记录，审计基线为 `0a9b3b63`，已剔除后来补齐的四项编辑器行为验证。共 109 条，其中间接 28 条、未确认 81 条。逐条对照了原提交差异、当前入口和相关删除或替代提交。以下是补验建议，未运行回归，不改变原清单的证据等级。

现行可直接补测 32 条，需按新入口或新规则改测 46 条。另有旧实现已删 17 条、撤销及对应原提交 6 条、仅文档或技能说明 8 条。后 31 条保留追溯关系，不能记作通过，也不能从分母中静默剔除。

优先级按影响建议。P1 共 18 条，优先查错稿、误写、误停进程、错误放行和主流程阻断。P2 共 57 条，重点查交互、异常恢复、构建和显示。P3 共 34 条，以历史追溯、文档拆分及旧规则迁移为主。

可用 `git show <短哈希>` 复查原改动，用 `git log --diff-filter=D -- <原路径>` 查删除记录。路径以仓库根目录为准，同一行省略的相邻文件名沿用前一个目录。审查报告指历史提交中的 `docs/2026-08-07-frontend-ux-audit.md`。

## 现行可测（32 条）

当前仍有相应的入口或判定条件，可按原问题补有针对性的行为验证。存在入口本身无法证明历史问题已修复。

| 原哈希 | 原证据 | 优先级 | 原提交标题 | 当前依据或替代记录 | 下一步 |
| --- | --- | --- | --- | --- | --- |
| b39a8d1a | 间接 | P1 | `fix(runtime): stop RSSHub with workbench (#151)` | `scripts/runtime/stop-workbench.sh` 的 stop_rsshub 及同目录 stop-workbench.ps1 | 在两端隔离环境启动模拟的工作台和 RSSHub，验证退出、无效 PID 与同端口无关进程保护 |
| d9d9ba2f | 间接 | P1 | `修复社交卡单页布局溢出 (#136)` | `server/features/social-cards/application/social-card-beautify.mjs` 负责布局与截图，`plugins/ai-visual-document-writer/adapter.mjs` 提供换页操作 | 固定单页长文和图片溢出样本，确认只修目标页、失败后不覆盖原交付 |
| 001ad50c | 间接 | P1 | `fix bugs which cant load material page` | `public/src/views/material-inbox.js` 为当前入口，原提交同时改了 `server/platform/core/instance-lock.mjs` 和模型预算，未给出唯一触发条件 | 分开重放空列表、接口失败和工作台重启，确认页面可恢复，不能把同提交预算测试算作页面通过 |
| 05f8bc22 | 未确认 | P1 | `fix(frontend): 审查收尾——KV 删除提示、skills 焦点恢复、iframe sandbox 收紧、表单校验` | `public/src/views/skills.js`、artifacts.js、batch-drawer.js 和 `public/index.html` 的交互及预览入口仍在 | 分别验证取消删除、焦点恢复、预览隔离与非法表单被拦截 |
| 924a0f3d | 间接 | P1 | `fix(frontend): 高危收尾与一致性修复——确认对话框补全、iframe 预览兜底、静默吞错与去重` | `public/src/core/stream-chat.js`、`public/src/core/ui.js` 与 `public/src/views/artifacts.js` 仍有请求和预览路径 | 检查取消操作无写入、预览失败可恢复、重复点击只提交一次 |
| a2c7ff4a | 间接 | P1 | `fix(frontend): 审查优先项修复——数据安全、请求/toast/轮询基础设施、样式系统与一致性收口` | `public/src/core/http.js` 的请求处理和 `public/src/views/editor.js` 的保存仍生效 | 模拟超时、重复轮询和离开未保存页面，检查错误提示且不丢稿 |
| 964e2b5b | 间接 | P1 | `fix(social-card): 图文生成按钮进度按候选追踪，不再跨候选串台` | `public/src/views/social-editor.js` 的 watchSocialBeautifyJob 和 watchSocialCopyJob 按候选维护任务 | 让两个候选先后启动并逆序完成，检查按钮、错误提示和预览内容各自独立 |
| b521138f | 间接 | P2 | `fix: 优化加入创作记录弹窗并调整侧栏导航顺序 (#232)` | `public/src/views/radar.js` 的 data-curated-event 与 batch-drawer.js 的导入回执 | 从事件卡打开弹窗，核对目标记录、取消、重复点击和侧栏顺序 |
| 9204cf5a | 间接 | P2 | `fix(dsh): resolve visual paradigm import (#175)` | `agent-integrations/dsh-workbench/build.mjs` 将范式模块改写为同目录导入，`agent-integrations/dsh-workbench/shared/social-card-design-scheme.mjs` 已使用该路径 | 在临时打包目录独立导入设计模块，对照范式 ID 列表，移去相邻文件应失败 |
| 1af443b8 | 间接 | P2 | `fix: improve collector diagnostics and theme contrast` | `plugins/paper-radar/adapter.mjs` 的非成功响应处理、`public/styles/office-workspaces.css` | 模拟含换行的超长错误和空响应，检查诊断裁剪与深浅主题可读性 |
| c54274b3 | 间接 | P2 | `fix: resolve test failures from new collectors` | `plugins/tech-twitter/adapter.mjs` 和 `test/collector-contracts.test.mjs` 的采集器契约 | 回放缺少 ID 和含扩展字段的条目，核对标准化输出及来源登记 |
| 42896b76 | 未确认 | P2 | `fix: refresh collection source type filter` | `public/src/views/subscriptions.js` 的 renderSourceTypeFilter 会恢复当前类型或回退 all | 刷新后保留仍存在的选项，删除最后一个同类来源后应回到全部 |
| b311f8aa | 间接 | P2 | `fix desktop navigation and drawer scrolling` | `public/styles/chrome.css`、`public/styles/office-desktop.css` 和 `public/src/views/batch-drawer.js` | 用短屏和长列表检查抽屉可滚到底、导航可达且关闭后焦点恢复 |
| f0a63924 | 间接 | P2 | `fix cover unstable generate issue` | `server/features/articles/application/ai-visual-cover-generator.mjs` 与 `skills/article-cover-ai-visual-generator/references/cover-layout-guide.md` | 固定超长标题和非对称布局，检查文字盒是否越界、遮挡及生成失败后的重试 |
| 6446e02d | 未确认 | P2 | `fix ci failure` | `public/styles/editor-themes.css` 含 .preflight-issue-list，`scripts/build/build-styles.mjs` 将其编入 editor.css | 临时重建并检查校验问题列表、标记和展开状态样式 |
| 7af6d218 | 未确认 | P2 | `fix: make run trace waterfall resizable` | `public/src/views/logs.js` 的 run-trace-resizer 与 `public/styles/topics-accessibility.css` 的 .run-trace-waterfall-list | 拖动概览分隔条，检查瀑布列表填满可用高度、滚动条不被截断 |
| f9ebe05e | 未确认 | P2 | `fix: 修复热点总览与内容反哺布局样式` | `public/styles/production.css` 的 .event-hotlist-summary，`public/styles/editor-themes.css` 的 .feedback-adjustment-change | 展开热点和反哺变更，检查窄屏断行、操作区和滚动范围 |
| bf42a3e5 | 未确认 | P2 | `fix: restore run trace overview resizing` | `public/src/views/logs.js` 写入 --run-trace-overview-height 并保存高度，`public/styles/topics-accessibility.css` 消费变量 | 改变高度后重开弹窗，检查持久化、上下限与缩小视口 |
| 517d8b1a | 未确认 | P2 | `fix: keep run trace styles covered after build` | `scripts/build/build-styles.mjs` 从 `public/styles/topics-accessibility.css` 生成 topics.css | 在临时副本重建，核对概览、分段选择器和瀑布图规则都进入产物 |
| 4a1df2bd | 未确认 | P2 | `fix: follow live run trace log tail` | `public/src/views/logs.js` 的 shouldFollowScrollEnd 与 refreshOpenRunTrace 分别处理内容区和瀑布区 | 注入新增日志，测试底部跟随、手动上滚和两个区域的独立位置 |
| dfd13e64 | 间接 | P2 | `fix: realtime refresh for run trace logs` | `public/src/views/logs.js` 的 refreshOpenRunTrace、详情选择恢复和定时刷新 | 模拟多次增量、切换任务和关窗，检查旧请求不覆盖新状态且停止轮询 |
| 9a5f72aa | 未确认 | P2 | `fix: expand visual planning budgets and model labels` | `server/features/articles/application/article-illustration.mjs` 设规划上限，image-workflow.mjs 发送配图规划请求 | 记录不同模型上限下的请求预算与标签，分别覆盖普通文章和早报 |
| 1b2b8773 | 间接 | P2 | `refactor: split frontend styles and fix route loading` | `public/src/main.js` 的 loadViewStyles、navigationSequence 与异步模块加载 | 故意打乱两个路由样式返回次序并制造加载失败，核对当前页与提示 |
| 9b6c2778 | 未确认 | P2 | `修复 CI 样式构建缺失规则` | `public/styles/topics-accessibility.css` 的 .wechat-weekly-report 与 `public/styles/social-card.css` | 临时构建后检查周报横向滚动与图文规则，避免只核一个分片 |
| 2783b6df | 未确认 | P2 | `修复CI问题` | `skills/mermaid-render/scripts/render-mermaid.mjs` 选择浏览器执行文件 | 提供显式路径、缓存浏览器和缺失浏览器三种本地环境，检查选择顺序与诊断 |
| 151e09a8 | 间接 | P2 | `fix: track article feature modules` | `server/features/articles/application/article-pipeline.mjs` 及同目录模块已随仓库登记 | 从干净归档解析文章模块依赖，验证忽略规则不会遗漏新文件 |
| 55bea730 | 间接 | P2 | `fix(public): 修复主脚本引入版本号问题` | `public/index.html` 按版本加载 /src/main.js，`public/src/main.js` 还为动态模块附加版本 | 冷启动后切换到带查询参数的模块，检查实际请求 URL、缓存更新和加载错误 |
| 9cc46edf | 未确认 | P2 | `fix(preview): 恢复「生成文章封面图」按钮启用门控` | `public/src/views/preview.js` 的 goto-cover 门控和 `public/src/views/cover.js` 的候选选择 | 以无终稿、单终稿和多个候选切换，检查按钮启用状态及传递的候选 |
| c60c27f0 | 未确认 | P2 | `fix(frontend): 中严重度高性价比项与低严重度实质 bug 修复` | `public/src/core/ui.js`、`public/src/views/atlas.js` 与 `public/src/views/batch-drawer.js` 仍在，原提交跨多个页面 | 按差异拆分输入框、切页和抽屉问题，各自模拟缺值、关闭与重新打开 |
| f5b56547 | 未确认 | P2 | `fix(cover): 封面页取元素补 # 前缀（$ 是 querySelector，不是 getElementById）` | `public/src/views/cover.js` 仍通过 #cover-candidate 与 #generate-cover 绑定操作 | 真实挂载封面页后切换候选并点击生成，确认无空元素错误且只触发一次 |
| 2aecc7cc | 未确认 | P2 | `fix: 补全 preview.js 渲染函数` | `public/src/main.js` 将 preview 映射到 `public/src/views/preview.js`，仍有 loadProductionPreview | 从深链接进入空稿、成稿和素材不完整三种预览，检查渲染和刷新 |
| 73bbccec | 未确认 | P2 | `fix: 健康条变量名重复声明` | `public/src/views/subscriptions.js` 仍创建 counts 和 health-dots，现改为模块加载 | 冷启页面、来回切换并重复刷新，检查无重复声明异常或重复节点 |

## 按新入口或规则改测（46 条）

原入口、数据形态或规则已变。先采用表中现行行为建立断言，如需证明历史版本的表现，再单独对照原版本。

| 原哈希 | 原证据 | 优先级 | 原提交标题 | 当前依据或替代记录 | 下一步 |
| --- | --- | --- | --- | --- | --- |
| 2cd752ed | 间接 | P1 | `fix: 放宽 AI 视觉页数容差` | `server/features/social-cards/application/social-card-ai-visual-agent.mjs` 指定 pageCountTolerance 为 0，social-card-beautify.mjs 校验页数 | 以当前严格页数检查少一页、多一页和正好匹配，历史放宽值不能作为通过条件 |
| d1acbf00 | 间接 | P1 | `fix: recover missing review gate result` | `server/features/articles/application/article-pipeline.mjs` 改由 decision.article_review_gate 获取审稿结论 | 模拟没有工具结果、只有正文和有效工具回执，确保缺结论不会被当作通过 |
| 89ff512e | 间接 | P1 | `fix: 修复自主写作工具调用链路并接通对话 thinking 流` | `server/platform/http/routes/candidate-routes.mjs` 的 independent-writing 入口以及 article-routes.mjs 的 runWithThinkingSink | 模拟允许与拒绝工具调用、思考片段和中断，校验思考内容不进入正文且不串会话 |
| d5b7a9ac | 间接 | P1 | `fix(pipeline): 文档 title 字段统一以正文 H1 为准` | `server/features/articles/application/article-pipeline.mjs` 的草稿、终稿及重写保存点调用 saveDocument | 在临时库分别生成、重写含不同 H1 的草稿与终稿，比较文件、记录标题及选题归属 |
| d64cbba3 | 未确认 | P1 | `fix(cover): 封面标题取正文 H1 而非文档 title 字段` | `server/features/articles/application/cover-image-generator.mjs` 读取 finalDoc.title，提取 H1 已移到 article-pipeline.mjs | 让旧标题与 H1 不同，实测新保存后封面输入并单列未重存的旧记录差异 |
| e1556297 | 未确认 | P1 | `fix: 归档模式隐藏采集/打标研判/执行日志区` | `4306dbbc` 移除 `public/app-models-logs.js`，现有 `public/src/views/batch-drawer.js` 按 archive 或 archived 控制分区 | 分别打开归档抽屉和记录工作区，检查采集、打标动作和日志可见性，不能修改已归档项 |
| 195ff25c | 未确认 | P1 | `fix: 订阅表单 reset 增加 null 检查` | `public/src/views/subscriptions.js` 在提交时保存 event.currentTarget 后再异步请求并 form.reset，旧包已由 `4306dbbc` 删除 | 延迟提交响应，事件派发结束后检查原表单可重置且失败时不清空 |
| 70c686be | 未确认 | P1 | `fix: 产物柜点击仍走 /api/artifacts/` | 旧包由 `4306dbbc` 删除，`public/src/views/artifacts.js` 仍以预览和 content 两条 URL 打开产物 | 点击对应文件，核对请求中的产物 ID、原文件下载和无效编号错误 |
| ddc428d7 | 未确认 | P1 | `feat: 人工补热点功能 + 修复预存测试` | `server/platform/core/store.mjs` 仍有 addManualHotspot，`server/platform/http/routes/candidate-routes.mjs` 在自主写作中调用 | 从当前入口提交空标题、有效链接和多素材，核对入库批次及是否进入研判，旧手工按钮另验 |
| 748e3772 | 未确认 | P1 | `fix: app-models-logs.js 放首屏（openNewBatch/createBatch 所在模块）` | `4306dbbc` 删除 `public/app-models-logs.js`，`public/src/main.js` 直接导入 bindBatchDrawer | 首屏立即打开创建入口，核对 createBreakingBatch 与 createCuratedBatch 分支只提交一次 |
| 577e409d | 未确认 | P1 | `fix: app-overview.js 放首屏避免 openNewBatch 未定义` | `4306dbbc` 结束旧脚本加载方式，`public/src/views/batch-drawer.js` 现绑定创建表单 | 不先访问其他页面就新建记录，检查按钮可用、表单校验和创建结果 |
| a598bbb3 | 间接 | P2 | `fix: reduce repetitive source attribution in articles` | `68bdcc41` 删除旧 deep-dive 技能，`skills/article-reviewer/SKILL.md` 与 `skills/wechat-mp-topic-to-article/SKILL.md` 仍在 | 给同一来源多段事实，人工标注应保留和应省略的重复归因，比较生成与审稿结果 |
| dfc03974 | 未确认 | P2 | `fix: complete research relation styles` | `b1a7a73a` 移除 `public/styles.css`，.atlas-insight-panel 仍在 `public/styles/production.css` | 检查 common.css 包和关系面板实排，已停用的标签页另查历史页 |
| 6ab06f5f | 未确认 | P2 | `fix: 素材编辑框样式写入分片源，重建 styles.css bundle` | `public/styles/editor-themes.css` 的 .material-dialog-body 现编入 editor.css，旧总包由 `b1a7a73a` 删除 | 窄屏打开长素材，确认编辑区滚动且保存和取消可见 |
| bc9ee7e9 | 间接 | P2 | `修复默认字号设置` | `skills/social-card-ai-visual-generator/references/layout-guide.md` 要求字号区间及层级，最小字号仅为下限 | 按参考范围检查真实输出的字号层级和可读性，不恢复单一固定字号 |
| 5885671d | 未确认 | P2 | `fix: sync generated styles bundle` | `b1a7a73a` 删除 `public/styles.css`，`scripts/build/build-styles.mjs` 现生成六个分片 | 隔离重建并逐文件比较 `public/assets/styles` 下的版本与内容 |
| fcf180b0 | 间接 | P2 | `fix(social-card): 压缩内容计划上下文` | `277fe824` 迁出 lib，`2c494c04` 精简旧管线，现有 `server/features/social-cards/application/social-card-content-planner.mjs` 的 buildSocialCardContentPlannerPrompt | 先确认现行调用方，固定大量事实与少数目标页，断言无关资料不进入上下文并记录大小 |
| 1b505f19 | 间接 | P2 | `refactor(social-card): 按阶段编排布局修复流程` | `2c494c04` 移除旧流程大段代码，现有 `server/features/social-cards/application/social-card-beautify.mjs` 与 `server/features/social-cards/rendering/social-card-plan-baseline.mjs` | 按现有布局审计、修页和再次验收顺序记录调用，不能用旧快照证明编排 |
| 160f55e2 | 未确认 | P2 | `fix(repo-discovery): 查询组严格按内容支柱分配，去掉硬编码 AI 方向倾向 (#37)` | `277fe824` 迁出 lib，现为 `server/features/collection/llm/repo-discovery.mjs` 的 planRepoDiscoveryQueries | 用两个非技术内容支柱和空技术词表，检查查询分配、缓存与默认偏向 |
| 9b8375af | 未确认 | P2 | `fix(social-card): 修复封面标题 AI 断行未生效并补充诊断` | `2c494c04` 清理旧管线，`server/features/social-cards/rendering/storyboard-page-renderer.mjs` 仍用 normalizeCoverTitleLines | 传入正确拆行、丢字和多字结果，核对标题原文与回退，旧 AI 调用另追溯 |
| 6190ac41 | 未确认 | P2 | `fix: models.js 填充 model-provider 下拉框 + 修正 testModel ID` | `f7901878` 删除 `public/src/views/models.js`，现行供应商与模型配置在 `public/src/views/system.js` | 打开配置页增删供应商，确认测试操作使用所选连接和模型，不查旧 DOM ID |
| 73976ebf | 间接 | P2 | `fix: providerOptions 移到 app-core.js 避免未定义` | `public/src/core/ui.js` 导出 providerOptions，旧全局变量由 `4306dbbc` 收敛为模块导入 | 冷启动后直接进入依赖选择器的页面，检查首次渲染没有未定义引用 |
| 0733f529 | 间接 | P2 | `fix: 日历周数改用 ISO 8601 计算` | 旧周号 UI 代码随 `4306dbbc` 删除，`public/src/views/calendar.js` 现显示月历，`test/history-workbench.test.mjs` 只测服务端周筛选 | 跨年比对月历分组与周查询结果，旧周标签算法仅在旧包复验 |
| 098720a4 | 未确认 | P2 | `fix: 固定50个竖椭圆，按比例精确采样` | `525a1d02` 改为 `public/src/views/subscriptions.js` 对每种状态取 `Math.min(count, 50)` | 按每组上限测三种状态混合和暂停来源，勿将全局固定 50 作为当前标准 |
| 412335b9 | 未确认 | P2 | `fix: 统一按比例采样（最多50个竖椭圆）` | `525a1d02` 引入按状态独立计数，`test/history-workbench.test.mjs` 已检查现行限量 | 补 49、50、51 与高度倾斜的分布，旧按总量比例抽样只在旧版验证 |
| 46f4b8b5 | 未确认 | P2 | `fix: health-dots 跨列显示（grid-column:1/-1）` | `public/index.html` 将 subscription-health 放在汇总容器外，`public/styles/production.css` 另设 .source-health-dots | 检查窄屏与宽屏实际占宽和换行，不要求旧 grid-column 在新容器中生效 |
| 17385923 | 未确认 | P2 | `feat: 订阅源台账健康状态条（ESM 版，DOM API 避免引号问题）` | `public/src/views/subscriptions.js` 统一渲染状态集合，`public/index.html` 提供独立 subscription-health | 将来源状态改为失效、暂停、恢复，比较汇总、点阵及列表色条一致性 |
| e30952ff | 未确认 | P2 | `fix: init 后立即根据当前视图设置 batch-switcher 显隐` | `public/src/main.js` 初始路由交给 go，`public/styles/office-desktop.css` 默认隐藏旧选择器 | 以不同深链接冷启动，记录首帧和路由完成后的实际控件可见性 |
| f98aae85 | 未确认 | P2 | `fix: batch-switcher 默认 CSS 隐藏避免刷新时闪现` | 提交题名说切换器，实际只改 `public/app-models-logs.js` 归档分区查询，旧文件由 `4306dbbc` 删除，现为 `public/src/views/batch-drawer.js` | 按真实差异复验归档分区，首帧闪烁另列 `e30952ff`，不能按标题认领 |
| 8ba5ef31 | 未确认 | P2 | `fix: 恢复 batch-switcher 显隐控制（之前被误删）` | `public/src/main.js` 的 go 会清除旧 visible 类，`public/src/views/record-shell.js` 维护当前记录 | 跨创作中心、日历和记录详情切换，验证选择入口和当前记录不残留 |
| 496322e5 | 未确认 | P2 | `fix: batch-switcher 切换高亮对应批次行` | `public/styles/production.css` 仍有 .ledger-row.active-batch，但当前选中项由 `public/src/views/record-shell.js` 维护 | 检查切换后实际活动项、内容与可访问状态一致，旧规则存在不能证明高亮生效 |
| 7a1558ef | 未确认 | P2 | `fix: 回退视图委托旧 go() 处理导航和数据加载` | `4306dbbc` 删除双轨入口，`public/src/main.js` 当前设置 window.go 为模块路由本身 | 实测旧链接归一化、导航与加载顺序，不要求回调旧全局函数 |
| ab136d33 | 未确认 | P2 | `fix: 旧系统回退视图先加载按需模块` | `4306dbbc` 结束旧系统回退，`public/src/main.js` 按 viewModules 动态导入 | 直接打开延迟模块并切页，检查依赖先加载且迟到模块不抢回视图 |
| cfb5340f | 未确认 | P2 | `fix: preview 事件处理增加函数存在检查 + window 暴露` | `public/src/views/preview.js` 直接绑定控件，`public/src/main.js` 调用模块默认入口 | 反复进出预览后点击刷新或封面，检查无未定义函数且请求只发一次 |
| 33b3f8fc | 未确认 | P2 | `fix: models.js DOM ID 错误 + preview 切回 ESM 测试` | `f7901878` 移除 models.js，`public/src/main.js` 将 models 转 logs，preview 仍独立加载 | 分别验证旧模型地址跳转和预览地址直接打开，模型配置另到系统页 |
| 0467053c | 未确认 | P2 | `fix: preview/models 暂用旧系统（ESM 数据加载异常）` | `4306dbbc` 结束双轨，`f7901878` 删除旧模型页，`public/src/main.js` 保留兼容路由 | 模拟首轮数据加载失败后重进页面，检查预览和日志恢复 |
| f187efa6 | 未确认 | P2 | `fix: go() ESM 失败时回退到旧系统函数` | `public/src/main.js` 对动态导入失败发出错误提示，旧调用链随 `4306dbbc` 删除 | 阻断一次模块加载，验证提示可见、恢复后能重新导航，勿要求旧函数接管 |
| cbde1760 | 未确认 | P2 | `fix: dashboard/batches 回退到旧系统全局函数` | `public/src/main.js` 将 dashboard 与 batches 分配给各自视图模块，`4306dbbc` 删除旧系统入口 | 分别冷启动两个页面并核对记录数据，切换时验证状态刷新 |
| e79efded | 未确认 | P2 | `fix: state 改为 var 确保 window.state 可用` | `4306dbbc` 后 `public/src/core/state.js` 使用 export const state，不再依赖全局 var | 跨模块修改当前记录并刷新，核对读取同一份状态 |
| b6e4442b | 未确认 | P2 | `fix: ESM state 指向全局 window.state` | `4306dbbc` 删除旧 window.state 桥接，`public/src/core/state.js` 统一创建状态对象 | 确认不同视图导入同一对象并防止导航复位，旧全局仅历史验证 |
| dd2c2440 | 未确认 | P2 | `fix: ensureModule 支持依赖链加载` | `4306dbbc` 删除含 ensureModule 的 `public/app.min.js`，`public/src/main.js` 改为原生动态导入 | 冷开多依赖视图并模拟一个依赖失败，验证错误可见和重试恢复 |
| 7f308518 | 未确认 | P2 | `refactor: 事件绑定使用懒解析包装器避免模块未定义` | 原 lazyFn 包装随 `4306dbbc` 移除，`public/src/main.js` 加载模块后调用默认入口 | 模拟慢加载并快速点击，核对不会调用未定义函数或重复绑定 |
| b5d302f1 | 未确认 | P2 | `fix: 修复 app-bind.js 模板字面量 \n 被写成换行符导致语法错误改为 document.getElementById 避免 $ 引用问题` | `4306dbbc` 删除 `public/app-bind.js`，`public/src/views/editor.js` 现按换行与 lastTitleValue 更新 H1 | 标题联动时分别输入单行、多行和含引号的文章，确认正文换行和原有段落不被覆盖 |
| ec5b03a3 | 间接 | P3 | `fix test failure` | 该提交只改 `test/custom-writing-p2.test.mjs` 旧导航断言，`public/src/main.js` 把 topics 归一到 overview | 按现行导航核对选题和编辑入口排序，勿恢复旧标签 |
| 721b0c1b | 未确认 | P3 | `fix: clarify tour and add real interface gallery` | `dabe7894` 将站点改为四章教程并移除旧 ui-dashboard.png，现入口 `site/index.html` | 检查现行四章导航、截图与资源路径，旧图库交互仅能在原版本复验 |
| c465af1f | 未确认 | P3 | `fix: batch-switcher 显示时用 display:block 覆盖 CSS defaul` | 旧显示策略被 `public/styles/office-desktop.css` 的 #batch-switcher 隐藏规则和现行记录栏替代 | 核对当前记录栏有可用切换入口，不强制旧选择器 display 为 block |

## 旧实现已删（17 条）

原始功能或生成文件已经删除，无法在当前入口原样验收。旧版本复现和现有同类风险应分别记录。

| 原哈希 | 原证据 | 优先级 | 原提交标题 | 当前依据或替代记录 | 下一步 |
| --- | --- | --- | --- | --- | --- |
| 170e5947 | 未确认 | P3 | `fix: load shared theme picker styles on refresh` | `c5c5c6d5` 删除 `public/styles/theme-picker.css` 和 `public/src/core/theme-catalog.js` | 旧选择器只能在删除前验证，现行页面改查视觉方案控件刷新时的样式 |
| a85c3a66 | 未确认 | P3 | `主题创建相关bug修复` | `c5c5c6d5` 同时删除 `public/src/views/theme-manager.js` 与 `public/src/core/theme-catalog.js` | 旧主题创建需回历史版本复验，当前单列视觉方案的创建和保存 |
| d0763d56 | 未确认 | P3 | `feat(theme): AI 生成封面主题（target 参数化 cover）+ 封面生成器修复` | `c5c5c6d5` 删除固定主题管理器，`server/features/articles/application/cover-image-generator.mjs` 现改用 generateCoverDesignScheme | 原主题候选流程需回历史版本，当前另测封面设计结果能否进入渲染 |
| edb53b19 | 未确认 | P3 | `fix(themes): 全量图文主题对比度修复——加深浅强调色、眉题改 muted、brutalist 眉题恢复可见` | `c5c5c6d5` 删除 `themes/social` 下固定主题和 `test/social-theme-json.test.mjs` | 历史配色矩阵只可在旧版运行，新生成页需另采文字与背景对比样本 |
| 364bfdb6 | 未确认 | P3 | `fix(themes): brutalist 眉题由 1:1 不可见改为正文色，新增全量主题对比度审计脚本` | `c5c5c6d5` 删除 `themes/social/brutalist.json` 及 `scripts/quality/audit-theme-contrast.mjs` | 回旧版确认眉题实际前景与背景，现行页面另测低对比文字 |
| 8957a43e | 未确认 | P3 | `fix(themes): 修复代码块黑字黑底对比度，crimson 列表改白字红底` | `c5c5c6d5` 删除 `themes/social/crimson.json` 和旧图文主题编译器 | 旧配方无法原样重跑，按现行代码块与列表生成结果重建可读性样例 |
| a740b49c | 未确认 | P3 | `fix(themes): grid 纹理不再把 .page 背景冲成透明` | `c5c5c6d5` 删除 `server/shared/themes/social-theme-compiler.mjs` 和 `test/theme-skeleton-contrast.test.mjs` | 原 grid 配方在旧版本复验，当前另测透明或有纹理的页面截图 |
| 09a76c76 | 未确认 | P3 | `fix(themes): 表面配方的页面底色统一消费 page token` | `c5c5c6d5` 移除图文固定配方的编译器和预置主题 | 旧 page 颜色令牌无法原样验证，改在当前生成 HTML 读取实际页面背景 |
| ddf8730c | 未确认 | P3 | `fix(themes): 图文编辑器隐藏无实际作用的 background 字段` | `c5c5c6d5` 删除 `public/src/views/theme-manager.js` 及 `test/theme-specimen.test.mjs` | 仅可回旧界面确认无效字段隐藏，现行编辑器另列可用字段 |
| 47bc1bd3 | 未确认 | P3 | `fix(themes): 图文主题编辑器区分外围背景与图文页背景` | `c5c5c6d5` 删除 `public/src/views/theme-manager.js` 和主题样张测试 | 旧外围与内页背景字段只在旧版验证，现行按最终导出的背景验收 |
| 43b65c51 | 未确认 | P3 | `fix(themes): 强调色块封面标题的对比度门禁给出提示并随配方联动文字颜色` | `c5c5c6d5` 删除 `server/platform/application/themes/theme-publish-gate.mjs` 及旧主题管理器 | 旧发布门禁不再按原路径触发，现行另测生成页标题和强调色对比 |
| 3de26391 | 未确认 | P3 | `fix(themes): editorial-split 骨架服从管线单列决策` | `c5c5c6d5` 删除 `server/shared/themes/social-theme-compiler.mjs` 及旧骨架测试 | 旧 editorial-split 规则只能历史复跑，现行按单列输入查实际布局 |
| 3e8f5908 | 未确认 | P3 | `feat(themes): 主题视觉增强与审查修复——组件级可配置、封面标题/骨架/节奏/封面承载配方、骨架全页型、文章代码对比度与封面承载加固` | `c5c5c6d5` 删除固定主题管理器、图文主题编译器与 `test/theme-component-details.test.mjs` | 拆分保留下来的标题、代码对比度和分页需求，按现行渲染结果另测 |
| 1a18e805 | 未确认 | P3 | `fix: 移除健康条代码（多次重建文件后引号问题无法修复）` | `4306dbbc` 删除 `public/app.min.js`，`525a1d02` 引入现行分类点阵 | 原健康条删除动作无法在当前包运行，另测现行订阅页启动和点阵唯一性 |
| e8741dbd | 未确认 | P3 | `fix: 从 app.js 重建 app-models-logs.js` | `4306dbbc` 删除 `public/app.js`、`public/app.min.js` 与 `public/app-models-logs.js` | 旧脚本重建需回删除前版本，现行另测模块图与首屏按钮 |
| 5cb62839 | 未确认 | P3 | `fix: 从 committed app.min.js 重建 app-models-logs.js` | `4306dbbc` 同时删除旧输入 `public/app.min.js` 和输出 `public/app-models-logs.js` | 旧产物重建只在旧版复核，当前改查独立模块可导入 |
| 16e6ae99 | 未确认 | P3 | `fix: 移除多余 } 导致语法错误` | 原修正仅删除 `public/app.min.js` 冗余括号，该文件由 `4306dbbc` 删除 | 旧语法只能检查历史文件，现行对模块做解析和启动冒烟 |

## 撤销及对应原提交（6 条）

这里按提交数列出三组撤销关系。不再恢复已撤销的要求，仍需确认现行行为是否符合现在的业务规则。

| 原哈希 | 原证据 | 优先级 | 原提交标题 | 当前依据或替代记录 | 下一步 |
| --- | --- | --- | --- | --- | --- |
| 75155fbc | 未确认 | P3 | `Revert "fix: include writer sub-skill in review stage prompt"` | 该提交明确撤销 `3bf5a527` 对 `lib/llm/article-pipeline.mjs` 的写作子技能注入 | 成对归档，现行审稿技能选择另验，不能把旧注入条件重新设成门禁 |
| 84c4f919 | 未确认 | P3 | `Revert "fix: stop stage models from requesting skill documents"` | 该提交明确撤销 `b9718185` 的技能文档请求限制 | 成对归档，按当前阶段工具权限验证允许和拒绝清单 |
| b9718185 | 未确认 | P3 | `fix: stop stage models from requesting skill documents` | `84c4f919` 撤回本次对阶段模型读取技能文档的限制 | 查撤销后的权限契约，不以撤回前提示为预期 |
| 3bf5a527 | 未确认 | P3 | `fix: include writer sub-skill in review stage prompt` | `75155fbc` 撤回本次对审稿阶段的写作子技能注入 | 按当前审稿任务验证必要上下文，历史要求仅供追溯 |
| 59699108 | 未确认 | P3 | `revert: 移除选题池预选未入池提示（死代码）` | 该提交删除 `046390de` 改过的旧预选未入池提示，`4306dbbc` 后旧包也已删除 | 不恢复旧提示，按当前选题池空态另核下一步入口 |
| 046390de | 未确认 | P3 | `fix: 淘汰理由措辞改为预选未入池` | `59699108` 删除对应旧提示代码，现行 `public/src/views/topics.js` 另有空池引导 | 核对当前引导是否可操作，旧措辞不作为通过条件 |

## 仅文档或技能说明（8 条）

文档记录不能直接执行。技能说明可以单独核对文本契约，模型实际输出和页面动作仍需独立验收。

| 原哈希 | 原证据 | 优先级 | 原提交标题 | 当前依据或替代记录 | 下一步 |
| --- | --- | --- | --- | --- | --- |
| a81daf97 | 未确认 | P3 | `docs: 审查报告 73 项全部处理完毕，补第九轮修复记录` | 该提交仅更新前端审查报告第九轮，`08c276da` 删除原报告 | 从提交树提取第九轮新增条目，去重后逐项关联功能回归 |
| e65ccaf1 | 未确认 | P3 | `docs: 审查报告状态总览更新（已修 62 项）与第八轮修复记录` | 第八轮进度只写入审查报告，`08c276da` 删除原件 | 提取该轮新增修复对应页面，不叠加累计数量 |
| ea29f590 | 未确认 | P3 | `docs: 审查报告状态总览更新（已修 58 项）与第七轮修复记录` | 第七轮进度只更新报告，`08c276da` 删除原件 | 对照上轮新增条目定位功能提交和现行测试 |
| 3630df12 | 未确认 | P3 | `docs: 审查报告状态总览更新（已修 50 项）与第五轮修复记录` | 第五轮进度只更新报告，`08c276da` 删除原件 | 提取新增交互检查点，逐个分配现行页面 |
| 9664fe73 | 未确认 | P3 | `docs: 审查报告状态总览更新（已修 46 项）与第四轮修复记录` | 第四轮进度只更新报告，`08c276da` 删除原件 | 查该轮变更内容后关联对应功能，不能将报告数字算作通过数 |
| 5106186f | 未确认 | P3 | `docs: 审查报告更新事项状态总览与三轮修复记录` | 第三轮进度只更新报告，`08c276da` 删除原件 | 还原报告前三轮问题清单，合并重复描述后分配回归 |
| 71e1815b | 未确认 | P3 | `docs(changelog): 补录图文生成按钮修复条目` | 仅补 CHANGELOG.md，功能修改对应 `964e2b5b` | 并入该功能的进度隔离核验，变更日志不另计行为证据 |
| c48f279c | 间接 | P3 | `docs(xiaohongshu-skill): 配套文案规则明确纯文本输出；修正公众号话题标签口径` | 原提交仅改技能说明与参考文案，现有 `skills/xiaohongshu-article-generator/COPY_GUIDE.md` | 按现行渠道分别核对纯文本与标签规则，实际生成结果另做行为评测 |
