# 小红书工作台：CentOS 多用户版部署与 Windows 迁移

> 适用于本次多用户版升级。推荐使用 CentOS Stream 10 + Docker Compose + MySQL 8.4。首次部署在“全新安装”和“Windows 迁移”中二选一；有旧数据时不要先创建新的管理员。本文所有域名、路径和凭据示例都需要按实际情况替换。

本指南面向原来在 Windows 上运行、准备迁到一台 Linux 服务器并邀请朋友使用的管理员。部署采用 Docker Compose，应用、后台任务和 MySQL 分别运行；服务器不用单独安装 Python、Node.js 或 MySQL。

## 1. 部署前准备

新服务器推荐 CentOS Stream 10；现有 CentOS Stream 9 也可使用。CentOS Linux 7 已于 2024 年 6 月 30 日停止维护，不再作为本指南部署目标。Stream 9 的生命周期较短，预计于 2027 年 5 月 31 日结束，长期使用建议直接选 Stream 10。[CentOS 生命周期](https://www.centos.org/cl-vs-cs/)、[Docker 支持的 CentOS 版本](https://docs.docker.com/engine/install/centos/)

| 项目 | 起步建议 | 说明 |
| --- | --- | --- |
| 系统 | CentOS Stream 10，64 位 | 能从服务器访问 GitHub、Docker 镜像源及使用的 AI 接口 |
| CPU / 内存 | 4 核 / 8 GB | 为 MySQL、浏览器采集、文件导出预留内存；这是起步配置，不是并发容量承诺 |
| 存储 | 100 GB SSD 起 | 课件图片、导出文件持续增加，需监控磁盘余量并做异机备份 |
| 域名 | 一个独立子域名 | 例如 `radar.example.com`，解析到服务器公网 IP |
| 端口 | SSH、TCP 80 / 443 | 云安全组与系统防火墙同时核对；数据库不开放公网端口 |
| 旧数据 | 完整备份 Windows 数据目录 | 迁移时冻结旧系统写入，保留原机以便核对 |

几百个注册账号不等于几百个同时生成任务。建议先邀请少量成员，观察任务等待时间、内存、磁盘与接口限额，再扩大使用人数。

## 2. 多用户版的结构与数据位置

普通成员进入自己的工作区，只能访问自己的研究、监控、商品、笔记和文件。管理员可切换成员工作区进行管理。内置背景与模板可以共享，成员创建的作品默认独立保存。

| 组件 | 作用 | 持久数据 |
| --- | --- | --- |
| Web 应用 | 登录、注册、权限检查、编辑、导出 | 不在容器临时目录中长期存作品 |
| 后台任务 Worker | 从数据库领取任务并执行 AI 调用和生成 | 任务状态及归属持久保存在数据库 |
| MySQL 8.4 | 账号、邀请码、工作区目录、业务记录、任务队列、调用记录 | 中央数据库与按工作区划分的独立业务 schema |
| 文件存储 | 保存生成图片和其他二进制资源 | 默认持久卷；可选私有 S3 兼容对象存储 |
| Caddy / 已有反向代理 | 域名入口与 HTTPS | TLS 证书及代理配置 |

“数据隔离”由服务端根据登录账号选择工作区实现，不能依靠前端筛选。分享商品截图不会开放其文件接口；管理员服务器账号和数据库权限仍属于系统管理权限。

后台仅运行一个 Worker 服务，由它统一限制全站并发；同一工作区按顺序执行任务。服务中断时保留任务和已提交的上游编号，运行中的付费任务会暂停或标记中断，按页面状态继续查询或处理，不自动重复提交付费请求。

## 3. 安装 Docker 与 Compose

以下命令在新的 CentOS Stream 9 / 10 主机执行。若服务器已有 Docker，先运行版本检查；不要为本项目卸载其他网站正在使用的容器环境。

```bash
cat /etc/os-release
docker version
docker compose version
```

未安装 Docker 时，按 Docker 官方的 CentOS 仓库方式安装：[官方安装步骤](https://docs.docker.com/engine/install/centos/)。

```bash
sudo dnf install -y dnf-plugins-core git curl nano
sudo dnf config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo
sudo dnf install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo docker version
sudo docker compose version
sudo docker run --rm hello-world
```

Docker 软件包签名确认按官方页面给出的指纹核对。若软件源或镜像下载失败，先排查服务器网络；不要关闭签名校验，也不要把数据库端口临时暴露到公网来排查。

本指南后续统一使用 `sudo docker`。服务器的 Docker 管理权限能操作容器和卷，只给可信任的系统管理员。

## 4. 获取程序与生成配置

```bash
sudo mkdir -p /opt/red-potato-radar
sudo chown "$(id -u):$(id -g)" /opt/red-potato-radar
git clone https://github.com/chensude/red-potato-radar-web.git /opt/red-potato-radar
cd /opt/red-potato-radar
git log -1 --oneline
```

后续命令全部在 `/opt/red-potato-radar` 执行。拉取程序不会自动迁移 Windows 数据。

多用户版使用 `compose.multiuser.yaml`，不要和旧的 SQLite `compose.yaml` 启动命令混用。初始化生成独立配置文件，数据库密码与 API 凭据保存在服务器上，禁止上传到 GitHub 或粘贴到群聊。

先构建应用镜像，再利用镜像内自带的 Python 生成配置。此步骤不连接 AI 服务、不消耗生成额度。

```bash
sudo docker build -t red-potato-radar:multiuser .
sudo docker run --rm --user "$(id -u):$(id -g)" \
  -v "$PWD:/config:Z" --entrypoint python3 \
  red-potato-radar:multiuser \
  /app/scripts/manage.py init-env --output /config/.env.multiuser
nano .env.multiuser
```

`init-env` 随机生成数据库密码，只创建一次，不覆盖现有文件。使用 nano 编辑后按 `Ctrl+O`、回车保存，`Ctrl+X` 退出。正式域名部署填写：

```dotenv
RADAR_BIND_IP=127.0.0.1
RADAR_PORT=8765
RADAR_PUBLIC_URL=https://radar.example.com
RADAR_DOMAIN=radar.example.com
RADAR_TASK_CONCURRENCY=4
```

保留文件中自动生成的 `MYSQL_ROOT_PASSWORD` 和 `MYSQL_PASSWORD`。数据库卷已经初始化后，仅修改环境文件密码不会修改 MySQL 里的密码；更新程序时沿用原配置。

如果暂时没有域名，保持 `RADAR_PUBLIC_URL` / `RADAR_DOMAIN` 为空，通过 SSH 隧道先测试：在自己的 Windows PowerShell 执行 `ssh -L 8765:127.0.0.1:8765 管理员用户名@服务器IP`，再打开 `http://127.0.0.1:8765`。此时先只启动应用，不启动 Caddy。

## 5. 全新安装

全新安装适用于不带旧记录、只创建一个新的管理员账号。先启动 MySQL，等待健康检查通过，再初始化中央账号目录，最后启动应用及后台任务。

```bash
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml up -d --wait mysql
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml up -d radar worker
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml ps
curl --fail http://127.0.0.1:8765/api/bootstrap
```

首次启动会自动创建数据库结构。`mysql` 显示健康、`radar` 启动后，读取首次设置口令：

```bash
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml exec radar cat /app/data/setup-token.txt
```

按第 7 节开启 HTTPS，然后在网页填入首次设置口令，设置管理员用户名和密码；若通过 SSH 隧道测试，可先在本机地址完成设置。口令仅用于首次创建管理员，完成后文件会删除，不使用统一默认账号密码。

首次登录完成后先创建一个测试邀请码。用不同浏览器或无痕窗口注册测试成员，分别创建商品并核对：普通成员互相看不到作品，管理员能切换到对应工作区。

## 6. 从 Windows 迁移已有数据

本节迁移工具用于旧共享版 SQLite，保留已有研究、商品、笔记与关联资源，并将其归入原管理员的工作区。源库已经含有多个个人工作区时会明确拒绝，不能把它当成任意 SQLite 多租户库的通用迁移工具。迁移期间旧 Windows 系统停止生成与编辑，避免迁移后的新旧两份数据各自增加。

1. 在 Windows 停止原程序，确认没有正在生成或导出的任务。
2. 完整复制数据目录，至少保留 `monitor.db` 与外置资源目录。不要只从正在运行的 SQLite 目录单独拷贝主 `.db` 文件；若仍有 `-wal` 文件，需连同相关文件保留或使用旧系统的备份功能。
3. 将备份上传到 Linux 的专用迁移目录，原始 Windows 副本保留不动。
4. 先在新服务器运行一次迁移校验，再确认记录数量、图片与导出文件。
5. 通过域名访问测试成功后再让朋友开始使用。

把完整旧数据目录上传至 `/opt/red-potato-radar/legacy`，使数据库位于 `legacy/monitor.db`；原目录中的 `secrets` 也一并保留。应用容器使用 UID / GID `10001`，下面仅调整这份已上传迁移副本的读取权限，不改原 Windows 文件：

```bash
sudo chown -R 10001:10001 ./legacy
sudo chmod -R u+rwX,go-rwx ./legacy
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml up -d --wait mysql
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml run --rm --no-deps \
  -v "$PWD/legacy:/legacy:ro,Z" radar \
  python3 scripts/manage.py migrate-sqlite --source /legacy/monitor.db
```

不带 `--apply` 只检查源数据库完整性、关联和各表数量，不修改原文件、不导入业务记录。输出中的 `legacy_owner` 是旧系统按账号 ID 排序的第一个管理员；旧共享内容统一归这个管理员，其他旧账号获得自己的空工作区。

检查无误后执行正式迁移：

```bash
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml run --rm --no-deps \
  -v "$PWD/legacy:/legacy:ro,Z" radar \
  python3 scripts/manage.py migrate-sqlite --source /legacy/monitor.db --apply
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml run --rm --no-deps \
  radar python3 scripts/manage.py externalize-blobs
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml up -d radar
```

目标必须没有账号；已初始化的新站或重复导入会被拒绝。中途失败保留 `migration-running` 标记，不会自行从头再导入；保留日志，在新的空目标库重新迁移，不直接删除旧系统数据。成功后源库副本保存在数据卷的 `migration-source.db`，逐表行数与内容校验记录在 `migration-report.json`。源目录中的 `files` 会复制到新数据卷，已有文件引用按 SHA-256 核验；外置资源命令会校验写出的文件，并跳过已经外置的资源。

从本地外置文件迁移时先保持 `RADAR_S3_BUCKET` 为空，成功后按第 9 节再迁往私有对象存储。迁移会清除登录会话，并把未完成任务暂停或标记中断；提交结果未知的任务保留未知状态，先核对上游任务编号再处理，不自动重新发起付费请求。

按第 7 节启用 HTTPS 入口，再用原管理员密码登录网页，检查研究、商品页、笔记、图片和导出；也可通过第 4 节的 SSH 隧道先检查。旧登录会话已清空，需要重新登录。确认后再启动后台任务：

```bash
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml up -d worker
```

浏览器登录状态与第三方平台 Cookie 可能不能直接跨操作系统复用。旧系统采集任务应先停止；新服务器另行核对登录及采集能力。

## 7. 域名与 HTTPS

域名解析到服务器后，放行云安全组和主机防火墙的 TCP 80 / 443。Caddy 可以根据公开域名自动申请及续期证书，证书申请依赖正确 DNS 和公网连通性。[Caddy HTTPS 官方说明](https://caddyserver.com/docs/quick-starts/https)

```bash
sudo firewall-cmd --state
sudo firewall-cmd --permanent --add-service=http
sudo firewall-cmd --permanent --add-service=https
sudo firewall-cmd --reload
```

如果主机没有运行 firewalld，按实际防火墙管理方式处理；不要为了照抄命令额外切换现有防火墙。云安全组需要在云平台另外配置。

确认第 4 节已填写 `RADAR_DOMAIN` 与 `RADAR_PUBLIC_URL`，然后执行：

```bash
sudo docker compose --env-file .env.multiuser \
  -f compose.multiuser.yaml -f compose.https.yaml up -d radar caddy
sudo docker compose --env-file .env.multiuser \
  -f compose.multiuser.yaml -f compose.https.yaml logs --tail 100 caddy
curl --fail https://radar.example.com/api/bootstrap
```

上面的域名替换成自己的实际域名。浏览器打开该 HTTPS 地址。应用端口默认只绑定 `127.0.0.1`，公网入口由反向代理提供；不需要开放公网 8765 或 3306。多用户版仍复用 `compose.https.yaml`，不要额外加载旧 `compose.yaml`。

若已有宝塔、1Panel、Nginx 或 Caddy 占用 80 / 443，使用已有反向代理连接本机 `127.0.0.1:8765`，配置正确的公开 HTTPS 地址。不要同时启动第二个占用相同端口的代理，也不要为了本应用停止其他网站。

## 8. 邀请成员与个人 Token

1. 管理员进入“设置 → 团队成员”，点击“创建邀请”。
2. 在弹窗中复制邀请链接并发给朋友；邀请码一次有效，7 天内可注册。邀请记录显示编号、创建人、创建/到期时间、状态和使用人；待使用的邀请可再次复制链接或撤销。升级前的旧邀请无法找回原链接，可在确认后“换新链接”，原链接立即失效，原到期时间不变。
3. 朋友打开链接，设置自己的用户名和密码，登录后进入个人工作区。
4. 朋友进入“数据接口”和“AI 分析”，填写自己的 TikHub、APIMart Token。普通成员可研究、制作商品与笔记，无需管理员授权；管理员在成员列表管理角色、停用账号或重置密码。
5. 查看朋友的作品时点击“查看工作区”，管理结束后返回自己的工作区；留意页面显示的当前工作区。

| 操作 | 管理员处理方式 | 成员使用结果 |
| --- | --- | --- |
| 邀请注册 | 创建一次有效、7 天内可注册的邀请码 | 朋友凭邀请码创建账号，获得独立工作区 |
| 停用账号 | 在成员管理中停用 | 不能继续登录或提交任务，作品保留以便后续管理 |
| 个人 API Key | 成员在自己的设置中填写，无需管理员审批 | 该成员的采集和生成只使用自己的配置，不回退使用管理员 Token |
| AI 研究封面 | 首次生成后保存，按需手动更换 | 打开列表复用已保存封面，不会每次刷新都重新计费 |

系统不设置文字或绘图的每日调用额度。调用费用、余额及上游限流以各自接口服务商为准；系统的并发队列和单次任务请求上限仍保留，用于保护服务器和避免意外重复扣费，与管理员角色无关。旧版数据库中的额度及共享授权字段仅兼容保留，不再执行。

新邀请链接在数据库中加密保存，密钥位于 `data/secrets/invitations.key`，必须随完整数据备份一起保留。邀请列表不返回明文 Token；只有管理员主动复制尚有效的邀请时才解密返回。已使用、过期或撤销的链接不能再次复制或换新。

## 9. 图片与文件存储

默认先使用独立持久卷存储文件，数据库保存资源信息及归属。容器更新不应删除持久卷。文件存储和 MySQL 必须一起备份，只有数据库备份不能恢复已经移出数据库的图片。

需要对象存储时，使用私有 S3 兼容桶，并通过应用鉴权访问。以下只是配置字段示例，替换成实际服务商提供的值；不要把真实凭据写进本文档。

```dotenv
RADAR_S3_BUCKET=your-private-bucket
RADAR_S3_ENDPOINT=https://your-s3-endpoint.example.com
AWS_DEFAULT_REGION=your-region
AWS_ACCESS_KEY_ID=your-access-key
AWS_SECRET_ACCESS_KEY=your-secret-key
```

使用 AWS S3 时可不填自定义 Endpoint；其他兼容服务按供应商要求填写。Web 与 Worker 必须使用同一存储配置和同一组文件权限。首次安装可以直接选择对象存储，已有本地文件不能仅修改环境变量后就当作已迁移；应先停止写入，将完整对象按原相对路径复制到私有桶，验证后再切换。

默认 Compose 项目名为 `red-potato-radar`，MySQL 卷为 `red-potato-radar_mysql_data`，应用文件与凭据卷为 `red-potato-radar_radar_data`。应用卷内部 `/app/data/files` 按工作区存文件，`/app/data/secrets` 与 `/app/data/workspaces/*/secrets` 保存接口配置。

从旧数据库迁来的二进制资源可用以下命令外置，建议在停止 Web 与 Worker 写入时执行：

```bash
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml run --rm --no-deps \
  radar python3 scripts/manage.py externalize-blobs
```

S3 桶内资源需独立做版本或备份，本地文件卷备份不包含远端桶内对象。不要在未验证对象复制完整前删除原本地文件。

## 10. 更新、停止与回滚

更新前：停止接收新任务，等待运行中任务结束，备份数据库、文件与配置；记录当前 Git 提交号。随后拉取程序、构建镜像，并按交付版本执行必要的数据升级。

先记录版本并停止 Web 接收新操作；Worker 通过宽限期等待正在运行的任务结束。

```bash
git log -1 --oneline
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml stop radar
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml stop -t 1500 worker
```

按第 11 节完成离线备份后再更新：

```bash
git pull --ff-only
sudo docker build -t red-potato-radar:multiuser .
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml up -d radar worker
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml ps
curl --fail http://127.0.0.1:8765/api/bootstrap
```

应用启动会执行本版本的数据结构初始化；保留 `.env.multiuser` 和两个数据卷。Caddy 继续运行，无需重复申请证书。若容器仍在运行，重建镜像后必须执行 `up -d` 才会使用新程序；单独 `restart` 不会替换旧镜像。[Docker Compose 更新说明](https://docs.docker.com/compose/how-tos/production/)

普通停止不删除卷。不要运行 `docker compose down -v`，不要使用会清理本项目卷的 Docker 清理命令。恢复旧代码不等于恢复旧数据库；若本次更新改变结构，回滚需要对应的数据库和文件备份。

## 11. 备份与恢复

| 备份对象 | 为什么需要 | 保存位置 |
| --- | --- | --- |
| MySQL 中央库与全部工作区 schema | 账号、业务内容、邀请码和任务记录 | 加密后保存到另一台机器或私有备份桶 |
| 本地文件卷 / 私有对象存储 | 生成图片、附件与导出相关资源 | 与数据库同一时间点的备份 |
| 部署环境配置和 `secrets` 目录 | 数据库密码、API Key 与成员接口配置 | 独立安全保管，访问权仅限管理员 |
| TLS / 代理配置 | 重建域名入口 | 可与基础设施配置一起归档 |

MySQL 可通过容器内的 `mysqldump` 做逻辑备份；本项目提供的下述备份工具另外涵盖全部工作区和本地文件。[MySQL 容器备份官方说明](https://dev.mysql.com/doc/refman/8.4/en/docker-mysql-more-topics.html)

本项目提供跨工作区备份工具。先按第 10 节停止 Web 与 Worker，再执行下面命令；`--allow-pending` 允许在服务已停止时保留排队 / 中断任务的记录，不代表允许边写入边备份。每次使用不同备份文件名。

```bash
mkdir -p backups
chmod 700 backups
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml run --rm --no-deps \
  radar mkdir -p /app/data/backups
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml run --rm --no-deps \
  radar python3 scripts/manage.py backup \
  --output /app/data/backups/backup-20261119.tar.gz --allow-pending
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml cp \
  radar:/app/data/backups/backup-20261119.tar.gz ./backups/
sudo chmod 600 ./backups/backup-20261119.tar.gz
cp .env.multiuser ./backups/env-multiuser-20261119
chmod 600 ./backups/env-multiuser-20261119
```

日期只是示例，请换成实际备份日期。该归档包含中央库、全部成员业务 schema、本地文件、凭据目录和已有迁移报告；`.env.multiuser` 另存。数据库内容以项目可移植格式保存，清单记录数据库导出文件的 SHA-256 和逐表行数；恢复时使用配套 `restore` 命令，不把这个 `.tar.gz` 当作 SQL 文件导入。

将备份复制到另一台机器或私有备份桶。确认后，原服务器可重新 `up -d radar worker` 恢复服务。

恢复在新的空白部署中进行。先完成 Docker、程序镜像和配置准备，只启动 MySQL；把归档放在项目 `backups` 目录。使用 S3 时，先恢复完整对象或确认原私有桶中的对象仍完整可用，再执行数据库恢复，因为工具会核验图片引用。应用容器使用 UID / GID `10001`，先准备只供容器读取的恢复目录，避免为了读取备份把它开放给所有用户：

```bash
sudo install -d -o 10001 -g 10001 -m 700 /var/lib/red-potato-radar-restore
sudo install -o 10001 -g 10001 -m 600 \
  ./backups/backup-20261119.tar.gz /var/lib/red-potato-radar-restore/restore.tar.gz
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml up -d --wait mysql
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml run --rm --no-deps \
  -v /var/lib/red-potato-radar-restore:/restore:ro,Z radar \
  python3 scripts/manage.py restore --source /restore/restore.tar.gz
sudo docker compose --env-file .env.multiuser -f compose.multiuser.yaml up -d radar
```

恢复工具先校验数据库导出文件的 SHA-256，再写入空目标库，并核对逐表行数与文件引用；已有账号时拒绝覆盖。中途失败保留 `restore-running` 标记，应在重新准备的空目标库恢复，不强行重跑覆盖。恢复会清除登录会话，并将未完成任务暂停 / 中断，提交未知的付费任务保留未知状态，不自动重新提交。

先仅启动 Web 检查成员登录、随机商品、图片和导出。核对任务状态后再启动 Worker，避免把恢复演练当作新的生成操作。不要对正在使用的生产卷直接执行恢复或删除操作。

备份不是看到文件就算成功。至少每月在隔离环境中恢复一次，检查管理员登录、随机成员商品、图片和导出；核对完成后再记录恢复耗时与结果。

## 12. 故障排查与上线检查

| 现象 | 优先检查 |
| --- | --- |
| 镜像一直下载失败 | 服务器到镜像源的网络与 DNS；不要反复重建数据库 |
| MySQL 不健康 | 数据卷权限、首次启动日志、磁盘余量、环境文件是否改过密码 |
| 页面能打开但生成一直等待 | Worker 是否运行、队列是否到达全站并发限制、该成员自己的 Key 和服务商余额是否可用 |
| AI 调用超时 | 上游任务状态和已保存任务编号；不要直接重复点击提交付费任务 |
| 图片无法显示 | 文件卷是否挂载、存储端权限与网络、资源记录和实际文件是否都恢复 |
| HTTPS 证书失败 | DNS 是否正确、80 / 443 是否公网可达、是否被已有代理占用 |
| 访问他人商品被拒绝 | 这是正常权限行为；管理员从工作区切换入口管理，不直接篡改链接参数 |

上线前核对：

- [ ] 两个普通成员的研究、监控、商品、笔记和文件彼此隔离。
- [ ] 管理员能明确切换到指定成员，页面显示当前工作区。
- [ ] 无邀请码不能自行注册，过期或用尽的邀请码不可使用。
- [ ] 普通成员无法调用管理员接口，停用账号不能继续操作。
- [ ] 已有 Windows 商品能够预览、编辑并导出，关联笔记完整。
- [ ] 重启 Web 与 Worker 后能继续看到任务状态，不会自动重复付费提交。
- [ ] 图片与文件在容器重建后仍存在；MySQL 没有暴露公网 3306。
- [ ] 已完成一份数据库、文件及配置的异机备份，并做过恢复测试。
- [ ] 已记录当前交付版本、实际主机规格、接口限额与测试人数。

本指南不代表已在你的服务器完成部署，也不代表已经通过几百人并发压测。应以服务器实际运行、权限验收和任务压测结果决定开放范围。
