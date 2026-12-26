# 历史回归清单

> 类别为回归审计。状态为已核对本次基线，证据缺口持续补充。

基线固定在 `0a9b3b63c39e8fd890db0372f5133411e254b5a5`。581 条非合并提交中列入 262 条候选。按提交计，154 条有直接行为用例，24 条仅核对静态契约，25 条只有间接线索，59 条未确认现行用例。共关联 334 个不同的测试名。知页的 13 条专题提交包含在总数内，均有行为用例，涉及 73 个不同测试。

详见[未覆盖场景与逐项处置](history-disposition.md)。

## 如何核对

在含该基线完整历史的仓库根目录使用 Node.js 24。默认模式核对清单、测试声明和文章模块的 Git 跟踪状态。执行模式需要已安装对应测试的依赖，部分用例还需要浏览器。脚本不修改清单。回读日志时，原运行命令需输出 TAP，例如用 `node --test --test-reporter=tap` 指定相同的测试文件。

```sh
node scripts/quality/history-regressions.mjs
node scripts/quality/history-regressions.mjs --run --zhiye
node scripts/quality/history-regressions.mjs --run
node scripts/quality/history-regressions.mjs --tap unit.log --tap e2e.log --tap creator.log --tap extensions.log --json
```

- 脚本从基线重读非合并提交。在标题中查找独立英文单词 `fix`、`fixes`、`fixing`、`hotfix` 或包含 `bug`、`revert`、`regress`、`workaround`、修复、修正、避免、回归、纠正、防止、修补、补救、修好等字样的提交。再并入基线中触及 `creator/` 或 `extensions/` 的全部非合并提交。英文不区分大小写。
- 这是候选筛查，可能纳入文档、已撤销修复和功能性调整，也会遗漏只在正文、合并提交或对话里说明的问题。清单按原提交归类，不能据此计算全部缺陷的修复率。多问题提交只对点名断言负责。
- **行为**表示调用实际函数、路由、构建程序或页面逻辑检查结果，允许临时数据库、模拟服务及 DOM。**静态**检查源码、配置、文案或快照。**间接**只覆盖邻近路径或变更后的规则。**未确认**表示尚未找到可信的当前断言，包括已撤销和旧架构条目。后两类都保留验收缺口。
- **运行结果**与关联程度分开计算。同名测试跨提交只计一次。`--run` 按文件和完整标题运行选中的测试。`--tap` 可重复传入同一轮 Node.js TAP 日志，只读顶层测试，按完整标题匹配，不能从 TAP 反推工作区版本或文件路径。不混用修复前后的日志。缺失、重复、失败、跳过和 TODO 均不计通过，并返回非零状态。只核对表内项目，其他用例仍以各套件报告为准。
- `--zhiye` 只汇总知页专题。`--json` 输出各提交、测试、状态和缺口。静态清单校验通过只说明跟踪状态、候选、文件和测试声明相符。表中没有为尚未运行的测试预填通过状态。
- 在更新基线、规则或测试时，同步核对下表。每行保留提交短哈希、原题、层次、完整测试路径和名称、未覆盖范围这五列。多个测试用 `<br>` 分隔。脚本会拒绝漏项、重复提交、标题漂移和找不到的测试声明。

## 知页工作台与 X 笔记

重点核对关页后异步写稿、重试和取消、跨帖隔离、飞书写入期间禁开、中断后查看、残稿保护、图片和视频失败回退、旧稿补原文引用。另补一条跨第 50 块的混排回归，在内存模拟飞书编辑，保留两段视频编号、图片链接、原帖引用和尾文。相同用例载入 `89e4d27e` 的扩展代码时缺少第二段视频读取，当前实现通过。该项只验证本地请求与文档块结果，未使用真实账号或执行云端删除。

| 提交 | 原提交标题 | 证据层次 | 测试文件与完整用例名 | 范围或待验事项 |
| --- | --- | --- | --- | --- |
| 1bf17de9 | 让 X 主帖的视频原样转存飞书 | 行为 | `test/history-feishu-media.test.mjs` · 飞书混排长帖逐项回退，跨批次保留原帖引用、视频序号、原图和尾文<br>`extensions/tests/feishu-save.test.mjs` · 视频原字节上传到飞书文件块并按原位置绑定，保留文件名和视频顺序<br>`extensions/tests/feishu-save.test.mjs` · 视频获取或上传失败时原位回退原帖链接并移除空文件块，后文保持不变<br>`extensions/tests/feishu-save.test.mjs` · 视频没有可用 MP4 时明确报告未转存，保留原帖链接而不是误报完整<br>`extensions/tests/feishu-duplicates.test.mjs` · 视频只有回退链接时原位恢复文件块、上传一次并删除链接<br>`extensions/tests/feishu-duplicates.test.mjs` · 两份视频文件标识不同时下载比对字节，一致才清理残本<br>`extensions/tests/feishu-duplicates.test.mjs` · 完整视频稿升级后，只清理视频字节一致的截断残稿<br>`extensions/tests/feishu-extension.test.mjs` · 超过 20 MB 的 X 视频不会进入本机传输并原位回退原帖<br>`extensions/tests/feishu-extension.test.mjs` · X 公开嵌入接口拒绝时改用 FixTweet 的公开视频地址，仍核对原帖编号<br>`extensions/tests/feishu-extension.test.mjs` · FixTweet 返回其他帖子或没有可用视频时不补入当前帖子<br>`extensions/tests/feishu-extension.test.mjs` · 阅读页在视频公开补查完成前不会抢先保存回退链接 | 仍待真机多视频混排与接近 20 MiB 的文件 |
| 89e4d27e | 为飞书剪存文档补齐原文引用信息 | 行为 | `extensions/tests/feishu-blocks.test.mjs` · 文档标题独立，按原顺序写入署名、日期、原帖、截断提示和飞书原生段落<br>`extensions/tests/feishu-blocks.test.mjs` · 引用块默认使用保存时刻，普通帖链接标题回退为作者与账号<br>`extensions/tests/feishu-duplicates.test.mjs` · 旧版完整文档在下次推送时补齐引用块并直接复用，不改写正文和原图<br>`extensions/tests/feishu-duplicates.test.mjs` · 旧版残稿先补引用块，再按原位置续传正文并绑定原图<br>`extensions/tests/feishu-duplicates.test.mjs` · 同字不同样式或链接不能复用或删除，保存时间宽容仅用于生成的引用区 | 旧文档续存及正文内相同字样分别检查 |
| 0412038b | 让首页信息流逐帖直接推送飞书 | 行为 | `extensions/tests/feishu-extension.test.mjs` · X 首页信息流可为不同主帖后台保存并各自恢复状态<br>`extensions/tests/feishu-extension.test.mjs` · 首页信息流只接受 X 页面发来的合法主帖，状态查询要求编号与链接一致<br>`extensions/tests/page.test.mjs` · 首页信息流按帖子编号更新进度，完成后只给对应主帖显示打开入口<br>`extensions/tests/page.test.mjs` · 首页主帖重绘后仍为每条帖子保留唯一飞书入口 | 按帖隔离并核对编号和链接 |
| 9252a88a | 避免飞书写入完成前提前打开文档 | 行为 | `extensions/tests/page.test.mjs` · 后台推送进度会直接更新到主帖按钮，完成后保持后台会话状态<br>`extensions/tests/page.test.mjs` · 未配置飞书时主帖按钮提示配置，后台没有返回时显示重新推送<br>`extensions/tests/page.test.mjs` · 较晚返回的旧会话状态不会覆盖已经完成的后台推送结果 | 文档已有地址仍在写入时禁止打开，确认中断后允许查看 |
| fc17709c | 在主帖推送旁直接打开飞书文档 | 行为 | `extensions/tests/page.test.mjs` · 文字和图文笔记在主帖浏览量右侧显示推送到飞书，推荐内容不会多出按钮<br>`extensions/tests/page.test.mjs` · X 长文识别正文标题和段落，旧帖已有文档时显示已保存状态和打开入口<br>`extensions/tests/feishu-extension.test.mjs` · 未配置时点击只打开设置页，不创建云端或本机任务；文档链接只允许飞书域名 | 检查点击转交、可信域与保存后入口 |
| 5d0457c1 | 加快飞书首次图文保存并保留原图质量 | 行为 | `extensions/tests/feishu-save.test.mjs` · 多图最多三路并发上传，所有原图字节、位置和绑定顺序保持不变<br>`extensions/tests/feishu-save.test.mjs` · 上传素材遇到事务冲突时有限退避重试，仍绑定原图而不降级为链接<br>`extensions/tests/feishu-duplicates.test.mjs` · 回退链接写入后删除占位限流，再次保存复用同一文档上传并清理多余链接<br>`extensions/tests/feishu-duplicates.test.mjs` · 删除结果不明但实际生效时，下次保存恢复占位、重新绑定并清理原图链接<br>`extensions/tests/feishu-duplicates.test.mjs` · 恢复状态下原图仍上传失败时保留原配对，不重复插入第二条链接 | 检查多路上传、原图及失败恢复 |
| f9ba5e3e | 避免飞书换行拆段导致同名文档重复创建 | 行为 | `extensions/tests/feishu-duplicates.test.mjs` · 飞书把同一格式的文本在换行处拆成多段时，仍复用完整文档<br>`extensions/tests/feishu-duplicates.test.mjs` · 同字不同样式或链接不能复用或删除，保存时间宽容仅用于生成的引用区 | 仅同样式拆段可合并 |
| 0b5ca912 | 让知页在 X 主帖一键后台转存飞书 | 行为 | `extensions/tests/feishu-extension.test.mjs` · 拒绝普通网页或内容脚本发起写入，同一条任务并发提交只创建一次<br>`extensions/tests/feishu-extension.test.mjs` · X 主帖可一键在后台推送并恢复进度和文档链接<br>`extensions/tests/feishu-extension.test.mjs` · 页面内推送只接受同一篇 X 帖子，普通网页和错配编号不会启动本机助手<br>`extensions/tests/feishu-extension.test.mjs` · 原页面关闭或无法接收进度时，后台仍会完成并记录文档链接<br>`extensions/tests/feishu-extension.test.mjs` · 断开本机助手会取消尚未交付的原图预取且不产生未处理拒绝<br>`extensions/tests/feishu-save.test.mjs` · 正文、图片绑定和失败回退共用滚动一秒最多三次编辑的预算 | 关页、重复提交、错帖与请求预算 |
| 74f05568 | 避免飞书传图超时后留下同名残稿 | 行为 | `extensions/tests/feishu-duplicates.test.mjs` · 跨页找出同目录同名且同原帖的完整文档，复用它，只回收有确证的残本<br>`extensions/tests/feishu-duplicates.test.mjs` · 优先从最长的完整前缀继续写，跳过已经上传的图，完成后核对再清理<br>`extensions/tests/feishu-duplicates.test.mjs` · 图片未上传成功、目录读取失败、无授权、原文少于云端或人工变更时不清旧稿<br>`extensions/tests/feishu-duplicates.test.mjs` · 删除限流后不盲重试，文档移动或手动替换图片时停止清理<br>`extensions/tests/feishu-duplicates.test.mjs` · 仅续存当前任务确认过且没有编辑记录的空稿，保留无关空文档<br>`extensions/tests/feishu-duplicates.test.mjs` · 完整图文稿升级后，只清理图片字节一致的截断残稿<br>`extensions/tests/feishu-duplicates.test.mjs` · 正文相同但标题层级、原始链接或批注发生变化的截断稿永不清理<br>`extensions/tests/feishu-duplicates.test.mjs` · 删除前完整稿在同一秒被改动时保留残稿<br>`extensions/tests/feishu-duplicates.test.mjs` · 截断稿只接受原位置的末段前缀，保留拆段、改写和缺失中段的文档 | 回收前比对内容、媒体及最新状态，未执行真实删除 |
| 06955821 | 让知页从预览页一键把 X 原文和插图保存到指定飞书文件夹 | 行为 | `extensions/tests/feishu-extension.test.mjs` · 首次只配置文件夹，保存时只发当前预览，关页后完成，再次预览可打开飞书<br>`extensions/tests/feishu-save.test.mjs` · 一次写入图文占位，按原顺序上传原图字节并一次绑定，保留署名时间和完整正文<br>`extensions/tests/feishu-save.test.mjs` · 图片获取或上传失败，原位写入原图链接并删除空占位，后文不丢失<br>`extensions/tests/feishu-save.test.mjs` · 校验失败不写入，正文意外失败带已创建链接，屏蔽外部错误原文<br>`extensions/tests/feishu-save.test.mjs` · 不因含糊回包把新建文档当成已保存 | 关闭预览后保持后台任务，回执不明时不误报成功 |
| 0c615cb7 | 保留知页 X 笔记现有版本，便于独立回退飞书接入 | 行为 | `extensions/tests/archive.test.mjs` · 离线 ZIP 通过解压与 CRC 校验，图文顺序不变，媒体路径指向原始字节<br>`extensions/tests/archive.test.mjs` · 单独导出 MD 为 UTF-8 文档，原图与所选视频直接内联，原帖地址可回查<br>`extensions/tests/extension.test.mjs` · 模拟 XHR 数据到页面按钮再到浏览器下载 API，默认选中 1080p<br>`extensions/tests/page.test.mjs` · 选中详情页主帖，多条视频独立匹配，过滤回复、引用、控件和 m3u8<br>`extensions/tests/page.test.mjs` · 长文保留标题、图文视频交替、格式、列表、代码和超链接<br>`extensions/tests/page.test.mjs` · 纯 HLS 页面不误存封面、其他视频或播放列表为 MP4<br>`extensions/tests/page.test.mjs` · 同帖不同视频按封面各取名称，明确提供的文件名和标题优先于原帖首句 | 核对有序导出及视频命名，未复验历史安装包 |
| d41f5268 | 让写稿和推荐选题在后台同时进行，关闭页面也能收稿 | 行为 | `creator/tests/http.test.mjs` · 兼容接口允许选题与写作同时执行，仍能建提纲和导入外部草稿<br>`creator/tests/jobs.test.mjs` · 提交立即返回且断开连接不影响任务，写作和选题可并行，同类按顺序执行<br>`creator/tests/jobs.test.mjs` · 取消等待中和执行中的任务，忽略已取消的迟到结果，下一篇仍能保存<br>`creator/tests/jobs.test.mjs` · 失败不落稿，只有失败任务可以重试，重复点击不会多生成或保存<br>`creator/tests/recovery.test.mjs` · 重复提交同一请求仅生成一次，完成后重放也不会新增稿件<br>`creator/tests/recovery.test.mjs` · 服务重启后保留被中断稿件供手动重试，只启动未执行的任务并使用提交时快照<br>`creator/tests/recovery.test.mjs` · 重复启动同一工作区不会把仍在执行的任务误判为中断 | 断连、排队、取消、恢复和幂等，未接真实模型 |
| 7893f6e9 | 让订阅资讯能在知页工作台直接变成多平台草稿 | 行为 | `creator/tests/http.test.mjs` · 从录入素材到保存草稿，输出可编辑的三个平台版本并可重新打开<br>`creator/tests/studio.test.mjs` · 初次可订阅公开来源，重复同步保留收藏、已读与原始出处，取消订阅不清除历史<br>`creator/tests/studio.test.mjs` · 用户手动素材与多技能按选中顺序进入三种平台，草稿跨重启保存且并发编辑不丢内容<br>`creator/tests/studio.test.mjs` · 两个刷新队列交叠时，已单独刷新过的来源不会再次请求<br>`creator/tests/studio.test.mjs` · 固定链接内容更新保留素材 ID、来源、发布时间、收藏和已读，不串改手工录入和其他订阅<br>`creator/tests/studio.test.mjs` · 换密钥后可立即重试，旧请求完成不会清除新请求、写入旧结果或回显凭据<br>`creator/tests/studio.test.mjs` · 同批次的新条目校验失败时，撤销本批次对旧素材的修改并重置计数 | 订阅刷新、串源保护、三平台草稿与回滚 |

## 其余工作台与基础设施

`test/history-current.test.mjs` 用临时目录、内存数据库和模拟服务核对现行业务。另在本地用 Node.js 模块加载钩子将受测模块替换为修复前一个提交的源码。采集裁剪、素材适配、代理例外、批次序列表、损坏配置、旧版工作台、分类榜、继续打标、模型选择与阶段技能这 10 个用例在对应旧模块上均能触发失败。仅局部替换受测模块，未重建各提交的完整运行环境。

草稿的五项读写保护在本次基线都能触发失败，涉及日期数字误匹配、旧库错误关联、跨批次保存、空稿错误码及同路径归属冲突。表中把这些用例归入历史问题 `7c53c487`，用例执行结果以本轮实跑为准。

| 提交 | 原提交标题 | 证据层次 | 测试文件与完整用例名 | 范围或待验事项 |
| --- | --- | --- | --- | --- |
| 201e7609 | fix(radar): 将 Hacker News 改为可管理采集源 (#248) | 行为 | `test/hacker-news-sources.test.mjs` · HN 是可添加、暂停、删除和重新添加的普通来源<br>`test/hacker-news-sources.test.mjs` · 旧内置 HN 调度迁移后保留模式、角色与暂停状态<br>`test/hacker-news-sources.test.mjs` · 普通 HN 来源通过采集运行器保留互动数据 | — |
| 8b1c9276 | fix(agent): 修复编辑室对话总超时并中止在途模型请求 (#247) | 行为 | `test/conversation-agent-core.test.mjs` · Agent 总耗时预算耗尽时中止仍在进行的模型请求 | — |
| c4aa102e | fix: align workbench flows and social visual inputs (#243) | 行为 | `test/social-visual-fact-materialization.test.mjs` · 独立故事板可从已有事件事实补齐视觉输入<br>`test/social-visual-fact-materialization.test.mjs` · 缺少自定义事实时提示先确认素材<br>`test/e2e/mainline.test.mjs` · 主链路 E2E：采集、文章与图文产物均可从真实 HTTP 服务闭环 | 视觉输入与主链路，未逐页验证所有界面改动 |
| 96939b38 | feat(micro-post): 按审稿意见自动修正文案 (#241) | 行为 | `test/micro-post.test.mjs` · 文案修正使用失败审稿意见和当前草稿，保存后仍需重新审稿 | — |
| b1f37136 | fix(radar): 避免事件身份串卡与低证据关系误并 (#240) | 行为 | `test/radar-lineage.test.mjs` · 离开分析快照的旧单素材不能冒领另一事件继承的数字 canonical 卡片和证据<br>`test/radar-relation-candidates.test.mjs` · 两个中文虚词二元组不能把无关的京东和 Anthropic 事实凑成关系候选 | — |
| 6b28d9ab | feat(research): 修正选题门禁并展示逐事件研判流转 (#237) | 行为 | `test/research-pipeline.test.mjs` · 最终文章选池不再按标题锚点淘汰已通过评分的候选<br>`test/research-pipeline.test.mjs` · 最终文章选池仍按读者入口评分与字段完整性淘汰<br>`test/research-flow-overview.test.mjs` · 研判流转摘要按事件关联候选、主线、证据复核、评分与入池结果 | — |
| e07fe732 | fix(typeset): 修正阶段模型继承并让排版模型选择生效 (#238) | 行为 | `test/stage-model-routing.test.mjs` · deterministic 父阶段不阻断未配置子阶段继承任务模型<br>`test/typeset-pipeline.test.mjs` · 排版页选择的模型写入本次快照并覆盖阶段路由的设计阶段<br>`test/typeset-pipeline.test.mjs` · 排版页选择的模型覆盖 HTML 初稿阶段的模型路由 | — |
| 2e70e39d | fix(capability): 修正能力图谱归因与能力编排台展示 (#236) | 行为 | `test/capability-graph.test.mjs` · 采集源按采集器 Manifest 绑定能力，github-ai 不产生未登记能力 | 图谱归因，界面数量另有静态断言 |
| be4e7b1a | fix: 统一贴文与图文选题池卡片样式 (#234) | 静态 | `test/topic-pool-card-style.test.mjs` · 贴文选题池复用图文候选卡片骨架并保留贴文专属入口<br>`test/topic-pool-card-style.test.mjs` · 贴文评分条沿用图文灰底分栏样式，并为未来创作评分分项保留六列 | — |
| b521138f | fix: 优化加入创作记录弹窗并调整侧栏导航顺序 (#232) | 间接 | `test/navigation-groups.test.mjs` · 一级导航固定三主模块，其余页面在模块页签与底部设置入口 | 限于导航结构，缺加入创作弹窗实点 |
| 34a669a0 | fix: 收紧雷达为我推荐的分数与分类口径 (#231) | 行为 | `test/radar-discovery-loop.test.mjs` · 为我推荐只统计并展示推荐子集的分类，高价值未分类事件不参与推荐 | — |
| bb574cc4 | fix: 修复图文范围审计、外部复审与图表渲染超时 (#229) | 行为 | `test/social-card-audit-policy.test.mjs` · 可见事实只核对展示字段，保留单位、版本、链接、披露和限制条件<br>`test/social-card-audit-policy.test.mjs` · 设计建议不请求修页，未知故障默认阻断<br>`test/social-external-preservation.test.mjs` · 同一图文的两个外部复审各自隔离，布局被拒后原交付不变且没有临时文件<br>`test/social-external-preservation.test.mjs` · 外部图文暂存中断后不登记产物、不遗留半份 HTML 或临时目录 | 审计与外部复审的原交付保护，渲染时限另有清单断言，未连真实复审服务 |
| a88b6618 | fix: 热点雷达跳过内容审核拒绝的分析 (#227) | 行为 | `test/radar-queue.test.mjs` · 模型内容审核拒绝输出时直接跳过，不重试也不续排价值评估 | — |
| 7682c62a | fix: 为雷达采集增加分层文章去重 (#224) | 行为 | `test/radar-item-identity.test.mjs` · 公众号长链会话参数变化时跨轮次复用素材，保留来源<br>`test/radar-item-identity.test.mjs` · 同来源同标题但公众号文章身份不同必须保留<br>`test/radar-item-identity.test.mjs` · 无稳定 ID 时同来源标题、摘要和发布时间共同匹配 | — |
| c535b7c5 | fix: 避免 HTML 内联化等待网络空闲超时 (#222) | 行为 | `test/html-normalizer-navigation.test.mjs` · HTML 内联化等待本地资源，不依赖持续请求的网络空闲 | — |
| 36ad9e0e | fix: 修复封面标题断行越界导致设计方案校验失败 (#221) | 行为 | `test/cover-title-lines.test.mjs` · 标题断行把标点处的断点限制在每行字数上限内<br>`test/cover-title-lines.test.mjs` · 15 字断行边界不会让封面方案在填充标题后失效 | — |
| e5eb74a2 | fix: 外部 Agent 安装流程提示配置工作台模型（热点雷达依赖） (#219) | 静态 | `test/agent-install-model-guidance.test.mjs` · 安装输出与安装向导都提示热点雷达所需的工作台模型配置<br>`test/agent-install-model-guidance.test.mjs` · 外部 Agent 安装 Skills、DSH README 与接入指南同步提示配置工作台模型并区分两条路线 | 只核对安装引导文案与接入文件 |
| bde2b847 | fix(workbench): 首屏聚焦阻塞项、修复移动布局并让编辑器写作优先 (#214) | 静态 | `test/workbench-ux-polish.test.mjs` · 项目提供独立的移动端抽屉入口，并在切页/转桌面宽度时关闭<br>`test/workbench-ux-polish.test.mjs` · 窄屏修复覆盖效率网格、编辑器工具栏与选题卡片动作<br>`test/workbench-ux-polish.test.mjs` · 编辑器辅助工具默认折叠，保留全部现有控件并让正文前移 | 需另验窄屏交互和实际布局 |
| 69776450 | fix(articles): retry truncated or malformed structured JSON output (#212) | 行为 | `test/article-pipeline.test.mjs` · 审稿门禁 JSON 在上限处截断时自动用更大预算重试，不把任务直接判失败<br>`test/model-json.test.mjs` · 模型返回多余闭合括号等非法 JSON 时同预算重试一次而不是报成内容失败<br>`test/model-json.test.mjs` · JSON 修复重试次数有限，非解析错误不自动重试 | — |
| 103ce978 | 完善工作台复审保护、交付检查与用量统计，修复 DeepSeek 多轮工具调用 (#209) | 行为 | `test/ai-job-concurrency.test.mjs` · 复审期间修改文稿，事务拒绝旧结果并保留新稿，最新版本仍可通过<br>`test/gateway-deepseek-compat.test.mjs` · 双工具压缩后保持整组，流式和非流式只向 DeepSeek 思考模式回传完整字段<br>`test/gateway-responses-api.test.mjs` · DeepSeek Responses 编辑室双工具续轮把并行调用归为同一步，只回传一次 reasoning_text | — |
| 535533b1 | fix(runtime): 构建和启动前检测缺失的工作台依赖 (#207) | 行为 | `test/setup.test.mjs` · inspectSetup 只检查依赖、基础配置和 RSSHub，不再要求根 .env | — |
| 691fff04 | fix(social-cards): 改善 HTML 分块生成、中文排版和修改页视觉复审 (#206) | 行为 | `test/social-card-ai-visual-baseline.test.mjs` · 仅恢复完整 append 的 JSON 外层闭合符，拒绝半截样式<br>`test/social-card-model-review.test.mjs` · 修改页复审只发送该页并恢复原始页码 | — |
| 6d3e6151 | fix(dsh): rebuild MCP tool bundle when packaging (#204) | 行为 | `test/dsh-tool-bundle.test.mjs` · DSH checked-in bundle and built MCP catalog match the source | 重新构建并调用 MCP 工具目录 |
| 883212b7 | fix(preview): embed local images in DOCX export (#198) | 行为 | `test/docx-image-resolver.test.mjs` · DOCX 导出能把本地 images/ 相对路径解析到未上传 CDN 的图片<br>`test/docx-image-resolver.test.mjs` · DOCX 导出保留 CDN URL 的精确匹配，并拒绝未知或仅远程的图片 | — |
| 37b317e7 | fix: 同步画像评分公式并调整配图顺序 (#196) | 行为 | `test/account-context.test.mjs` · 账号上下文可由表单初始化并保留高级配置 | 画像公式保留，未确认配图次序 |
| bb27b06f | fix(collectors): fall back to element text when page date attribute is missing (#194) | 行为 | `test/declarative-web-page.test.mjs` · 日期属性缺失或为空时回退读取元素文本 | — |
| 5a7946a1 | fix: match article image sources by exact URL (#188) | 行为 | `test/history-images.test.mjs` · 同域配图按路径和查询参数锁定来源，仅把未命中图位交给模型且不接受覆盖 | 直接核对来源规划，未执行网络搜索或截图 |
| df8f0ad5 | fix: use Upyun REST API for image uploads (#184) | 行为 | `test/history-images.test.mjs` · 又拍云插件与独立入口均用 REST PUT 上传原图并返回与对象路径一致的 HTTPS 回执<br>`test/history-images.test.mjs` · 又拍云拒绝上传时两个入口均以失败退出，隐藏模拟账号和口令且不返回图片地址 | 两个命令均模拟 HTTP 200 和 403，未真实上传或验证服务端签名 |
| c9d47e01 | fix(collectors): truncate oversized raw payloads (#180) | 行为 | `test/history-current.test.mjs` · 超长采集原文只裁剪大字段，保留来源、相邻条目和边界内的原文 | 边界内原样、嵌套大字段裁剪与不可裁剪数组兜底 |
| 795d98af | fix(social-cards): stabilize visual generation and page repair (#177) | 行为 | `test/social-card-design-scheme-repair.test.mjs` · 设计方案门禁失败后会多轮自动修复额外页字段<br>`test/social-card-design-scheme-repair.test.mjs` · 多轮修复仍只多出页面 title 时自动剔除冗余字段并复核 | — |
| 9204cf5a | fix(dsh): resolve visual paradigm import (#175) | 行为 | `test/dsh-tool-bundle.test.mjs` · DSH checked-in bundle and built MCP catalog match the source<br>`test/history-build-outputs.test.mjs` · DSH 构建产物独立导入视觉范式且缺少相邻模块时明确失败 | 直接运行 DSH 构建器，核对同目录相对导入、范式 ID 枚举及删除相邻范式模块后的 ERR_MODULE_NOT_FOUND。 |
| a66ce783 | fix(tagging): retry only failed hotspots on continue (#156) | 行为 | `test/history-current.test.mjs` · 继续打标只将指定失败热点交给模型，忽略模型附带的其他热点 | 后台路由与打标函数只提交指定热点，未跑完整任务调度 |
| 935d0908 | fix(dsh): allow MCP client upgrades (#154) | 行为 | `test/history-packaging.test.mjs` · DSH 插件不锁定 MCP 客户端版本，阶段按钮生成的会话包含一次重试和脱敏指引 | 客户端版本约束与六个阶段按钮生成的升级指引，未安装或连接真实 MCP 客户端 |
| b39a8d1a | fix(runtime): stop RSSHub with workbench (#151) | 间接 | `test/rsshub-lifecycle.test.mjs` · RSSHub 启停脚本默认读取 config.local.json 的路径、PID 和端口 | 启停脚本配置断言未检查工作台退出后的进程 |
| 996864a2 | fix(release): skip version sync without app credentials | 静态 | `test/history-packaging.test.mjs` · 缺少任一应用凭据时，令牌、同步请求和合并步骤都有跳过条件 | 核对两项凭据、输出与三个步骤的条件，未运行 PowerShell 或 Actions |
| e5abe79e | fix(release): quote workflow PR metadata (#147) | 静态 | `test/history-packaging.test.mjs` · 发布工作流能完整解析，版本同步的标题和提交信息保留冒号与标签表达式 | 真实解析整份工作流 YAML，检查含冒号的两个字段，未创建 PR |
| b7b45a93 | fix(mcp): detect outdated workbench projects (#146) | 行为 | `test/history-current.test.mjs` · 工作台过旧或版本接口缺失时 MCP 在业务请求前明确阻断并给出升级路径 | 模拟旧版服务与版本接口缺失，检查阻断发生在业务调用前 |
| 201bbd41 | fix(release): auto-merge version sync after CI (#145) | 行为 | `test/history-packaging.test.mjs` · 发布后只为三个清单创建同步请求，沿用应用令牌并等待合并检查<br>`test/history-packaging.test.mjs` · 版本脚本在临时副本同步应用和插件，保留依赖锁与格式并拒绝非稳定后继版本 | 临时副本实跑版本脚本，PR 范围、令牌与自动合并仅核对配置，未执行 CI 和合并 |
| d9d9ba2f | 修复社交卡单页布局溢出 (#136) | 间接 | `test/social-card-p2.test.mjs` · 11 项紧凑清单通过真实浏览器布局审计 | 紧凑列表实测，未复现旧 AI 单页溢出样本 |
| 68bdcc41 | fix(mcp): keep internal workflow context out of article copy (#132) | 行为 | `test/article-pipeline.test.mjs` · 规划元话语泄漏检查拦截 S001 类型的内部说明，但不拦截自然来源限定<br>`test/article-pipeline.test.mjs` · 文章质量门禁在模型判定通过后仍拦截规划元话语泄漏 | 检查规划元话语泄漏 |
| 768bfb6c | fix(mcp): allow event cards to be submitted in batches (#130) | 行为 | `test/external-event-card-batching.test.mjs` · 外部事件卡超过 200 张时可分批提交并完成覆盖 | — |
| 19040967 | fix(codex): place marketplace manifest in supported root (#129) | 静态 | `test/history-packaging.test.mjs` · Codex 从仓库根目录的市场清单能定位插件并读取对应的入门技能 | 从市场清单依次读到插件清单和入门技能，未在 Codex 中安装 |
| 31d131b2 | fix(tech-twitter): stop scraping Threads HTML (#91) | 行为 | `test/tech-twitter-collector.test.mjs` · TechTwitter 一批采集覆盖 Trending、5 类 Streams 和 Articles，并保留内容面 | — |
| a684c5c0 | fix(materials): classify unmatched account fit as low (#89) | 行为 | `test/history-current.test.mjs` · 未命中账号定位的高潜力素材仍为低适配，命中一项和两项分别升级 | 未命中、部分命中和全部命中三档适配判断 |
| 0da25997 | fix: restore event ranking CI compatibility | 行为 | `test/event-heat-ranking.test.mjs` · 热榜兼容旧事件产物：同主体同对象事件只保留一个排名位 | 旧事件同主体同对象合并，原 CI 环境与样式另验 |
| 2f8b4b3e | fix: map event heat category rankings | 行为 | `test/history-current.test.mjs` · 热点总览读取编辑分类榜，不能用同一文件的内容类型榜替代 | 读取同时包含内容类型榜和编辑分类榜的临时产物 |
| 807b063b | fix: align model purpose stage routing | 行为 | `test/stage-model-routing.test.mjs` · 实际模型用途都映射到对应流程档位，避免静默回退 | — |
| 909acd54 | fix: bypass proxy for local RSSHub | 行为 | `test/history-current.test.mjs` · 本地 RSSHub 在代理环境下保留既有例外并绕过 IPv4、IPv6 和 localhost | 本地代理例外环境变量合并与显式停用，未连接代理服务 |
| aadadcf9 | fix: stabilize collectors and CI checks | 行为 | `test/social-collector-plugins.test.mjs` · 公众号账号采集器调用 post_history 并标准化文章 | 仅覆盖公众号采集结果标准化 |
| 1af443b8 | fix: improve collector diagnostics and theme contrast | 间接 | `test/workbench-ux-polish.test.mjs` · office 主题的正文/操作色达到 4.5:1 的可读对比度 | 限于主题对比度，缺原采集诊断重现 |
| c54274b3 | fix: resolve test failures from new collectors | 间接 | `test/builtin-collector-layout.test.mjs` · 每个内置 Collector 目录都由 Manifest 自描述 | 采集器清单检查，未复现旧 CI |
| a598bbb3 | fix: reduce repetitive source attribution in articles | 间接 | `test/writing-stance.test.mjs` · 观点文默认采用簇级归因并关闭自动图表 | 归因策略无法衡量生成文中的重复程度 |
| c2915976 | fix editorial preflight and native tool batching | 行为 | `test/conversation-agent-core.test.mjs` · Agent 将超过并行度的原生工具调用拆批执行，而不是直接失败 | 超并行度工具拆批 |
| 001ad50c | fix bugs which cant load material page | 行为 | `test/e2e/ui-smoke.test.mjs` · 浏览器 UI Smoke：首屏可进入素材入箱并快速保存素材<br>`test/history-ui-recovery.test.mjs` · 素材箱经历空列表、接口失败和重载后仍可显示新素材，不重复绑定搜索事件 | 经真实素材箱入口重放空列表、503 后重载、搜索监听单次绑定和输出转义。未停启真实服务，原提交未给出唯一触发条件。 |
| 42e8d799 | fix known bug | 行为 | `test/article-pipeline.test.mjs` · 写作模型只接收结构大纲视图，不接收流量规划和剩余风险段<br>`test/article-pipeline.test.mjs` · 规划元话语泄漏检查拦截 S001 类型的内部说明，但不拦截自然来源限定 | 差异涉及规划信息泄漏 |
| ff3a1754 | fix: 持久化 Agent 恢复与来源抓取状态 | 行为 | `test/agent-adaptation-config.test.mjs` · 编辑室热点原文抓取结果写回热点来源表与标准缓存<br>`test/agent-run-preparation.test.mjs` · 模型步骤上限会保存完整历史并可通过 resumeFrom 开启下一组预算<br>`test/agent-run-preparation.test.mjs` · 从工具预算上限恢复后，新的 Run 可以再次执行工具 | — |
| a6e4a15c | fix bug once more | 静态 | `test/collector-contracts.test.mjs` · 采集源页面保留旧入口并接入 Reddit、动态表单和统一 API | 采集源动态表单样式 |
| b0ede06f | fix bug once more | 行为 | `test/article-review-issues.test.mjs` · 首次锁题没有编辑室预检缓存时仍可继续成稿 | 无预检缓存时首次锁题 |
| 5d2b542c | fix editorial room which cant done success | 行为 | `test/editorial-preflight.test.mjs` · 锁题后写入派生字段不会使编辑室预检缓存失效 | 包含事实准入分类传递断言 |
| 42896b76 | fix: refresh collection source type filter | 行为 | `test/history-logs-subscriptions.test.mjs` · 订阅重新加载时保留仍有效的类型，最后一个同类来源消失时回到全部<br>`test/history-logs-subscriptions.test.mjs` · 订阅表单异步提交失败保留输入，重试成功后只重置一次并刷新来源和类型 | 刷新时保留有效类型，最后一个同类来源消失后回到全部，新增来源成功后更新可选类型 |
| b0b784cd | fix: make wechat content relink resilient | 行为 | `test/wechat-article-matcher.test.mjs` · 已确认关联对应的本地产物缺失时降级为待获取公开正文而不是抛出异常<br>`test/wechat-article-matcher.test.mjs` · 批量关联单条异常时继续处理并返回失败明细 | — |
| b061f8ec | fix: apply branded windows executable icon | 静态 | `test/history-packaging.test.mjs` · Windows 构建允许写入可执行文件图标且指向方形品牌 PNG | 核对可执行文件编辑开关、图标路径、PNG 文件头和尺寸，未构建 Windows 安装包 |
| 5a6787bd | fix: make editorial preflight actionable | 行为 | `test/conversation-agent-editorial.test.mjs` · 编辑室预检门禁失败仍返回标准成功工具结果<br>`test/editorial-preflight.test.mjs` · 编辑室预检在来源未备料时阻断且不调用事实基座模型<br>`test/editorial-preflight.test.mjs` · 主来源 URL 不匹配只作为警告，不阻断已有正文 | — |
| 70889db7 | fix known bug | 行为 | `test/history-current.test.mjs` · 已标记迁移完成但缺失批次序列表的库能恢复创建且不重用已有序号 | 内存库复现迁移标记存在但缺表，重跑迁移不丢记录或重用序号 |
| 67ec37c2 | fix issues | 行为 | `test/ai-job-concurrency.test.mjs` · 排队中的 AI 任务可以取消且不会被调度执行<br>`test/model-call-audit.test.mjs` · AI 日志卡片以 ai_runs 状态为准，不被滞后的执行追踪覆盖<br>`test/model-call-audit.test.mjs` · AI 日志列表不为每条记录加载完整 Workflow Trace | 取消排队及任务日志，其他改动需分项核查 |
| 1c132777 | fix: use account context for audience relevance | 行为 | `test/tagging-retry.test.mjs` · 热点打标提示词注入当前账号上下文并约束受众判断 | — |
| b496fc8b | fix: correct topic readiness and CDN typesetting delivery | 行为 | `test/editorial-readiness.test.mjs` · 研判分不参与模式判断，只认候选覆盖关系<br>`test/typeset-pipeline.test.mjs` · CDN 配置模式在排版阶段自动上传本地人工图片并写回 CDN 地址 | — |
| 248a28a5 | fix known bug and upload how-to-use video | 行为 | `test/editorial-readiness.test.mjs` · 手动补选模式没有研判点时不阻断编辑底稿锁定<br>`test/route-modules.test.mjs` · 已有文章级事件分类时，不因单条开源仓库报道误拦截文章轨道 | 补选锁定与文章轨道，未验教程视频 |
| 96c4f343 | fix rsshub cant find start script | 行为 | `test/rsshub-lifecycle.test.mjs` · RSSHub 采集器不重复追加已存在的 runtime 目录<br>`test/rsshub-lifecycle.test.mjs` · Windows 桌面版将斜杠形式的 RSSHub 脚本相对路径解析到资源目录 | — |
| 2660025f | fix rsshub install failed | 静态 | `test/rsshub-lifecycle.test.mjs` · RSSHub 安装器先解析依赖管理器再检查其存在 | 安装器依赖管理器顺序，未执行真实安装 |
| ec5b03a3 | fix test failure | 间接 | `test/custom-writing-p2.test.mjs` · 导航收口到三主模块，雷达页签覆盖早报与素材并保留三池同屏选题池 | 现行导航已更换，旧断言不再适用 |
| b311f8aa | fix desktop navigation and drawer scrolling | 间接 | `test/desktop-shell.test.mjs` · 主界面提供桌面侧栏、快捷键和本机工作区提示 | 确认当前侧栏入口，未检查桌面抽屉滚动 |
| f0a63924 | fix cover unstable generate issue | 间接 | `test/ai-visual-cover-job.test.mjs` · AI 封面 Pipeline 使用本篇设计方案、直接截图并登记交付产物 | 测封面生成主流程，未复现原不稳定输入 |
| a87f0ab8 | fix: show vendor and model in model selectors | 行为 | `test/history-current.test.mjs` · 模型选择器区分同名模型的供应商，保留选中项并过滤停用项 | 验证选择器输出，未核各页面最终显示 |
| 4ba230b4 | fix: disable implicit electron-builder publishing on master | 静态 | `test/history-packaging.test.mjs` · 桌面目录与预打包安装器均显式禁止 electron-builder 隐式发布 | 核对目录打包和 Windows 安装器两个入口的禁止发布参数，未打包或发布 |
| 6446e02d | fix ci failure | 行为 | `test/history-build-outputs.test.mjs` · 样式构建器在隔离副本生成六个分片并保留历史关键规则 | 直接核对 editor.css 中预检问题列表、通过状态和问题标记规则。未执行浏览器内展开交互。 |
| 2cd752ed | fix: 放宽 AI 视觉页数容差 | 间接 | `test/social-card-beautify.test.mjs` · AI 视觉生成必须与锁定故事板页数完全一致 | 原页数容差已改为严格一致，按新规则测试 |
| 721b0c1b | fix: clarify tour and add real interface gallery | 未确认 | — | 待验导览页面和图库交互 |
| d8c1f955 | fix: surface editorial agent failures | 行为 | `test/conversation-agent-editorial.test.mjs` · 编辑室达到 Agent 限额时保留可见的 assistant 提示，避免 done 刷新后变成空白 | 覆盖限额后失败提示保留 |
| 02924594 | fix: unify run trace failure status and actions | 行为 | `test/collection-run-trace.test.mjs` · Workflow Trace 链路存在失败时优先标记失败，不被根 Run 的 completed 覆盖<br>`test/conversation-agent-phase5.test.mjs` · Run Trace 工具失败即使 Run 已完成也允许重试 | — |
| 7aa7f93d | fix: backfill fetched content for editorial passage retrieval | 行为 | `test/conversation-agent-editorial.test.mjs` · 编辑室网页抓取成功后可用同一资源 ID 做段落检索 | — |
| 7af6d218 | fix: make run trace waterfall resizable | 间接 | `test/history-logs-subscriptions.test.mjs` · 运行概览拖动时按位移改变高度，结束后才保存，键盘操作受视口上下限约束 | 验证拖动分隔条确实调整概览高度，未在浏览器测量瀑布列表是否随容器填满及是否截断 |
| f9ebe05e | fix: 修复热点总览与内容反哺布局样式 | 未确认 | — | 待验热点总览与反哺页面布局 |
| 193c0543 | fix: align feedback targets and editor styles | 行为 | `test/content-planning.test.mjs` · 反哺使用当前阶段默认标题技能，历史 manifest 只作为证据<br>`test/content-planning.test.mjs` · 反哺使用当前有效的内置标题技能，不被历史第三方标题技能抢走 | 标题技能目标选择，未含编辑器样式 |
| 170e5947 | fix: load shared theme picker styles on refresh | 未确认 | — | 历史主题选择器样式用例已移除 |
| d1acbf00 | fix: recover missing review gate result | 间接 | `test/article-pipeline.test.mjs` · 审稿正文不再承载 result 标记，门禁结论通过独立 decision tool 返回 | 现行审稿结论改走独立工具，原 result 行机制已变 |
| bf42a3e5 | fix: restore run trace overview resizing | 间接 | `test/history-logs-subscriptions.test.mjs` · 运行概览拖动时按位移改变高度，结束后才保存，键盘操作受视口上下限约束 | 验证初始恢复、拖动末尾持久化、键盘和视口限制，未实测 CSS 应用后的元素像素高度 |
| 517d8b1a | fix: keep run trace styles covered after build | 行为 | `test/history-build-outputs.test.mjs` · 样式构建器在隔离副本生成六个分片并保留历史关键规则 | 直接核对 topics.css 中 Run Trace 概览网格、分段选择器和瀑布列表自适应高度规则。 |
| 4a1df2bd | fix: follow live run trace log tail | 行为 | `test/history-logs-subscriptions.test.mjs` · 运行事件和瀑布图独立跟尾，距底部 32 像素跟随而 33 像素保留阅读位置<br>`test/history-logs-subscriptions.test.mjs` · 运行详情切换时，排队中的旧帧不再改写新任务的事件与瀑布图滚动位置 | 运行事件和瀑布滚动区分别核对 32 与 33 像素边界、手动上滚和迟到的旧帧，滚动尺寸由替身提供 |
| dfd13e64 | fix: realtime refresh for run trace logs | 行为 | `test/conversation-agent-phase5.test.mjs` · 阶段 5 Agent Run Trace 聚合事件、步骤、工具和可恢复 checkpoint，并支持增量事件<br>`test/history-logs-subscriptions.test.mjs` · 切换运行详情后，先前任务迟到的请求失败不能覆盖新任务内容或状态<br>`test/history-logs-subscriptions.test.mjs` · 同一运行关闭重开后，首次打开的旧结果不能回滚新快照或重启轮询<br>`test/history-logs-subscriptions.test.mjs` · 旧轮询失败不改写新任务的完成状态，关窗和任务结束后不再请求<br>`test/history-logs-subscriptions.test.mjs` · 运行事件和瀑布图独立跟尾，距底部 32 像素跟随而 33 像素保留阅读位置<br>`test/history-logs-subscriptions.test.mjs` · 运行详情切换时，排队中的旧帧不再改写新任务的事件与瀑布图滚动位置<br>`test/history-logs-subscriptions.test.mjs` · 关窗后立即重新打开运行详情，迟到的旧关闭事件不能取消新任务轮询 | 实跑前端轮询、增量显示、关窗和终态停止，覆盖跨任务、同编号重开、旧请求失败、旧帧与迟到关闭事件，未连接真实服务 |
| b1a7a73a | Improve agent harness, isolate visual inputs, and fix review styles | 行为 | `test/agent-resource-cache-isolation.test.mjs` · 相同资源别名按运行和解析后资源隔离，重跑读取更新后的主题<br>`test/social-card-beautify.test.mjs` · 数据库故事板更新后，生成与门禁不沿用磁盘旧页数或建议页数 | 检查运行资源与视觉输入隔离 |
| 9a5f72aa | fix: expand visual planning budgets and model labels | 未确认 | — | 待补视觉预算及页面模型标签 |
| 1b2b8773 | refactor: split frontend styles and fix route loading | 间接 | `test/e2e/navigation-race.test.mjs` · 首屏加载期间的导航不会被旧的默认路由覆盖 | 覆盖首屏导航，缺原分片加载失败场景 |
| dfc03974 | fix: complete research relation styles | 行为 | `test/history-build-outputs.test.mjs` · 样式构建器在隔离副本生成六个分片并保留历史关键规则 | 直接核对 production.css 生成到 common.css 后仍包含 atlas-insight-panel 与关系页签规则。未做真实页面实排。 |
| 953ac126 | fix: clarify model logs and today's dashboard counts | 行为 | `test/store.test.mjs` · 工作台今日文章与图文统计全部今日批次并包含 AI 视觉图文 | 只核今日批次统计 |
| 6ab06f5f | fix: 素材编辑框样式写入分片源，重建 styles.css bundle | 行为 | `test/history-build-outputs.test.mjs` · 样式构建器在隔离副本生成六个分片并保留历史关键规则 | 直接核对 editor.css 中素材弹窗正文滚动、最小高度与底部操作区换行规则。未做窄屏浏览器测量。 |
| d32d24fc | bug修复 | 行为 | `test/article-pipeline.test.mjs` · 文章质量门禁开关开启时消费 decision tool，且仍保持内部结果契约<br>`test/decision-tools.test.mjs` · callDecisionTool 使用工具时关闭 JSON mode，并在失败时记录 invalid_output 后回退 | 差异涉及决策工具调用与回退 |
| 9b6c2778 | 修复 CI 样式构建缺失规则 | 行为 | `test/history-build-outputs.test.mjs` · 样式构建器在隔离副本生成六个分片并保留历史关键规则 | 直接核对 topics.css 的周报横向滚动规则与 social.css 的图文编辑和交付网格规则。未做浏览器布局测量。 |
| 5876a75e | 修复公众号复盘流程bug | 行为 | `test/wechat-article-matcher.test.mjs` · 批次早报终稿可按文章类型自动匹配<br>`test/wechat-article-matcher.test.mjs` · 未匹配公众号内容保持待判定，并支持按类型手动匹配或跳过产物 | — |
| a85c3a66 | 主题创建相关bug修复 | 未确认 | — | 原主题生成链路已变，待按当前入口重建 |
| 2783b6df | 修复CI问题 | 未确认 | — | 历史 Mermaid 构建问题未找到独立断言 |
| 97f36752 | 修复CI问题 | 行为 | `test/event-resolution-operations.test.mjs` · 阶段 E 记录人工校正并计算近期开环指标<br>`test/topic-score-operations.test.mjs` · 阶段7 聚合多个批次的评分双跑并给出校准状态 | 近期开环及评分统计使用相对日期 |
| bc9ee7e9 | 修复默认字号设置 | 间接 | `test/social-card-beautify.test.mjs` · AI 视觉参考不携带固定字号或字重 | 固定字号约束已变，只核现行参考文档 |
| 0357365a | 修复 | 行为 | `test/social-card-ai-visual-baseline.test.mjs` · AI 视觉分块 JSON 完整时直接写入，不受 content.length 人为门槛影响<br>`test/social-card-beautify.test.mjs` · AI 视觉主题快照不暴露程序化字号、行高和间距 token | 长分块及主题快照 |
| a7f7bd66 | 修复样式缺失和产物预览问题 | 行为 | `test/artifact-preview-routes.test.mjs` · JSON 产物预览允许工作台 iframe 同源嵌入 | JSON 预览，未检查全部缺失样式 |
| 4119721a | 修复已知问题 | 行为 | `test/model-json.test.mjs` · 工具请求只缺最外层右花括号时可确定性补全<br>`test/social-card-p2.test.mjs` · 封面利用率 90% 到 96% 只提示密度偏高，不阻断布局审计 | 残缺工具请求与封面利用率 |
| a5aa0cc3 | fix(repository-card-storyboard): 更新快照并完善结构验证 | 静态 | `test/social-card-storyboard-p0.test.mjs` · 迁移后的故事板提示词保持六种入口和渠道组合的语义快照 | 现行故事板语义快照 |
| 9e6928cc | fix(repository-card-storyboard): 更新快照并完善结构验证 | 静态 | `test/social-card-storyboard-p0.test.mjs` · 迁移后的故事板提示词保持六种入口和渠道组合的语义快照 | 与后续提交共用快照 |
| 4bf543b1 | fix: 修复选题评分排版并补充分流设计 | 行为 | `test/research-pipeline.test.mjs` · 手动锁定简报后，低分选题不再被成稿管线二次拦截<br>`test/research-pipeline.test.mjs` · 缺少事件价值时不再把综合选题静默算成 0 分<br>`test/social-card-storyboard-p0.test.mjs` · 步骤块兼容字符串 items，避免只渲染序号而丢失步骤正文 | — |
| de51b98e | fix: make default scoring categories deterministic | 行为 | `test/history-current.test.mjs` · 旧账号的支柱别名按固定默认分类映射，重复方向不重复计入 | 旧内容支柱别名映射与去重，未遍历所有账号配置 |
| 905962a8 | fix: keep streaming chat scroll style in source | 静态 | `test/editorial-layout.test.mjs` · 流式对话在布局完成后补滚外层与思考过程内层，避免底部内容被截住 | 仅源码断言 |
| 151e09a8 | fix: track article feature modules | 行为 | `test/route-modules.test.mjs` · all server route modules link through ESM with valid named exports<br>`test/history-build-outputs.test.mjs` · 生产构建校验在隔离副本发现缺失的文章功能模块 | 实跑隔离构建检测缺失模块，另在清单脚本核对 Git 索引。以临时索引移除 article-pipeline.mjs 验证会被拦截。 |
| 5885671d | fix: sync generated styles bundle | 行为 | `test/history-build-outputs.test.mjs` · 样式构建器在隔离副本生成六个分片并保留历史关键规则 | 隔离运行真实样式构建器，逐字比较六个生成分片与各自源文件按既定顺序拼接的内容。 |
| 14bd94da | fix: stabilize conversation scrolling | 静态 | `test/editorial-layout.test.mjs` · 流式对话在布局完成后补滚外层与思考过程内层，避免底部内容被截住 | — |
| 1bdd08d0 | fix: close social card layout audit font contract | 行为 | `test/social-card-p2.test.mjs` · 正文 *-body 字号问题只记录 warning 不阻断布局审计 | 浏览器内字号警告的门禁行为 |
| 74ed3df0 | fix: isolate invalid social card planner operations | 行为 | `test/social-card-content-planner-phase3.test.mjs` · 列表补充块禁止使用数组 content，坏操作可被单独隔离<br>`test/social-card-content-planner-phase3.test.mjs` · Schema 坏操作不会拖掉同批合法操作 | — |
| 08eff907 | fix: add event social card entry and layout safeguards | 行为 | `test/route-modules.test.mjs` · 事件热榜加入事件图文时写入事件图文输出模式 | 事件图文入口，未验全部布局保护 |
| abd1c399 | fix(social-card): use browser audit for layout decisions | 行为 | `test/social-card-reflow-phase2.test.mjs` · 高度建议模式不会因静态高度高估提前拆页，浏览器可接管最终裁决<br>`test/social-card-reflow-phase2.test.mjs` · 高度建议模式仍遵守块数量等模板结构硬上限 | — |
| 53e00818 | fix(social-card): 统一补充文案生成与封面阴影对比 | 行为 | `test/social-card-component-operation-phase3.test.mjs` · 阶段 3 add_component 契约不要求 AI 返回 slot_id，但必须返回展示 block | 补充组件结构，未核封面阴影 |
| fcf180b0 | fix(social-card): 压缩内容计划上下文 | 间接 | `test/social-card-content-planner-phase3.test.mjs` · 内容计划提示只暴露目标页候选，不暴露跨角色全局事实组件 | 目标页上下文范围，缺字节或令牌预算断言 |
| e3a7369b | fix(social-card): 统一内容页自适应高度 | 行为 | `test/social-card-p2.test.mjs` · 补充仍不足时内容框按内容高度收缩并垂直居中 | — |
| 1b505f19 | refactor(social-card): 按阶段编排布局修复流程 | 间接 | `test/social-card-dynamic-fill-audit-phase5.test.mjs` · 阶段 5 动态填充审计以最终布局利用率覆盖估算达标结果 | 跟踪动态填充，未逐阶段断言修复顺序 |
| 5441bf50 | fix(social-card): 内容页统一启用自适应容器 | 行为 | `test/social-card-p2.test.mjs` · 内容页默认自适应容器可承接纯 underfilled 软门禁 | — |
| e7a720a1 | fix(social-card): 将稀疏内容页纳入软门禁 | 行为 | `test/social-card-p2.test.mjs` · 只有 underfilled 的页面启用内容自适应后按软门禁通过 | — |
| cda4cb92 | fix(social-card): 完善组件装箱与布局修复链路 | 行为 | `test/social-card-content-components-phase1.test.mjs` · 阶段 3 拆页后的补充装箱按整体利用率评分，跳过会把页面推溢出的局部候选<br>`test/social-card-content-components-phase1.test.mjs` · 阶段 2 组件装箱逐个尝试候选，不因首个长事实失败而阻塞后续候选 | — |
| fcd938c0 | fix(skill): 编辑会推进顺序补入实践环节 confirmed_experiences（选填但必须问） (#32) | 静态 | `test/history-packaging.test.mjs` · 编辑会技能在推进顺序中要求先询问实践依赖，并区分证据与非亲测两条路径 | 核对当前编辑会技能的提问与两条分支，未运行真实模型对话 |
| 160f55e2 | fix(repo-discovery): 查询组严格按内容支柱分配，去掉硬编码 AI 方向倾向 (#37) | 未确认 | — | 待补按内容支柱分配仓库查询组 |
| 55bea730 | fix(public): 修复主脚本引入版本号问题 | 间接 | `test/workbench-ux-polish.test.mjs` · 静态样式版本在页面、运行时和构建脚本间一致 | 检查样式版本，不覆盖旧主脚本引用错误 |
| bce231ed | fix: 能力路由配置容错与多处界面布局精简 | 行为 | `test/history-current.test.mjs` · 能力路由 JSON 损坏时告警并保留原件，未知版本仍拒绝读取 | 损坏配置回退、原件保留和版本拒读，界面布局待验 |
| dc768cdc | fix: 前端可访问性与交互修复、CSS 清理、模型调用详情留档展示 | 行为 | `test/model-call-audit.test.mjs` · 统一日志查询的模型分支返回调用详情字段<br>`test/model-call-audit.test.mjs` · model_calls 保留最近 2000 条，超出后旧行被清理 | 日志留档与清理，不含全部无障碍交互 |
| 89ff512e | fix: 修复自主写作工具调用链路并接通对话 thinking 流 | 间接 | `test/gateway-deepseek-compat.test.mjs` · 流式 streamComplete 逐段透传 thinking 并累计返回 reasoning | 可观测思考流，未贯通自主写作入口 |
| 7add3835 | fix: add collection-source consumer tab and align capability/tool summary counts | 静态 | `test/skill-config-ui.test.mjs` · 能力编排台明确展示完整口径、全部消费者数量和采集能力标记 | 消费者总数和采集标识 |
| ba3b0eda | fix: align consumer count badges and summary with the rendered consumer list | 静态 | `test/skill-config-ui.test.mjs` · 能力编排台明确展示完整口径、全部消费者数量和采集能力标记 | — |
| ed97826f | fix: make capability consumer baseline committable and env-independent | 静态 | `test/consumer-capability-snapshot.test.mjs` · 消费者—能力—实现基线与仓库现状保持同步 | 仓库基线比对，未跨机器重跑 |
| 75155fbc | Revert "fix: include writer sub-skill in review stage prompt" | 未确认 | — | 回退 3bf5a527，旧提示要求不可直接当作现行断言 |
| 84c4f919 | Revert "fix: stop stage models from requesting skill documents" | 未确认 | — | 回退 b9718185，旧提示要求不可直接当作现行断言 |
| b9718185 | fix: stop stage models from requesting skill documents | 未确认 | — | 已由 84c4f919 撤销 |
| 3bf5a527 | fix: include writer sub-skill in review stage prompt | 未确认 | — | 已由 75155fbc 撤销 |
| 182803a5 | fix: repair source testing and calendar display | 行为 | `test/subscriptions.test.mjs` · X 订阅测试同时兼容表单用户名和列表中的已保存路由 | 订阅路由兼容，日历省略样式仅有静态检查 |
| 54ebe43c | fix: stabilize editorial and media workflows | 行为 | `test/article-image-generate.test.mjs` · concurrent article image generation uses isolated screenshot directories | 并发配图的目录隔离 |
| 38039327 | fix(editor): 保存时 title 以正文 H1 为准并同步标题输入框 | 行为 | `test/editor-document-identity.test.mjs` · 异步保存取首个正文 H1 回填标题框，缺少 H1 时保留输入标题 | 实际触发异步保存，核对首个正文 H1、无 H1 回退、标题框与提交内容 |
| d5b7a9ac | fix(pipeline): 文档 title 字段统一以正文 H1 为准 | 行为 | `test/article-pipeline.test.mjs` · 最终标题锁定只替换唯一 H1，不改正文结构<br>`test/history-preview-cover.test.mjs` · 编辑器重存终稿时用正文一级标题替换旧标题，封面设计收到同一标题与首段 | 验证编辑器重存时的正文、H1 和提交元数据，以及封面读取保存结果。模型批量成稿仍沿用已有流水线测试。 |
| d64cbba3 | fix(cover): 封面标题取正文 H1 而非文档 title 字段 | 行为 | `test/history-preview-cover.test.mjs` · 编辑器重存终稿时用正文一级标题替换旧标题，封面设计收到同一标题与首段<br>`test/history-preview-cover.test.mjs` · 未重存旧终稿的标题字段与正文不一致时，封面取正文一级标题<br>`test/history-preview-cover.test.mjs` · 封面原题忽略 Markdown 围栏中的示例标题，未闭合的代码不能伪装成正文<br>`test/typeset-gate.test.mjs` · 交付检查与封面设计共用旧终稿的正文标题，只有旧字段匹配时提示更新 | 对比编辑器重存稿和未重存旧稿的一级标题，另测普通稿与早报无一级标题时保留文稿标题。捕获真实封面任务的首次设计请求，文稿服务与模型使用替身，未生成图片。 同时核对编辑器和封面跳过代码块内的示例标题。 |
| 2e22c905 | fix(cover): 封面标题保真校验——断行拼接必须与文章原题一致 | 行为 | `test/cover-title-lines.test.mjs` · 标题断行把标点处的断点限制在每行字数上限内<br>`test/history-images.test.mjs` · 封面规格和可见标题都允许换行，拒绝删字或把原题中的数字改掉 | 同时核对规格校验与生成 HTML 的可见标题，未截图 |
| a81daf97 | docs: 审查报告 73 项全部处理完毕，补第九轮修复记录 | 未确认 | — | 审查记录更新，需按原报告逐项确认 |
| 05f8bc22 | fix(frontend): 审查收尾——KV 删除提示、skills 焦点恢复、iframe sandbox 收紧、表单校验 | 行为 | `test/history-ui-recovery.test.mjs` · 产物柜只响应本视图点击，预览失败可打开原件，关窗清空并能预览下一份 | 直接验证产物柜的视图范围守卫，其他页面相同 data-artifact 不得打开预览。未覆盖同提交的焦点、KV 提醒、主题和批次表单。 |
| 1beec3de | fix(editor): 标题同步不再覆盖差异化 H1，字数目标默认统一 1500 | 行为 | `test/editor-document-identity.test.mjs` · 标题输入只联动未独立修改的 H1，保存期间的后续改动保留并自动补存<br>`test/editor-document-identity.test.mjs` · 编辑草稿时字数分母与目标标签一致，默认 1500 字而非终稿上限<br>`test/article-pipeline.test.mjs` · 最终标题锁定只替换唯一 H1，不改正文结构 | 标题联动、手改 H1 保护、保存中再编辑自动补存，并核对草稿默认字数分母与目标标签 |
| e65ccaf1 | docs: 审查报告状态总览更新（已修 62 项）与第八轮修复记录 | 未确认 | — | 审查记录更新，需按原报告逐项确认 |
| 9cc46edf | fix(preview): 恢复「生成文章封面图」按钮启用门控 | 行为 | `test/history-preview-cover.test.mjs` · 排版入口按当前终稿启用封面，切换已成稿候选后正确交接到封面页<br>`test/history-preview-cover.test.mjs` · 排版页由终稿切到草稿清空前文预览并关闭交付入口，切回终稿可恢复<br>`test/history-preview-cover.test.mjs` · 只有早报终稿时预览、图位和封面沿用批次身份，不借用文章候选<br>`test/history-preview-cover.test.mjs` · 早报概览在同批普通稿已选中时仍能打开本期排版和封面，切回普通稿仍有效 | 真实预览模块按终稿决定封面与排版入口，核对空稿、单终稿、切换已成稿文章后的候选交接，以及终稿和草稿往返时的门禁。 |
| ea29f590 | docs: 审查报告状态总览更新（已修 58 项）与第七轮修复记录 | 未确认 | — | 审查记录更新，需按原报告逐项确认 |
| 3630df12 | docs: 审查报告状态总览更新（已修 50 项）与第五轮修复记录 | 未确认 | — | 审查记录更新，需按原报告逐项确认 |
| 9664fe73 | docs: 审查报告状态总览更新（已修 46 项）与第四轮修复记录 | 未确认 | — | 审查记录更新，需按原报告逐项确认 |
| c60c27f0 | fix(frontend): 中严重度高性价比项与低严重度实质 bug 修复 | 未确认 | — | 多处交互问题，未定位可逐项复现的用例 |
| 5106186f | docs: 审查报告更新事项状态总览与三轮修复记录 | 未确认 | — | 审查记录更新，需按原报告逐项确认 |
| 924a0f3d | fix(frontend): 高危收尾与一致性修复——确认对话框补全、iframe 预览兜底、静默吞错与去重 | 行为 | `test/editorial-layout.test.mjs` · 文章候选下拉保留编号、状态与标题，并在未保存时确认切换<br>`test/history-ui-recovery.test.mjs` · 产物柜只响应本视图点击，预览失败可打开原件，关窗清空并能预览下一份<br>`test/history-preview-cover.test.mjs` · 封面状态未返回前不能绕过覆盖确认，取消重生成不发起任务 | 实测产物预览错误、原件回退、关窗与重开。封面状态未返回前禁止覆盖，取消确认不提交生成。 |
| a2c7ff4a | fix(frontend): 审查优先项修复——数据安全、请求/toast/轮询基础设施、样式系统与一致性收口 | 行为 | `test/editor-autosave.test.mjs` · 未保存内容在关闭页面前触发浏览器保护<br>`test/history-ui-recovery.test.mjs` · 取消等待中或请求中的轮询都立即结束，迟到的失败不会恢复轮询<br>`test/history-ui-recovery.test.mjs` · 轮询先等上次完成再退避，超时与正常结束有独立回执<br>`test/history-ui-recovery.test.mjs` · 请求保留结构化错误，网关错误摘要有上限，空响应不解析成 JSON | 验证公共 HTTP 错误解析、204、轮询退避、超时、取消及迟到回执。原提交还含多项独立交互和样式。 |
| d0763d56 | feat(theme): AI 生成封面主题（target 参数化 cover）+ 封面生成器修复 | 未确认 | — | 原封面主题生成链路已更换 |
| f5b56547 | fix(cover): 封面页取元素补 # 前缀（$ 是 querySelector，不是 getElementById） | 行为 | `test/history-preview-cover.test.mjs` · 封面页重复挂载后切换文章，生成失败可重试且只轮询当前文章并展示下载链接<br>`test/history-preview-cover.test.mjs` · 封面页在已有封面的终稿和只有草稿的选题间切换时同步下载和生成门禁<br>`test/history-preview-cover.test.mjs` · 迟到的封面请求不能替换新候选的封面、下载和设计入口 | 按页面实际 ID 挂载封面模块，检查选择器、候选切换、迟到的封面请求、生成失败重试和下载地址。请求和定时器使用替身。 |
| 71e1815b | docs(changelog): 补录图文生成按钮修复条目 | 未确认 | — | 仅补录变更日志，见 964e2b5b |
| 964e2b5b | fix(social-card): 图文生成按钮进度按候选追踪，不再跨候选串台 | 间接 | `test/social-card-p2.test.mjs` · 图文生成任务结束后按故事板门禁恢复生成按钮 | 按钮恢复，未核跨候选进度隔离 |
| 4e3e6c7f | fix(editorial): 编辑会粘贴链接逐条抓取入 candidate_sources 并注入事实基座 | 行为 | `test/candidate-sources.test.mjs` · urlOverrides 多链接逐个抓取并落 candidate_sources，单条失败不影响其余<br>`test/candidate-sources.test.mjs` · composite 候选的补充链接同样入库并可被事实基座读回 | — |
| 7aa0c2f6 | fix(typeset): 结构保真检查对含引号的标题转义比对，避免误报未保留标题 (#22) | 行为 | `test/typeset-pipeline.test.mjs` · 结构保真检查对含 HTML 特殊字符（引号）的标题不误判 | — |
| 94e4ac04 | fix(jobs): 并发入队后执行参数丢失，成稿/图文 getCandidate(undefined) 报 SQLite 绑定错误 (#19) | 行为 | `test/ai-job-concurrency.test.mjs` · 启动任务时把 candidateId/documentKind/focus 等执行参数传给 run（回归：并发重构丢参） | — |
| e8512680 | fix(gateway): 推理强度顶层下发生效、流式 usage 显式统计、空内容回落无思考重试、记录 reasoning_tokens (#18) | 行为 | `test/gateway-thinking-policy.test.mjs` · rawComplete 按 thinking 状态下发 thinking 参数，推理强度同时顶层与内嵌发送 | 仅核推理参数 |
| b5fceb1c | fix(tagging): 单批模型调用失败不再拖垮整批，空内容报错补充诊断 | 行为 | `test/tagging-retry.test.mjs` · 单条热点反复打标失败时跳过并记录，不拖垮整批<br>`test/tagging-retry.test.mjs` · 打标调用抛错（如空内容/超时）时翻转 thinking 重试，仍失败则跳过该批不拖垮整批 | — |
| 12bfb6cd | fix(tagging): 打标失败开启 thinking 后，拆分重试保持开启不再回落关闭 | 行为 | `test/tagging-retry.test.mjs` · 打标 JSON 截断时标记 invalid_output 并自动拆分重试 | 断言四次调用中三次沿用开启的 thinking，含两次拆分调用 |
| edb53b19 | fix(themes): 全量图文主题对比度修复——加深浅强调色、眉题改 muted、brutalist 眉题恢复可见 | 未确认 | — | 旧内置主题对比度矩阵未找到现行测试 |
| 364bfdb6 | fix(themes): brutalist 眉题由 1:1 不可见改为正文色，新增全量主题对比度审计脚本 | 未确认 | — | 历史 brutalist 配方未找到现行断言 |
| 8957a43e | fix(themes): 修复代码块黑字黑底对比度，crimson 列表改白字红底 | 未确认 | — | 历史 crimson 配方和代码块组合待核 |
| d5c2644d | fix(scripts): 修正 PowerShell 脚本中的字符串引用错误 (#15) | 静态 | `test/history-packaging.test.mjs` · Windows 引导脚本给 Node 传递双引号包围的版本表达式，返回正确主版本 | 核对脚本引号并用 Node 执行取出的表达式，未运行 Windows PowerShell |
| e316d820 | fix(article): 修复编辑室未决问题假性卡死与成稿链推荐配置失配 | 行为 | `test/open-questions.test.mjs` · open_questions 无问题表述归一为空串<br>`test/open-questions.test.mjs` · open_questions 真实问题不误伤 | 未决问题清洗 |
| 8a6216f0 | fix(tagging): 模型回显输入时自动开启 thinking 重试 | 行为 | `test/tagging-retry.test.mjs` · 模型回显输入（0 条有效标注）时自动开启 thinking 重试 | — |
| 568923ae | fix(ui): 阶段技能下拉展示全部可用技能，默认技能不再隐藏 | 行为 | `test/history-current.test.mjs` · 阶段技能列表保留工作区默认项和第三方项，不可用项显示原因且禁用 | 模拟技能列表接口，核实默认项、第三方项与禁用原因 |
| 9b8375af | fix(social-card): 修复封面标题 AI 断行未生效并补充诊断 | 未确认 | — | 未找到旧 AI 封面语义断行的针对性测试 |
| b6b0fc75 | feat(social-card): 布局修复穷尽后的失败信息带明细与故事板编辑指引 | 行为 | `test/social-card-p2.test.mjs` · 布局审计轮次穷尽的失败信息带逐页明细与故事板编辑指引 | — |
| 438cbaf8 | fix(social-card): 加强舒展排版强档，确定性兜底稀疏页 underfilled | 行为 | `test/social-card-p2.test.mjs` · underfilled density adjustment uses bounded relaxed and expanded tiers | — |
| a740b49c | fix(themes): grid 纹理不再把 .page 背景冲成透明 | 未确认 | — | 旧 grid 配方未找到现行断言 |
| 09a76c76 | fix(themes): 表面配方的页面底色统一消费 page token | 未确认 | — | 旧页面底色配方已变 |
| ddf8730c | fix(themes): 图文编辑器隐藏无实际作用的 background 字段 | 未确认 | — | 旧主题编辑器字段已变 |
| 47bc1bd3 | fix(themes): 图文主题编辑器区分外围背景与图文页背景 | 未确认 | — | 旧主题编辑器字段已变 |
| 43b65c51 | fix(themes): 强调色块封面标题的对比度门禁给出提示并随配方联动文字颜色 | 未确认 | — | 封面强调色配方联动未找到针对性测试 |
| 3de26391 | fix(themes): editorial-split 骨架服从管线单列决策 | 未确认 | — | 旧 editorial-split 骨架未找到现行断言 |
| 6b62b854 | fix(social-cards): 三块构图回归单列并限定列表双列网格只在单列页面生效，四块及以上同级块才使用等宽双列 | 行为 | `test/social-card-p2.test.mjs` · 三个内容块回归单列避免半栏破碎构图，四个及以上同级块才使用等宽双列<br>`test/social-card-p2.test.mjs` · 块内列表的双列网格只在单列页面启用，避免与分列页面嵌套出四列 | — |
| 3e8f5908 | feat(themes): 主题视觉增强与审查修复——组件级可配置、封面标题/骨架/节奏/封面承载配方、骨架全页型、文章代码对比度与封面承载加固 | 未确认 | — | 主题骨架和编译器已变，旧组件测试已移除 |
| bb8030e1 | fix social card theme and density auditing | 行为 | `test/social-card-p2.test.mjs` · underfilled density adjustment uses bounded relaxed and expanded tiers | 稀疏密度档位 |
| 9805ae63 | AI主题bug修复 | 行为 | `test/social-card-p2.test.mjs` · 纯 underfilled 页面启用有界舒展排版，结构或溢出问题不启用<br>`test/social-card-p2.test.mjs` · 性能小数不会被误判成编号步骤 | 密度保护与编号判定，未覆盖旧主题编辑器 |
| 47cb18d9 | fix(gateway): 请求超时不再误报「未返回文本内容」，默认超时提升至 5 分钟适配推理模型长输出 | 行为 | `test/gateway-timeout-error.test.mjs` · request timeout surfaces a clear timeout error instead of a misleading empty-content error | — |
| 989f347d | fix(setup): RSSHub 依赖安装改用 --legacy-peer-deps 修复 eslint peer 冲突，克隆未完成依赖时可续装 | 静态 | `test/setup.test.mjs` · RSSHub 缺失时安装向导提供 GitHub 浅克隆并安装依赖 | 限于安装命令与参数 |
| b13739a3 | fix(social-card): 文案阶段公众号渠道提示词补齐话题标签要求，交付校验增加标签门禁 | 静态 | `test/social-card-p2.test.mjs` · copy stage requires topic tags on both channels and delivery validation flags missing tags | — |
| c48f279c | docs(xiaohongshu-skill): 配套文案规则明确纯文本输出；修正公众号话题标签口径 | 间接 | `test/social-card-p2.test.mjs` · copy stage requires topic tags on both channels and delivery validation flags missing tags | 提示词有标签约束，未覆盖文档说明 |
| 362af153 | fix: 成稿来源缓存校验与质量门禁输入对齐 | 行为 | `test/article-pipeline.test.mjs` · 来源缓存与热点 URL 不一致时给出拦截信息<br>`test/article-pipeline.test.mjs` · 事实基座全部事实性主张未核实时给出拦截信息 | — |
| e1556297 | fix: 归档模式隐藏采集/打标研判/执行日志区 | 未确认 | — | 归档抽屉的区域显隐待核 |
| afb077bb | fix: dashboard 切换批次后刷新概览数据 | 行为 | `test/history-workbench.test.mjs` · 创作中心切换早报和普通记录会刷新总览及选中项，全部记录和日历不显示切换菜单 | 视图真实加载，主路由通过桩核对跳转目标 |
| 6190ac41 | fix: models.js 填充 model-provider 下拉框 + 修正 testModel ID | 未确认 | — | 旧模型选择器的 DOM 标识与选项待核 |
| 2aecc7cc | fix: 补全 preview.js 渲染函数 | 行为 | `test/history-preview-cover.test.mjs` · 排版预览在缺少产物、交付完成和缺图时同步切换手机预览、门禁与复制权限<br>`test/history-preview-cover.test.mjs` · 排版页由终稿切到草稿清空前文预览并关闭交付入口，切回终稿可恢复<br>`test/history-preview-cover.test.mjs` · 迟到的配图请求不能覆盖新候选的图位和复制门禁<br>`test/history-preview-cover.test.mjs` · 配图文件读取期间切换选题，旧文件不得写入新候选的同名图位<br>`test/history-preview-cover.test.mjs` · 导出中途换稿不能把前一篇的 HTML 和新候选配图拼成同一份 Word<br>`test/history-preview-cover.test.mjs` · 排版按批次和完整候选目录找文件，排除编号前缀相同和已登记给另一篇的 HTML | 调用预览模块核对产物归属、手机预览地址、门禁清单与复制权限，另测配图请求迟到和读文件时切换候选。使用隔离 DOM，未实测浏览器导航和像素。 导出 Word 期间切换文章要明确终止，不能混用图文。 |
| 83f9b3ba | fix: 编辑器 TDZ 问题 — 变量名 document 与全局 API 冲突 | 行为 | `test/editor-document-identity.test.mjs` · 编辑器从候选切换事件进入旧稿和空稿，加载与保存都能访问页面元素 | 编辑器通过候选切换事件加载旧稿与空稿并提交修改，未覆盖编辑会的独立页面 |
| fa07fc94 | fix: 恢复 loadCalendar 函数（文件重建时丢失） | 行为 | `test/history-workbench.test.mjs` · 月历在 UTC 已跨年时仍加载本地月份，网格和时间线均按批次日分组并支持跨年翻页 | 核对现行视图或路由，对应当时症状 |
| 1a18e805 | fix: 移除健康条代码（多次重建文件后引号问题无法修复） | 未确认 | — | 历史健康条已改版 |
| 195ff25c | fix: 订阅表单 reset 增加 null 检查 | 行为 | `test/history-logs-subscriptions.test.mjs` · 订阅表单异步提交失败保留输入，重试成功后只重置一次并刷新来源和类型 | 提交事件结束且 currentTarget 为空后，异步成功只重置一次，失败保留输入和筛选 |
| 73976ebf | fix: providerOptions 移到 app-core.js 避免未定义 | 间接 | `test/history-current.test.mjs` · 模型选择器区分同名模型的供应商，保留选中项并过滤停用项 | 现行模型选择器可直接调用，未复现旧首屏模块初始化顺序 |
| 70c686be | fix: 产物柜点击仍走 /api/artifacts/ | 行为 | `test/history-ui-recovery.test.mjs` · 产物柜只响应本视图点击，预览失败可打开原件，关窗清空并能预览下一份 | 通过产物柜点击核对新规范的预览与原件地址，按现有接口分别取 preview 和 content。 |
| 0449eab1 | fix: 文章编辑器草稿/终稿历史数据兼容 | 行为 | `test/editor-document-identity.test.mjs` · 旧锁定状态、简报标记和已有文档均可进入编辑，草稿终稿分开且未锁定空候选禁写<br>`test/history-current.test.mjs` · 历史草稿按当前候选回退，日期中的数字与另一候选的较新产物不能串稿 | 检查旧锁定标记、已存文稿、未锁定禁写以及草稿和终稿标题与状态，不涉及完整成稿链 |
| 95c29bdb | fix: 恢复丢失的 /api/candidates/:id/similar 接口 | 行为 | `test/history-current.test.mjs` · 候选相似文章与相似图文接口分别读取指定的数字候选编号 | 验证文章与图文相似接口的路由和参数，不涉及相似度算法 |
| 7c53c487 | fix: 文章编辑器草稿加载问题 | 行为 | `test/history-current.test.mjs` · 历史草稿按当前候选回退，日期中的数字与另一候选的较新产物不能串稿<br>`test/history-current.test.mjs` · 旧版本留下的跨批次草稿关联不能被读取为当前候选正文<br>`test/history-current.test.mjs` · 同日其他批次的候选不能写入当前批次的草稿<br>`test/history-current.test.mjs` · 正确归属下确无文稿与候选不符可区分，普通保存登记候选编号<br>`test/history-current.test.mjs` · 正确路径已登记给另一候选时，不回退读取也不覆盖冲突的初稿<br>`test/editor-document-identity.test.mjs` · 切换文章时禁止保存旧正文，普通 404 保留原文，点击重试只重新加载<br>`test/editor-document-identity.test.mjs` · 仅已核实无正文的 404 开启新稿，自动保存到正确候选<br>`test/editor-document-identity.test.mjs` · 切换终稿失败后禁写，迟到的旧加载错误不覆盖新的成功结果<br>`test/editor-document-identity.test.mjs` · 旧保存回执不能打断新文稿加载或把新稿标记为已保存<br>`test/editor-document-identity.test.mjs` · 自动保存到期前跨批次切换，即使候选编号相同也不写入<br>`test/editor-document-identity.test.mjs` · 迟到的候选列表和正文都不能覆盖后来打开的文稿<br>`test/editor-document-identity.test.mjs` · 接口成功但文稿归属不匹配时仍保留原文并锁定保存 | 批次、候选、稿型、临时稿和迟到请求。视图用模拟 DOM 和 HTTP 响应验证 |
| af413af2 | fix: 日历点击打开文档而非产物 | 行为 | `test/history-workbench.test.mjs` · 点击月历文章打开文档正文，图文则打开产物预览并保留原件链接 | 核对现行视图或路由，对应当时症状 |
| d1c98473 | fix: 日历网格列宽不一致问题 | 静态 | `test/history-workbench.test.mjs` · 月历表头和周行定义七个等宽列，长标题可收缩且不撑开日期格 | 验证 CSS 契约，未量取浏览器像素 |
| d6a1ed82 | fix: 日历日期范围改用本地日期，非 UTC | 行为 | `test/history-workbench.test.mjs` · 文章周筛选按本地批次日期跨年，ISO 第 53 周和次年第 1 周首尾都不串周<br>`test/history-workbench.test.mjs` · 月历在 UTC 已跨年时仍加载本地月份，网格和时间线均按批次日分组并支持跨年翻页 | 核对现行视图或路由，对应当时症状 |
| 0733f529 | fix: 日历周数改用 ISO 8601 计算 | 间接 | `test/history-workbench.test.mjs` · 文章周筛选按本地批次日期跨年，ISO 第 53 周和次年第 1 周首尾都不串周 | 原前端 ISO 算法已撤，现验证跨年周接口 |
| ddc428d7 | feat: 人工补热点功能 + 修复预存测试 | 未确认 | — | 预存测试修订，原手动补热点入口已改版 |
| 7cb55c3b | fix: 移除残留的旧 per-source 健康点阵代码 | 行为 | `test/history-workbench.test.mjs` · 订阅台账独立绘制一组健康点阵，按状态限量且筛选后不重复、不计暂停源 | 核对现行视图或路由，对应当时症状 |
| ed0cdc7b | fix: 移除重复 } 导致 renderSubscriptions 提前闭合 | 行为 | `test/history-workbench.test.mjs` · 订阅台账独立绘制一组健康点阵，按状态限量且筛选后不重复、不计暂停源 | 核对现行视图或路由，对应当时症状 |
| 08067624 | fix: 移除重复的 health-dots 代码块（替换边界错误残留） | 行为 | `test/history-workbench.test.mjs` · 订阅台账独立绘制一组健康点阵，按状态限量且筛选后不重复、不计暂停源 | 核对现行视图或路由，对应当时症状 |
| 098720a4 | fix: 固定50个竖椭圆，按比例精确采样 | 间接 | `test/history-logs-subscriptions.test.mjs` · 健康点阵对每种状态分别限量，49、50、51 和极不均衡分布不稀释少数状态 | 525a1d02 后每种状态分别限量，已测混合和偏斜分布，未复验旧规则的全局固定 50 个 |
| 412335b9 | fix: 统一按比例采样（最多50个竖椭圆） | 间接 | `test/history-logs-subscriptions.test.mjs` · 健康点阵对每种状态分别限量，49、50、51 和极不均衡分布不稀释少数状态 | 525a1d02 后每种状态分别限量，已测 49、50、51 边界，旧版全局按比例抽样未复验 |
| 05b300b2 | fix: source-register-summary margin-bottom 归零 | 静态 | `test/history-workbench.test.mjs` · 健康点阵紧随无底部外边距的订阅概览独立排布，列表行保留三种状态色条 | 验证样式选择器与布局声明 |
| 47477159 | fix: 健康点阵移出 source-register-summary，独立容器显示 | 行为 | `test/history-workbench.test.mjs` · 订阅台账独立绘制一组健康点阵，按状态限量且筛选后不重复、不计暂停源<br>`test/history-workbench.test.mjs` · 健康点阵紧随无底部外边距的订阅概览独立排布，列表行保留三种状态色条 | 核对现行视图或路由，对应当时症状 |
| 46f4b8b5 | fix: health-dots 跨列显示（grid-column:1/-1） | 未确认 | — | 旧订阅健康点阵与布局，待按现行订阅页复验 |
| ddfd449f | fix: 侧边色条 + 顶部点阵展示每个订阅源状态 | 行为 | `test/history-workbench.test.mjs` · 订阅台账独立绘制一组健康点阵，按状态限量且筛选后不重复、不计暂停源<br>`test/history-workbench.test.mjs` · 健康点阵紧随无底部外边距的订阅概览独立排布，列表行保留三种状态色条 | 核对现行视图或路由，对应当时症状 |
| 73bbccec | fix: 健康条变量名重复声明 | 行为 | `test/history-logs-subscriptions.test.mjs` · 连续进入订阅页时状态由失败到暂停再恢复，点阵、列表和概览同步且不重复<br>`test/history-logs-subscriptions.test.mjs` · 订阅表单异步提交失败保留输入，重试成功后只重置一次并刷新来源和类型 | 实际加载订阅模块，重复进入及刷新仅生成一个状态集合，提交操作不重复绑定 |
| 17385923 | feat: 订阅源台账健康状态条（ESM 版，DOM API 避免引号问题） | 行为 | `test/history-logs-subscriptions.test.mjs` · 连续进入订阅页时状态由失败到暂停再恢复，点阵、列表和概览同步且不重复<br>`test/history-logs-subscriptions.test.mjs` · 健康点阵对每种状态分别限量，49、50、51 和极不均衡分布不稀释少数状态 | 现行订阅页验证失败、暂停、恢复后的汇总、点阵与列表一致，未复验旧版百分比条的视觉宽度 |
| e30952ff | fix: init 后立即根据当前视图设置 batch-switcher 显隐 | 未确认 | — | 旧批次切换器的初始显隐和闪屏未核实 |
| c465af1f | fix: batch-switcher 显示时用 display:block 覆盖 CSS defaul | 未确认 | — | 旧批次切换器的初始显隐和闪屏未核实 |
| f98aae85 | fix: batch-switcher 默认 CSS 隐藏避免刷新时闪现 | 未确认 | — | 标题与实际归档抽屉改动不符，未把当前隐藏样式算作覆盖 |
| 8ba5ef31 | fix: 恢复 batch-switcher 显隐控制（之前被误删） | 未确认 | — | 旧批次切换器的页面状态与高亮待核 |
| 7147270c | fix: batch-switcher 在 dashboard/batches 页面正确隐藏 | 静态 | `test/history-workbench.test.mjs` · 旧顶栏选择器在基础样式中始终隐藏，初始页面不显示记录工作区 | 旧选择器已停用，验证初始隐藏契约 |
| 496322e5 | fix: batch-switcher 切换高亮对应批次行 | 未确认 | — | 旧批次切换器的页面状态与高亮待核 |
| 7a1558ef | fix: 回退视图委托旧 go() 处理导航和数据加载 | 未确认 | — | 旧版 ESM 与全局回退入口已变，缺原触发测试 |
| ab136d33 | fix: 旧系统回退视图先加载按需模块 | 未确认 | — | 旧版 ESM 与全局回退入口已变，缺原触发测试 |
| cfb5340f | fix: preview 事件处理增加函数存在检查 + window 暴露 | 行为 | `test/history-preview-cover.test.mjs` · 预览重进只绑定一次，扫描失败后自动刷新且仍能手动刷新和响应排版完成<br>`test/history-preview-cover.test.mjs` · 排版入口按当前终稿启用封面，切换已成稿候选后正确交接到封面页 | 重进真实预览入口后执行扫描失败恢复、手动刷新、排版完成事件与封面跳转。验证当前事件绑定及单次请求，不要求恢复旧版全局函数。 |
| 33b3f8fc | fix: models.js DOM ID 错误 + preview 切回 ESM 测试 | 未确认 | — | 旧版 ESM 与全局回退入口已变，缺原触发测试 |
| 0467053c | fix: preview/models 暂用旧系统（ESM 数据加载异常） | 未确认 | — | 旧版 ESM 与全局回退入口已变，缺原触发测试 |
| f187efa6 | fix: go() ESM 失败时回退到旧系统函数 | 未确认 | — | 旧版 ESM 与全局回退入口已变，缺原触发测试 |
| cbde1760 | fix: dashboard/batches 回退到旧系统全局函数 | 未确认 | — | 旧版 ESM 全局状态桥接已变 |
| e79efded | fix: state 改为 var 确保 window.state 可用 | 未确认 | — | 旧版 ESM 全局状态桥接已变 |
| b6e4442b | fix: ESM state 指向全局 window.state | 未确认 | — | 旧版 ESM 全局状态桥接已变 |
| e8741dbd | fix: 从 app.js 重建 app-models-logs.js | 未确认 | — | 旧 app-models-logs.js 已改版，未定位原始构建输入 |
| 5cb62839 | fix: 从 committed app.min.js 重建 app-models-logs.js | 未确认 | — | 旧 app-models-logs.js 已改版，未定位原始构建输入 |
| 16e6ae99 | fix: 移除多余 } 导致语法错误 | 未确认 | — | 旧 app-models-logs.js 已改版，未定位原始构建输入 |
| 59699108 | revert: 移除选题池预选未入池提示（死代码） | 未确认 | — | 预选提示已由 59699108 移除 |
| 046390de | fix: 淘汰理由措辞改为预选未入池 | 未确认 | — | 预选提示已由 59699108 移除 |
| fb10a7a4 | fix: 日历分组改用 batch_date 而非 updated_at | 行为 | `test/history-workbench.test.mjs` · 月历在 UTC 已跨年时仍加载本地月份，网格和时间线均按批次日分组并支持跨年翻页 | 核对现行视图或路由，对应当时症状 |
| d0a948c9 | fix: /api/articles 和 /api/articles/stats 改用 batch_date 过滤 | 行为 | `test/history-workbench.test.mjs` · 文章周筛选按本地批次日期跨年，ISO 第 53 周和次年第 1 周首尾都不串周<br>`test/history-workbench.test.mjs` · 文章统计的本周、本月只计入相应批次，修改旧终稿不增加当期数量 | 周列表与本周本月统计用批次日，月列表和 byPeriod 仍按更新时间 |
| 562c2ada | fix: 日历过滤改用 batch_date 而非 updated_at | 行为 | `test/history-workbench.test.mjs` · 文章周筛选按本地批次日期跨年，ISO 第 53 周和次年第 1 周首尾都不串周 | 核对现行视图或路由，对应当时症状 |
| dd2c2440 | fix: ensureModule 支持依赖链加载 | 未确认 | — | 旧首屏和懒加载实现已变，未定位原始触发测试 |
| 7f308518 | refactor: 事件绑定使用懒解析包装器避免模块未定义 | 未确认 | — | 旧首屏和懒加载实现已变，未定位原始触发测试 |
| 748e3772 | fix: app-models-logs.js 放首屏（openNewBatch/createBatch 所在模块） | 未确认 | — | 旧首屏和懒加载实现已变，未定位原始触发测试 |
| 577e409d | fix: app-overview.js 放首屏避免 openNewBatch 未定义 | 未确认 | — | 旧首屏和懒加载实现已变，未定位原始触发测试 |
| 5219b37c | fix: 日历改为月度视图并修复模板字面量 | 行为 | `test/history-workbench.test.mjs` · 月历在 UTC 已跨年时仍加载本地月份，网格和时间线均按批次日分组并支持跨年翻页 | 核对现行视图或路由，对应当时症状 |
| b5d302f1 | fix: 修复 app-bind.js 模板字面量 \n 被写成换行符导致语法错误改为 document.getElementById 避免 $ 引用问题 | 未确认 | — | 旧日历模板与绑定脚本已变 |
