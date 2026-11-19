# Windows 服务器从 GitHub 更新

仓库：https://github.com/chensude/red-potato-radar-web ，默认分支 main。

## Windows 与 Linux 的功能一致

`start.bat`、`启动红薯雷达.bat`、`https.bat` 和更新后的自动启动，均启用多人工作区：邀请码注册、成员角色、个人研究/商品/笔记/文件隔离、管理员切换工作区、AI 封面和持久后台任务。Windows 默认使用 SQLite，不需要安装 MySQL；Linux 多人部署默认使用 MySQL。Windows 的默认后台并发为 2，Linux 默认 4，可通过 `RADAR_TASK_CONCURRENCY` 调整；并发承载能力不同，不裁剪业务功能。

一个启动窗口统一管理网页、后台任务和已配置的 HTTPS，不必再手动开启 Worker 窗口。任一进程异常退出会报错并停止本项目其他进程，不会结束其他网站。关闭启动窗口会停止本项目；不是开机自启服务。正在执行的远程请求可能已扣费，重启不会自动重提执行中的付费任务，需核对后手动继续。尚未执行的队列任务仍会继续处理。

首次启用前请关闭旧窗口。程序检查旧网页/Worker 文件锁，对原 `data/monitor.db` 做一致性快照，保存在 `data/backups/before-windows-multiuser-*.db`，再启用独立工作区。原共享内容归首位管理员（管理员中 ID 最小的账号），其他原账号进入各自空工作区；原图片和文件不移动、不删除。管理员可切换查看成员数据。数据库快照不包含外部图片/密钥，请另外备份整个 `data` 目录，勿公开分享。

若环境变量曾设置 `RADAR_MULTIUSER=0`，请先移除，启动器会明确拒绝回到旧共享模式。`--check` 只检查依赖，不启用或迁移数据。直接运行 `app.py` 不等于完整 Windows 启动器；日常仍使用原 BAT 文件。

现有 CentOS 指南中的 SQLite→MySQL 迁移工具只支持旧共享数据库；已经启用的 Windows 多人工作区不能直接套用该单库迁移命令。迁移前应保留完整数据备份，另行迁移所有工作区数据库和文件。

## 已部署的服务器：只需首次放入更新工具

1. 把 `update.bat` 和 `update_windows.py` 放在服务器包含 `app.py` 的项目目录。
2. 服务器需要 Git for Windows：https://git-scm.com/download/win 。安装后重新打开窗口。
3. 关闭原来运行红薯雷达的启动窗口。如果用了计划任务，请先停止该任务。
4. 双击 `update.bat`。首次访问私有仓库时，按 Git 弹出的页面授权有仓库访问权的 GitHub 账号；后续复用系统凭据，不把密码写进脚本。
5. 工具下载 main 分支，备份原代码和 SQLite 数据库，更新代码及已构建前端，复用或补齐依赖后启动服务。保留这个窗口运行。

后续修改和测试完成、提交并推送仓库后，服务器只需关闭旧启动窗口，再双击 `update.bat`。不需要逐个复制代码，也不需要安装 Node.js。推送本身不会自动触发服务器部署。

`https.bat` 只启动当前目录中的程序，不会下载更新。若启动时提示缺少 `frontend/dist/index.html`，请关闭报错窗口，在同一项目目录运行 `update.bat` 补齐网页文件。已经配置过 HTTPS 的项目，更新后会自动沿用原配置；需要手动启动时，再运行该目录的 `https.bat`。

更新工具会检查已安装文件是否存在，即使版本号相同也会补齐缺失的运行文件。启动窗口会显示实际启动目录和缺失文件的完整路径，便于识别旧快捷方式是否指向另一份目录。

## 数据和失败处理

- `data`、`.venv`、浏览器 Profile、Webhook、账号数据库、离线依赖包均不从仓库覆盖。
- 更新只接收明确允许的 Python 运行文件、前端构建产物和启动脚本。
- 备份保存在项目 `.updates/backups/时间-版本号/`，含被替换代码及 `monitor.db`，不能上传或公开分享。
- 运行中的服务持有文件锁，工具拒绝覆盖，避免新旧代码混用。
- 下载失败不会改代码。复制或依赖检查失败会恢复本次替换的代码；新依赖已经成功安装的部分保留，不尝试卸载共享包。
- 自动启动后的业务异常需要查看日志并人工恢复；本工具不承诺自动回退数据库迁移。不属于后台常驻服务或计划任务安装器。
- 自定义了端口、数据目录或 HTTPS 参数的部署，运行 `update.bat --no-start`，再用原启动方式启动；此工具默认备份和检测项目 `data` 目录。

## 本地发布

本地仓库在 `D:\AI\workspace\claude\AI\red-potato-radar-web`。前端修改后先运行构建，再提交 `frontend/dist` 和源代码。提交前检查差异，测试通过后推送 main；账号和业务数据始终排除。

参考：[GitHub 添加本地项目](https://docs.github.com/en/migrations/importing-source-code/using-the-command-line-to-import-source-code/adding-locally-hosted-code-to-github)、[Git Credential Manager](https://github.com/git-ecosystem/git-credential-manager/blob/main/docs/usage.md)。
