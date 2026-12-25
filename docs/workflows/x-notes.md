# 知页 X 笔记浏览器扩展当前流程契约

## 用户目标与范围

从本人有权查看的 X 帖子或长文，按原文顺序保存混排内容，或单独保存 MP4 和 Markdown。本地功能在浏览器独立运行。Mac 上还可通过本机助手保存到个人飞书云空间，不读写工作台订阅、草稿库或模型配置。

## 入口与实现

| 入口 | 实现位置 | 说明 |
| --- | --- | --- |
| X 页面 | [页面按钮](../../extensions/x-notes/inline.js)、[位置与样式](../../extensions/x-notes/inline.css) | 主帖优先在浏览量右侧显示。无可用元数据行或长文有四段以上视频时随播放器显示 |
| 浏览器工具栏 | [后台入口](../../extensions/x-notes/worker.js)、[阅读页](../../extensions/x-notes/reader.js) | 打开独立标签，按来源标签编号读取当前主帖或可见候选，重读失败保留旧预览 |

## 阶段与数据流

| 阶段 | 输入与输出 | 实现位置 |
| --- | --- | --- |
| 匹配 | 在页面内存缓存 X 帖子响应中的视频地址，按封面编号或一致的帖子与序号匹配。只接受指定媒体域的 MP4 | [媒体索引](../../extensions/x-notes/media-index.js)、[地址校验](../../extensions/x-notes/shared.js) |
| 提取 | 隔离脚本读取当前页面，将文本格式与图片、视频整理为有序块。未展开的文章提示只保存已显示部分 | [采集](../../extensions/x-notes/capture.js) |
| 补充 | 用户触发下载或预览且缺少直链时，用帖子编号向 X 公开嵌入服务查询。请求超时、编号不符或没有 MP4 时保留原帖链接 | [公开媒体查询](../../extensions/x-notes/public-video.js) |
| 命名 | 从同一视频的元数据、播放器标题、长文标题、原帖首句或作者与帖子编号取名。预览可改名。后台和 ZIP 都清理文件名、限制字节长度并区分视频序号，离线正文同步编码相对路径 | [命名规则](../../extensions/x-notes/shared.js)、[路径](../../extensions/x-notes/layout.js) |
| 交付 | 页面按钮和预览页的默认单视频下载共用后台。独立 MD 引用在线媒体。ZIP 按序下载原图或回退图、指定清晰度或更低清晰度 MP4，验证文件头后写本地相对路径，支持取消和失败提示 | [格式化](../../extensions/x-notes/layout.js)、[打包](../../extensions/x-notes/archive.js) |

## 飞书保存

1. [安装与卸载](../../extensions/feishu-mac/install.mjs)固定扩展 ID 和原生消息来源。[保存控件](../../extensions/x-notes/feishu-controls.js)通过[原生消息](../../extensions/x-notes/feishu.js)检查本机 CLI 用户身份。用户主动登录时，CLI 发起设备授权。应用密钥与访问凭证不进入扩展。[目录校验](../../extensions/x-notes/feishu-folder.js)接受云空间文件夹链接或 Token，确认后仅存本地设置。
2. 仅阅读页可发起保存。后台按账号、文件夹与原帖编号合并运行中的重复请求，保持原生连接。会话存储只记任务状态和结果链接。关闭原帖或阅读页不影响已接收任务，退出浏览器不自动续跑。
3. [本机助手](../../extensions/feishu-mac/host.mjs)校验来源和授权，按[原生文档块](../../extensions/x-notes/feishu-blocks.js)整理正文。[写入器](../../extensions/feishu-mac/save.mjs)以用户身份建文档，每批至多 50 块，遇图先写完前文，再请求浏览器从受限媒体域获取原图或预览图，调用 CLI 追加图片。失败时在该处插入链接。视频指向原帖。
4. 创建成功即回传文档链接。后续中断时保留链接和不完整提示，不自动重建。成功后再次点击另存副本。扩展不触发公开分享或文件删除。

## 入口间差异

页面按钮在点击时重新查找播放器，优先最高可用分辨率。预览页以读取时的内容为准，可选择视频清晰度、复制图文或分别下载文档与压缩包。预览页重新读取时清除手改名称。仅预览单视频勾选「补写空白的 MP4 标题」时，由阅读页获取媒体文件，在本地[写入空白标题](../../extensions/x-notes/mp4-title.js)并通过 Blob 发起下载。原有标题和不支持的封装保留原文件，读取可取消。页面直下与 ZIP 不更改视频字节。飞书保存由本机助手调用飞书 CLI，与知页工作台的 HTTP、MCP 和 Agent 无关。

## 产物与验证

安装说明与限制见 [扩展说明](../../extensions/x-notes/README.md)。用 Node 24 和系统 unzip，安装 ffmpeg 与 ffprobe 可运行音视频校验。在仓库根运行以下命令。测试使用页面样例、模拟浏览器接口与本地解压校验，不连接真实账号。

    npm --prefix extensions/tests install --ignore-scripts
    node --test extensions/tests/*.test.mjs

在浏览器验收时，核对主帖时间行的按钮、信息流复用、原帖与引用帖区分、多视频编号、清晰度、MD 内在线媒体、ZIP 解压后的离线播放和取消打包。飞书验收覆盖设置、账号变更、图文顺序、图片失败回退、重复提交、关页后查看结果及单独卸载。打包同级的 extensions/x-notes 与 extensions/feishu-mac 两个目录，测试依赖不进入包。

## 变更触点

更改站点、权限、后台或内容脚本时同步 [manifest](../../extensions/x-notes/manifest.json)。更改块结构时同步页面提取、阅读页、MD 与 ZIP 以及 [回归测试](../../extensions/tests)。工作台自身的 [X 订阅采集](../../creator/sources.mjs) 仍独立使用原服务与密钥。
