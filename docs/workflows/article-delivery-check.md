# 文章交付检查当前流程契约

## 用户目标与范围

从编辑器检查已保存的普通终稿或早报终稿，确定下一步和能沿用的产物。不会主动生成、发布或访问外链。

## 入口与实现

- [编辑器](../../public/src/views/editor.js) 的发布检查和[排版页](../../public/src/views/preview.js) 调用 [GET /api/documents/:id/delivery-check](../../server/platform/http/routes/media-routes.mjs)。
- [排版资格](../../server/features/articles/application/typeset-eligibility.mjs) 在查询时关闭 lint 写回。[交付检查](../../server/features/articles/application/delivery-check.mjs) 读取配图清单、封面报告与排版版本。

## 阶段与数据流

1. 本地修改先保存，终稿核对审核、文件、标题。发现服务器版本变化时提示重新载入，查询异常可重新检查。
2. [检查列表](../../public/src/views/delivery-model.js) 区分必要项和建议。审核失败按原因编辑、设置或复审，排队中的任务继续轮询。缺图跳至同一文稿的排版页，封面单独处理。
3. 正文或配图清单变化后提示重新排版。缺版本记录或 HTML 被改动时提示核对。封面只比对报告标题与文件时间，不触发排版失效。字数目标、质量建议、封面为提醒。

## 切换文章与处理旧稿

- [排版页](../../public/src/views/preview.js)和[封面页](../../public/src/views/cover.js)根据当前候选的终稿确定可用操作。切换到只有草稿的选题时清空旧预览、配图、下载入口并关闭交付按钮。切回有终稿的选题后重新读取，过期的配图或封面请求不能改变新页面。
- 产物核对批次和完整候选目录，兼容已登记在本批次的旧日期路径。候选编号互为前缀不能混用。选择本地图片时就固定上传目标，读取期间换稿仍只保存到原图位。上传 CDN 另需显式操作，排版任务使用原有配置。
- [封面生成](../../server/features/articles/application/cover-image-generator.mjs)与[交付检查](../../server/features/articles/application/delivery-check.mjs)共用正文顶层的 Markdown 一级标题，跳过代码围栏。缺失时取文稿标题。浏览器编辑器在 Markdown 组件未加载时保留纯文本标题回退。两者都缺失时生成入口仍有候选或默认标题兜底，核验不会据此认定现有封面与正文一致。早报单独按批次核对。同一批次既有早报又有普通稿时，早报直达优先于之前选择的普通稿。导出 Word 期间切换文章会中止本次导出。

## 入口间差异

[内部排版](../../server/features/articles/application/typeset-pipeline.mjs) 与外部排版接口通过各自的 HTML 检查后记录版本。内部本地模式另记录需要在公众号替换的图位数。外部排版接口面向普通候选。编辑器检查不替代提交排版时的服务端门禁。

## 产物与验证

工作目录 typeset-version.json 记录正文、图片清单、文章视觉方案与 HTML 的 SHA-256。仅验证文件版本，未检查 CDN 可达性、图像语义或公众号后台替换结果。运行 node --test test/typeset-gate.test.mjs test/typeset-preview-refresh.test.mjs test/editor-autosave.test.mjs。

## 变更触点

终稿资格、图位状态、封面报告、两条排版写入路径及前端提示需同步检查。参见[复审恢复](article-failure-recovery.md)和[配图交付](article-image-delivery.md)。
