# 红薯雷达 Web · 团队共享版

一台 Windows 电脑或服务器统一采集、统一保存数据，多人通过浏览器登录查看。前端采用 **React 19.3.1 + TypeScript 7.0.2 + Vite 8.3.5**，使用 Lucide 图标和 SVG 销量图；后端为 Python 3.11+、Waitress、SQLite WAL、Playwright。前端已预构建，日常使用无需安装 Node.js。

## Windows 服务器更新

仓库为 `https://github.com/chensude/red-potato-radar-web`。已有部署首次放入 `update.bat` 和 `update_windows.py` 并安装 Git for Windows；后续关闭原启动窗口，双击 `update.bat`，从 main 分支更新并启动。原代码和数据库会先备份，账号、商品历史和浏览器资料不从仓库覆盖。详见 [Windows更新说明.md](Windows更新说明.md)。提交推送本身不会自动触发服务器更新。

## 腾讯云 Linux 一键部署

服务器为TencentOS、OpenCloudOS、CentOS等系统时，不需要重装成Ubuntu。完整Linux部署包内已带构建后的前端、Docker配置和系统识别脚本。上传解压后运行 `bash deploy.sh`，按提示输入域名（可留空，使用公网IP测试）。详见 [Linux部署说明.md](Linux部署说明.md)。

支持 `bash deploy.sh status`、`logs`、`restart`、`backup`、`stop`。部署脚本语法、配置及模拟流程已验证；具体云服务器镜像下载、证书申请与真实商品采集仍需在该服务器实测。

## 立即使用（Windows）

1. 首次双击 **安装依赖.bat**。需要 Python 3.11 / 3.12 和网络；此电脑已准备环境时可跳过。
2. 双击 **启动红薯雷达.bat**。自动打开 `http://127.0.0.1:8765`。
3. 首次创建管理员。初始化口令由程序随机生成，在 `data/setup-token.txt` 中；一键启动通过浏览器地址片段自动填入，服务端不会将口令记入访问地址。创建成功后口令文件删除。
4. 登录后添加商品 → 采集并预览 → 核对 → 确认加入监控 → 开始监控。
5. 设置 → 共享成员，创建管理员或只读账号。所有账号共享同一份商品、设置和历史数据，不是每人独立的租户。

启动窗口必须保持运行。关闭浏览器不会停止采集；关闭启动窗口或关闭电脑会停止采集。默认60分钟周期，从下一个上海整点正式开始；“立即采集”产生真实即时快照，不伪装为整点记录。

## 多人共用

启动脚本监听 `0.0.0.0:8765`。同一局域网的同事访问启动窗口显示的 `http://服务端局域网IP:8765`，使用管理员分配的账号登录。若无法访问，请在 Windows 防火墙中仅对所需的专用网络放行8765端口。本项目不自动修改防火墙或路由器。

管理员可添加、删除、采集、设置通知及管理成员；只读成员仅可查看看板、下架档案、店铺分析、日志和导出日志，也可修改自己的密码。会话12小时过期；修改密码使该账号全部会话失效，删除成员立即撤销访问。

互联网多人访问可部署到持续运行的服务器，通过域名和 HTTPS 反向代理访问。例如：

```powershell
.venv\Scripts\python.exe app.py --host 127.0.0.1 --port 8765 --secure-cookie --public-url https://radar.example.com
```

由 Nginx / Caddy 把该域名代理到8765端口，保留 Host。不要直接以明文 HTTP 将密码和 Webhook 传输到公网。不提供已发布的公网地址；当前交付为本地运行及自行部署的完整项目。

## 已实现

- 选品看板补齐爆品值、商品价值、今日模糊销售额；支持点击排序、最低日销、价格区间、指标阈值、分类和跟进阶段组合筛选，筛选偏好保存在当前浏览器。
- 新晋候选默认今日销量至少30、爆品值不超过30，且有零点基线；可调整筛选条件。分类按默认爆品值30、商品价值10分界，可自行修改，不作为获利承诺。
- 最近7个已结束自然日迷你趋势、近3日/7日日均、连续增长天数；缺少完整日基线不补数。“近3天连涨”要求最近3个完整日销量依次增加。
- 团队共享重点关注、观察中/准备测试/制作中/暂不跟进四个阶段，以及最多2000字研究备注；管理员可编辑，只读成员可查看。“暂不跟进”只改变研究阶段，仍会采集。
- 爆品值 = 累计已售 ÷ 今日销量；商品价值 = 客单价 × 今日销量 ×（今日销量 ÷ 累计已售）。今日销量为0或数据不足不评分；当天中途开始的分数标 *，默认不进入新晋候选。指标不等于实际上架时间或真实利润。

- 七个页面：竞品看板、添加商品、失败列表、下架列表、店铺分析、设置、运行日志；响应式布局。
- 分享文本、短链、完整商品链接、24位ID；每批最多200行；预览后确认，重复按ID跳过；分别统计成功、待采集、下架、重复、超过销量上限、无效。
- 搜索、销量排序、复选框/Ctrl/Shift多选、双击历史、右键操作；删除商品和历史前确认。
- 单采集线程、任务队列、自然时间调度、过期轮次取消、后台异常记录；同一数据目录使用文件锁禁止重复服务，MCP除外。
- 每个商品独立按接口 → 静默浏览器 → 可见浏览器顺序处理。最后一级**默认关闭**，可在设置中开启；浏览器优先Chrome→Edge→Playwright Chromium。
- Playwright静默上下文整轮复用；可见兜底每个商品使用临时Profile，完成后关闭清理。设置中的“处理验证”打开服务端电脑的持久化浏览器会话，120秒自动关闭，也可结束任务。
- HTTP 461立即停止该商品后续浏览器路径；连续3个触发15分钟熔断，持久保存冷却及待续采队列。冷却期间不发起新的商品请求。临时失败整轮结束后等5～15秒重试一次，成功自动清除失败状态。
- 明确下架/违规才停止监控，保留历史，不因超时或空页面判下架；明确累计已售超过10000自动停止。
- SQLite自动建表及增量迁移；高水位、跨日、零点、缺基线处理；今日、昨日、上小时、每日/小时趋势；模糊金额单独标识。
- 严格智能去重预览，只删除满足全部条件且低于保留商品价格的候选；缺关键字段时不参与。
- 企业微信Webhook校验、店铺选择、测试、正式轮次店铺时报、失败通知，按UTF-8字节拆分。Webhook原值不回传浏览器，不写日志。选择零家店铺则无时报。
- 持久日志、级别筛选、完整详情、复制、CSV（最多10000条）；列表最近500条。
- 清理90天前历史，逐商品保留一条更早的基线；日志保留30天；checkpoint及VACUUM。
- 只读stdio MCP提供原需求的8个查询工具，和网页共用统计函数。

## 必须了解的实际限制

1. **真实采集取决于平台公开接口和当前服务端网络/登录状态。** 接口按你提供的规格实现，尚无你提供的真实商品链接供端到端成功验证。平台修改字段或拦截请求时会显示真实失败，不伪造商品或快照。不会绕过验证码、签名、账号权限或平台风控。
2. **验证码只能在服务端电脑处理。** 远程浏览器上的按钮不能把服务端采集窗口投送到成员电脑。Linux无桌面服务器应保持可见兜底关闭，需要时在服务端建立受控桌面环境后人工处理。
3. **自动拓品暂不可用。** 原需求已说明平台不再支持未登录电脑端浏览店铺商品。本版保留入口并明确说明，未实现虚假的店铺发现结果。
4. **统计是公开累计已售的估算。** “1.2万”本身是约数；不反映订单明细或真实成交额。店铺分析汇总的是监控商品，不冒充店铺全部销量。区间任一商品缺基线，店铺聚合值显示“—”，避免低估为零。
5. 上小时仅计算当前完整整点与前一整点快照差。周期改为120分钟等大于1小时的值时，缺少小时基线的时段会显示“—”。图表缺口不分摊，也不连线补数。
6. MCP实现传统`2025-06-18`握手协议，明确协商该版本；客户端需支持此协议。MCP使用服务端本机文件权限，不走Web账号，是本机可信客户端的只读数据访问。新版本客户端若不再兼容传统协议，应另行升级适配。
7. 当前是SQLite单机共享部署，不能对同一个数据库启动多个采集服务；多台服务器高可用/租户隔离不在本版范围。暂不包含桌面EXE，因为本次已改为Web交付。

## 数据与备份

业务数据位于 `data/monitor.db`，另有WAL文件、服务器日志、浏览器Profile。部署迁移时停止服务后复制整个 `data` 目录。不要将该目录、初始化口令、Profile或Webhook提交到Git。分发包不含这些私人数据。

可兼容原规格的桌面SQLite结构：**先备份且停止旧软件**，把旧 `monitor.db` 复制到本程序 `data/monitor.db` 后启动，自动增加Web账号、原始已售、采集方式等字段。不删除旧字段或原有商品快照。不要让桌面旧软件和Web采集同时写同一库。

忘记密码：需由另一位管理员新建账号；若唯一管理员丢失密码，先备份数据库，再由维护人员本机重设用户密码哈希。没有内置公开后门账号。

## 开发

前端构建需要 Node.js 20.19+ 或22.12+，建议当前Node LTS：

```powershell
cd frontend
npm ci
npm run dev
# 后端另开窗口运行，开发代理指向127.0.0.1:8765
npm run build
```

`npm run build`先执行严格TypeScript检查，再构建正式资源到`frontend/dist`。Python直接提供构建后的资源，无额外前端进程。

```powershell
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
.venv\Scripts\python.exe app.py
# 若没有系统Chrome和Edge：
.venv\Scripts\python.exe -m playwright install chromium
# 测试：
python -m unittest discover -s tests -v
```

本地开发代理会保留前端请求Host；若遇Origin校验错误，优先用正式构建的同源地址8765验证，不开放任意跨站来源。

## 服务器容器部署

已提供Dockerfile，使用预构建前端并安装Chromium。容器构建、实际云部署尚未在本机执行：

```text
docker build -t red-potato-radar .
docker run -d --name radar -p 8765:8765 -v radar-data:/app/data --restart unless-stopped red-potato-radar
docker exec radar cat /app/data/setup-token.txt
```

使用随机口令完成初始化后再创建团队账号。需要公网HTTPS时按前述反向代理方案传入 `--secure-cookie --public-url`。

## 项目目录

```text
app.py                    服务入口与单实例锁
radar/database.py         SQLite及迁移
radar/analytics.py        共享统计口径
radar/collector.py        公开数据采集及浏览器兜底
radar/worker.py           单线程采集队列与调度、熔断
radar/security.py         密码哈希及会话
radar/web.py              HTTP API、权限、CSRF
radar/wecom.py            企业微信通知
mcp_server.py             只读MCP
frontend/src/             React + TypeScript源码
frontend/dist/            已构建的浏览器资源
tests/                    关键行为测试
```

参考：[React TypeScript](https://react.dev/learn/typescript)、[Vite](https://vite.dev/guide/)、[Playwright浏览器](https://playwright.dev/python/docs/browsers)。版本以随项目交付的package-lock.json与requirements.txt为准。


## Windows启动脚本修复

启动入口为 `start.bat` 或 `启动红薯雷达.bat`（功能相同）。所有批处理脚本采用ASCII内容与Windows标准CRLF换行，避免CMD在中文系统上截断命令。`install.bat` 与 `build-frontend.bat` 分别对应中文安装和构建入口。开发人员可运行 `start.bat --check`、`install.bat --check`、`build-frontend.bat --check` 检查环境。
