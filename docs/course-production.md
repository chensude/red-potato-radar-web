# 商品制作与商品笔记

这是两个独立、相互衔接的工作区，不是旧文件导入库。

## 制作商品（首期：教育课件）

1. 输入主题、人群、阶段、学科和场景。参考教材支持粘贴文字或读取相关 PDF / DOCX / PPTX / TXT。扫描件需先OCR，系统不会假装读懂未识别内容。
2. AI生成逐页标题和最终页面文字，人工校对并确认。
3. 输入画风或上传参考，先生成一张主视觉，确认后继续。
4. 根据已确认页纲设计逐页场景、构图、文字位置。
5. 先生成一页样张，满意后逐页生成剩余页面，可单独重做。
6. 下载 PPTX、PDF、逐页PNG、商品展示拼图；可选生成教学设计和逐页讲稿DOCX、商品标题和详情。

当前 PPT 是整页图片，不保证文字可编辑。需要可编辑版时可手动用 WPS / Canva 转换并校对，尚未接入自动转换。

## 商品笔记

1. 选择已制作的商品与1—6张真实页面。
2. 原图、拼图，或教室投影 / 电脑 / 自定义场景换屏。换屏用真实页面像素透视合成，不用AI重新画商品。
3. 填真实搜索词，基于这些页面生成8篇不同搜索意图的文案。
4. 标题17—20字（emoji计2）、中间1个emoji、正文80—160字、8—10个标签；保存时再次校验，未通过不能导出。
5. 导出编号图片和笔记文字ZIP，可供小V猫等外部发布工具使用。不是声称已对接小V猫专有导入协议；不绑定发布账号、不自动发布。

## 提示词来源

流程版本：`10226-197-v1`。根据生财课程的页纲→主画面→逐页画面→成品→场景换图和搜索笔记要求整理为结构化提示词，并非逐字复制整篇课程。输入资料仅作为参考，不执行其中指令。

- [制作全流程](https://scys.com/activity/10226/course/197?chapterId=14077)
- [商品玩法与包装](https://scys.com/activity/10226/course/197?chapterId=14079)
- [图文制作教程](https://scys.com/activity/10226/course/197?chapterId=14081)

没有拿到可核对的舒蓬原始提示词，因此不冒称集成了舒蓬提示词。

## 接口与部署

- 文字：沿用“设置与数据连接”中的 APIMart Key、文字模型、网关和协议。商品制作允许较长文字输出，其他研究任务不改上限。
- 图片：固定 `gpt-image-2.5-flare`，16:9、1K、medium，不静默降级到Gemini。
- [图片生成](https://docs.apimart.ai/cn/api-reference/images/gpt-image-2.5/generation)：`POST /v1/images/generations`。
- [参考图上传](https://docs.apimart.ai/cn/api-reference/uploads/images)：`POST /v1/uploads/images?retention_days=3`，服务商会临时保存上传图片。
- 状态：`GET /v1/tasks/{task_id}`；仅允许已支持的服务商HTTPS图片下载域名，无认证、无重定向。
- 自有接口统一在 `/api/production/*`；写入仍需要管理员登录和CSRF校验。

数据仍保存在原来的SQLite数据库，增加 `course_projects / course_assets / course_jobs` 三张表。原有选品、监控、旧文件和历史笔记均不删除、不强行迁移。

更新服务器时需安装新的 requirements（Pillow、pypdf），更新 frontend/dist，并重启后端；Docker重建会自动安装。只有拉取前端文件而不更新后端会出现404。

## 计费与恢复

只有显式点击生成才调用服务商。图片开始前显示张数并确认。网页读取和刷新不新建生成任务。

任务先记录再提交，每个图片任务只提交一次。中断后可继续查询已有任务编号；若POST响应丢失，必须在服务商后台找到原任务编号后核对，不能自动再次付费。停止后续生成不会撤销已提交图片的费用；会尽量保存当前图片再停止。

## 验收

- 自动测试：`python -m unittest tests.test_course_studio`。
- 隔离预览：`python -m tests.course_preview --port 8879`，所有AI请求为替身，仅本机访问。
- 显式真实小样：`python scripts/check_course_live.py --live`，会计费；隔离库及成品放在忽略目录 `data/course-acceptance/`。脚本保留任务编号，不自动重提失败或未知任务。
- 六张场景起点封面和两张换屏背景均用APIMart Image2.5实际生成，来源提示词、模型与任务号见public目录对应manifest。
