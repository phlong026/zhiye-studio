# 知页内容工作台当前流程契约

## 用户目标与范围

单人在本机订阅信息源，将素材转为选题，组合文本技能写作，编辑并导出多平台稿件。所有输入从[使用指南](../../creator/README.md)进入。仅制作草稿，不托管账号、不自动发布。

## 入口与实现

| 入口 | 实现位置 | 说明 |
| --- | --- | --- |
| macOS 与命令行 | [启动脚本](../../启动知页.command)、[npm scripts](../../package.json) | 复用已有服务或启动 `npm run studio` 对应的入口，默认端口 4367 |
| 浏览器 | [导航与资讯](../../creator/ui/app.mjs)、[创作与草稿](../../creator/ui/editor.mjs) | 本机服务接收任务后自动关闭对话框。刷新或关闭页面不影响生成，编辑稿件需主动保存 |
| HTTP 与定时刷新 | [服务](../../creator/server.mjs) | 仅绑定 127.0.0.1。校验 Host 与请求来源，POST 需带 `X-ZhiyeStudio: 1` 和 JSON。每分钟检查到期来源 |
| 后台生成 | [任务调度](../../creator/jobs.mjs) | 写稿和推荐可并行，每类最多运行一个任务，同类按提交顺序排队。服务需保持运行 |
| 数据 | [本地存储](../../creator/studio.mjs) | SQLite 保存订阅、素材及带版本号的选题、技能和草稿。旧版本写入会被拒绝 |

## 阶段与数据流

下表接口均以 `/api/` 为前缀。`health`、`state`、`feed`、`draft` 使用 GET，`jobs` 支持 GET 和 POST，其余使用 POST。

| 阶段 | 输入 | 输出与状态变化 | 实现位置 |
| --- | --- | --- | --- |
| 添加或管理订阅 | `source`、`subscription`、`configure` | 名称、地址、类型和周期入库。界面提供的密钥仅保留在进程内，状态仅返回可用性。改名会更新资讯显示名，取消订阅保留历史 | [数据层](../../creator/studio.mjs) |
| 采集与整理 | `refresh`、`item`、`feed`、`mark` | 自动或手动请求，按 URL 去重，同源改稿保留已读和收藏。手工正文独立保存。列表每次 30 条 | [采集](../../creator/sources.mjs) |
| 提交任务 | `POST jobs` | 在生成参数中指定 `kind` 为 `draft` 或 `ideas`，可附 UUID 格式的 `requestId`。校验并保存输入快照后返回 HTTP 202 | [路由](../../creator/server.mjs) |
| 查看与管理 | `GET jobs`、`GET state`、`job-cancel`、`job-retry` | 两个 GET 接口均返回 `jobs` 数组。`job-cancel` 取消或移除任务，`job-retry` 重试失败任务，两者均接收 `id` | [任务接口](../../creator/server.mjs) |
| 选择角度 | `ideas` 任务、`topic` | 用 1 至 12 条订阅资讯生成最多 3 条带引用的建议，在选题库展示。人工选中、编辑并保存时，`POST topic` 随选题提交 `ideaJobId` 和 `ideaKey`。手写选题可无素材 | [选题规则](../../creator/writing.mjs) |
| 组合与写作 | `skill`、`prompt`、`draft` 任务 | 校验平台、技能顺序和素材。草稿箱展示待处理的创作，完成后显示草稿，记录选题、引用与技能名。失败或取消不降级成提纲 | [写作](../../creator/writing.mjs) |
| 编辑与导出 | `draft`、`save`、`bundle` | 保存标题、正文、卡片及图卡配色、署名。按编辑区当前内容复制或下载。整组图卡使用本机服务内存打包 | [导出](../../creator/ui/exports.mjs)、[ZIP](../../server/platform/artifacts/zip-bundle.mjs) |

每个来源请求限时 20 秒，大小上限 2 MB。采集失败保留旧素材，原因显示在订阅管理，可单源重试。重复请求共用进行中的采集。来源、授权失效时丢弃其在途结果。同一来源一批素材在一个事务中写入。订阅内容不承诺全文覆盖，选题与草稿保留当时引用标题和链接，重新创作会按 ID 读取最新素材。

### 索引与恢复

打开库时按需创建三个索引。`item_saved_date` 与 `item_unread_date` 分别覆盖收藏和未读，`record_list` 按类型和更新时间索引记录与草稿摘要。三项计数在同一条 SQL 中读取。素材发布时间、草稿更新时间相同仍按 `rowid DESC` 排序，队列保持原顺序。全文检索继续按原有字段拼接后的子串匹配。首次升级需要额外磁盘和建索引时间。

回退先停服务、备份主库，切回原版后可保留索引，或在备份副本上依次执行 `DROP INDEX IF EXISTS item_saved_date`、`DROP INDEX IF EXISTS item_unread_date`、`DROP INDEX IF EXISTS record_list`，核对 `PRAGMA integrity_check`、计数和草稿内容后再替换。无需改写记录或删列。

### 任务状态与恢复

- SQLite `records` 表以 `kind=job` 保存提交时的输入快照，任务列表不返回快照。相同类型和 `requestId` 在任务或成稿仍存在时复用原记录。任务从 `queued` 转为 `running`，取消后丢弃迟到的结果。
- 写稿成功后，任务记录原子转为同一 ID 的 `draft`，从任务列表移至草稿箱。推荐完成后状态为 `ready`，只保留待采纳建议和关联引用。保存选题时校验素材 ID 及顺序，只移除已采纳的建议。最后一条被采纳后移除该任务。
- 同一库只允许一个服务调度。服务持有同目录的 `.jobs.lock` SQLite 文件锁，退出后系统自动释放。备份只需复制停止服务后的主数据库。
- 失败任务标记为 `failed`，可手动重试或移除。服务重启时，`queued` 任务继续执行，原 `running` 任务转为 `failed` 并注明中断，避免自动重复消耗额度。

## 入口间差异

- 浏览器提交后台任务。为兼容旧客户端，`POST /api/ideas` 和 `POST /api/compose` 的 `ai` 模式仍返回完整结果。`outline` 和 `import` 通过 `compose` 即时完成。
- 每次 Codex CLI 执行限时 120 秒，排队时间另计。选题只传来源名、标题和前 400 字。写作有 120,000 字符的输入限制。多项技能按顺序组合到一次模型请求中。命令使用临时目录、只读沙箱、标准输入和结构化输出，拒绝意外工具调用的结果。
- `outline` 在本地按固定模板列出问题和素材，每条摘录至多 2,000 字。它不向模型发送内容，不执行技能和脚本。
- `prompt` 返回所选内容和规则，用户自行交给 DSH 等助手。`import` 接收返回的 JSON，复用稿件字段校验，直接保存。外部助手的工具、联网及数据处理取决于该助手配置。
- 知页复用见字的采集插件和打包模块。上游桌面端、Agent 插件与原数据库保持独立，不会自动看到知页草稿。

## 产物与验证

- 默认数据库为 `data/creator/studio.sqlite`。服务停止后备份或恢复此文件。现有草稿出现版本冲突时，先复制本地修改再打开最新版。
- 草稿可导出 Markdown。公众号支持内联 HTML 复制。小红书支持 3 至 9 张 1080 × 1440 PNG，超出版面时需先缩短文字。ZIP 包含编号图卡和 `note.txt`，请求上限 12 MB。
- `npm run test:studio` 覆盖[后台任务与采纳](../../creator/tests/jobs.test.mjs)、[重复提交与重启恢复](../../creator/tests/recovery.test.mjs)、[其他工作台测试](../../creator/tests)、上游订阅插件和 ZIP 备份兼容性。真实平台密钥、模型与浏览器粘贴效果需单独验证。

## 变更触点

联动检查 [HTTP 路由](../../creator/server.mjs)、[UI 请求](../../creator/ui/app.mjs)、[数据校验](../../creator/studio.mjs)、[成稿结构](../../creator/skills/draft.schema.json)、[选题结构](../../creator/skills/topics.schema.json)、[X 写作规则](../../creator/skills/x-article/SKILL.md) 和 [使用指南](../../creator/README.md)。
