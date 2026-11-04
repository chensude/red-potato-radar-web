# Linux一键部署：只需上传、解压、运行

## 你需要做的三步

1. 把 **red-potato-radar-linux.tar.gz** 上传到服务器的一个文件夹。
2. 打开服务器终端，进入上传文件所在的文件夹。
3. 粘贴运行：

```bash
tar -xzf red-potato-radar-linux.tar.gz
cd red-potato-radar
bash deploy.sh
```

脚本会按需请求sudo权限。**无需你手动安装Python、Node.js或浏览器。** 首次下载镜像、安装依赖可能需要几分钟或更久，取决于服务器网络。

有域名就按提示输入域名，例如 `radar.example.com`。请提前把域名解析到这台服务器，并在云服务器安全组及系统防火墙中放行 **TCP 80和443**。程序会启动Caddy自动申请及续期HTTPS证书。若已有宝塔/1Panel网站占用80/443，请先使用无域名方式测试，再由现有面板配置反向代理；不要停掉其他网站。

没有域名直接按回车，再输入服务器公网IP（也可跳过）。完成后通过 `http://服务器IP:8765` 访问。无法连接时，在云平台安全组与系统防火墙中放行 **TCP 8765**。这种方式是HTTP，适合先测试，正式共享请使用HTTPS。

最后终端会显示访问地址和**首次设置口令**。在网页中粘贴口令，设置管理员账号密码，然后在“设置 → 共享成员”创建其他人的账号。不使用统一默认密码。

## 以后只记住这几条

进入解压目录后运行：

```bash
bash deploy.sh status    # 查看状态
bash deploy.sh logs      # 查看日志
bash deploy.sh restart   # 重启
bash deploy.sh url       # 再次显示地址/首次口令
bash deploy.sh backup    # 在线备份数据库到backups文件夹
bash deploy.sh stop      # 停止服务，保留数据
```

服务器重启后，Docker服务与本项目自动恢复（你主动stop的容器除外）。**请保留解压目录**，Caddy会读取其中的配置文件。

## 适用范围与数据

- **腾讯云Linux不需要重装成Ubuntu。** 脚本自动识别TencentOS Server、OpenCloudOS、CentOS等系统，分别选择腾讯云文档对应的安装方式。TencentOS 4优先使用Moby，TencentOS 3使用Docker CE；优先复用已有Docker。也兼容Ubuntu/Debian。具体软件包能否获取仍受服务器版本、软件源与网络影响，不承诺所有历史Linux版本都能自动装好。
- Compose和Buildx优先从系统软件源安装；若缺少，则下载Docker官方固定版本并核对SHA-256，不使用随机第三方镜像站。已有组件可用时不替换。不关闭SELinux，不删除旧容器，不覆盖Docker守护进程配置。
- 服务端浏览器镜像使用与项目相同的Playwright版本，包含Chromium及系统依赖；前端已经构建，无需Node.js。
- 数据位于项目固定命名的Docker卷 `red-potato-radar_radar_data`，保留数据库、账号、设置及浏览器Profile。更新程序不删除该卷。禁止执行 `docker compose down -v` 或删除该数据卷。
- `backups`中的数据库包含账号密码哈希、Webhook等私有设置，文件权限仅限管理员；妥善保存，不上传到公开位置。在线备份包含数据库，不包含浏览器Profile及证书。需要完整迁移时应先停止服务，再由管理员迁移数据卷。
- Linux默认关闭可见浏览器兜底。**无法保证小红书允许服务器网络采集**，部署后仍需添加真实商品测试；验证码需要在服务端人工处理。本包不提供绕过验证的能力。
- IP/域名模式都支持多人登录共用数据；目前仍是一个采集服务、一个数据库。不要手动扩大采集服务副本数。
- 本包不包含你Windows电脑上的账号、Cookie或监控数据库。迁移已有数据需要单独备份导入。

## 重复运行和更新

重新运行 `bash deploy.sh` 会保留现有域名、端口及数据，先构建程序，成功后再更新本项目容器；运行中的旧数据库会先在线备份。更换域名：

```bash
bash deploy.sh --domain 新域名.example.com
```

无域名、指定端口示例：

```bash
bash deploy.sh --domain '' --ip 你的公网IP --port 8765
```

本项目不会自动修改云安全组或防火墙，不停止其他应用。如果80/443或8765已被其他程序使用，启动时会提示端口占用；可改端口或使用原有面板代理。

## 验证范围

部署脚本会自动检查应用接口是否启动，并在有域名时尝试验证HTTPS入口。交付前对脚本语法、配置、输入校验及模拟部署流程进行验证；尚未连接你的服务器进行真实Docker构建或验证公网访问。Docker镜像源和软件源必须能从你的服务器访问，受限网络可能导致下载失败，请把完整错误发回排查。

参考：[腾讯云安装Docker（按系统分类）](https://cloud.tencent.com/document/product/213/46000)、[TencentOS容器指南](https://cloud.tencent.com/document/product/1397/110965)、[Playwright容器](https://playwright.dev/python/docs/docker)、[Caddy自动HTTPS](https://caddyserver.com/docs/quick-starts/https)。
