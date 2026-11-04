#!/usr/bin/env bash
# Linux deployment and maintenance. UTF-8, LF, no BOM.
set -Eeuo pipefail
ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
CONFIG="$ROOT_DIR/.deploy.env"
COMPOSE_FILES=(-f "$ROOT_DIR/compose.yaml")
ACTION=deploy
DOMAIN_ARG=''
PORT_ARG=''
IP_ARG=''
DOMAIN_SET=0

fail() { printf '\n错误：%s\n' "$*" >&2; exit 1; }
info() { printf '\n▶ %s\n' "$*"; }
usage() {
  cat <<'HELP'
红薯雷达 Linux 一键部署

  bash deploy.sh                     安装并启动，按提示填域名（可跳过）
  bash deploy.sh status              查看运行状态
  bash deploy.sh logs                查看最近日志
  bash deploy.sh restart             重启本项目
  bash deploy.sh stop                停止本项目，保留数据
  bash deploy.sh backup              备份数据库和配置
  bash deploy.sh url                 显示访问地址与首次设置口令

可选参数：--domain radar.example.com  --ip 服务器公网IP  --port 8765
无域名用IP和8765端口测试；填写域名后自动配置HTTPS（需解析域名并放行80/443）。
自动识别TencentOS、OpenCloudOS、CentOS及Ubuntu/Debian；已有Docker会优先复用。
HELP
}

while (($#)); do
  case "$1" in
    deploy|status|logs|restart|stop|backup|url) ACTION="$1"; shift ;;
    --domain) (($# >= 2)) || fail '--domain 缺少域名'; DOMAIN_ARG="$2"; DOMAIN_SET=1; shift 2 ;;
    --port) (($# >= 2)) || fail '--port 缺少端口'; PORT_ARG="$2"; shift 2 ;;
    --ip) (($# >= 2)) || fail '--ip 缺少IP'; IP_ARG="$2"; shift 2 ;;
    --help|-h) usage; exit 0 ;;
    *) fail "未知参数：$1；运行 bash deploy.sh --help 查看说明" ;;
  esac
done

validate_domain() {
  local label
  local -a labels
  [[ "$1" == *.* && ${#1} -le 253 && ! "$1" =~ ^[0-9.]+$ && "$1" != *..* ]] || return 1
  local IFS=.
  read -ra labels <<< "$1"
  for label in "${labels[@]}"; do
    [[ ${#label} -le 63 && "$label" =~ ^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?$ ]] || return 1
  done
  [[ "$1" != *. ]]
}
validate_port() {
  [[ "$1" =~ ^[0-9]{1,5}$ ]] && ((10#$1 >= 1024 && 10#$1 <= 65535))
}
validate_ip() {
  local octet
  local -a octets
  [[ "$1" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || return 1
  local IFS=.
  read -ra octets <<< "$1"
  for octet in "${octets[@]}"; do ((10#$octet <= 255)) || return 1; done
}

[[ -z "$DOMAIN_ARG" ]] || validate_domain "$DOMAIN_ARG" || fail '域名格式不正确；只填域名，不带https://或路径'
[[ -z "$PORT_ARG" ]] || validate_port "$PORT_ARG" || fail '端口应为1024～65535的整数'
[[ -z "$IP_ARG" ]] || validate_ip "$IP_ARG" || fail '请填写有效的公网IPv4地址'
[[ "$(uname -s)" == Linux ]] || fail '请把部署包上传到Linux服务器后运行；Windows请使用start.bat'
[[ -f "$ROOT_DIR/app.py" && -f "$ROOT_DIR/frontend/dist/index.html" && -f "$ROOT_DIR/compose.yaml" ]] || fail '文件不完整，请解压完整部署包后重试'

if ((EUID != 0)); then
  command -v sudo >/dev/null || fail '请在服务器终端以root用户运行，或安装sudo后重试'
  ORIGINAL_ARGS=("$ACTION")
  ((DOMAIN_SET == 0)) || ORIGINAL_ARGS+=(--domain "$DOMAIN_ARG")
  [[ -z "$PORT_ARG" ]] || ORIGINAL_ARGS+=(--port "$PORT_ARG")
  [[ -z "$IP_ARG" ]] || ORIGINAL_ARGS+=(--ip "$IP_ARG")
  exec sudo bash "$ROOT_DIR/deploy.sh" "${ORIGINAL_ARGS[@]}"
fi
umask 077
cd -- "$ROOT_DIR"
trap 'printf "\n操作未完成（第%s行）。请检查上方错误；已有业务数据不会被删除。\n" "$LINENO" >&2' ERR

get_config() { if [[ -f "$CONFIG" ]]; then sed -n "s/^${1}=//p" "$CONFIG" | tail -n 1; fi; }
DOMAIN="$(get_config RADAR_DOMAIN)"
PORT="$(get_config RADAR_PORT)"
PUBLIC_IP="$(get_config RADAR_PUBLIC_IP)"
[[ -n "$PORT" ]] || PORT=8765
[[ -z "$DOMAIN" ]] || validate_domain "$DOMAIN" || fail '保存的域名格式错误，请检查.deploy.env'
validate_port "$PORT" || fail '保存的端口格式错误，请检查.deploy.env'
[[ -z "$PUBLIC_IP" ]] || validate_ip "$PUBLIC_IP" || fail '保存的IP格式错误，请检查.deploy.env'
((DOMAIN_SET == 0)) || DOMAIN="$DOMAIN_ARG"
[[ -z "$PORT_ARG" ]] || PORT="$PORT_ARG"
[[ -z "$IP_ARG" ]] || PUBLIC_IP="$IP_ARG"

source "$ROOT_DIR/linux_install.sh"

ensure_docker() {
  if ! command -v docker >/dev/null; then
    [[ "$ACTION" == deploy ]] || fail 'Docker或Compose尚未安装，请先运行 bash deploy.sh'
    radar_detect_system
    radar_install_engine
  fi
  if [[ "$ACTION" == deploy ]]; then
    radar_detect_system
    radar_ensure_plugins
  fi
  if ! docker info >/dev/null 2>&1; then
    if command -v systemctl >/dev/null; then systemctl start docker; fi
    docker info >/dev/null 2>&1 || fail 'Docker服务无法启动，请在面板检查Docker状态后重试'
  fi
  docker compose version >/dev/null || fail '缺少Docker Compose插件，请先通过面板安装'
  # Enable future daemon startup without restarting an existing daemon or containers.
  if command -v systemctl >/dev/null && [[ "$ACTION" == deploy ]]; then
    systemctl enable docker >/dev/null 2>&1 || true
  fi
}

configure() {
  if [[ ! -f "$CONFIG" && $DOMAIN_SET -eq 0 && -t 0 ]]; then
    printf '\n有域名可自动开启HTTPS；没有域名直接按回车，先通过IP测试。\n'
    read -r -p '域名（例如 radar.example.com，可留空）：' DOMAIN
    [[ -z "$DOMAIN" ]] || validate_domain "$DOMAIN" || fail '域名格式不正确'
    if [[ -z "$DOMAIN" && -z "$PUBLIC_IP" ]]; then
      read -r -p '服务器公网IPv4（可留空，稍后自行替换访问地址）：' PUBLIC_IP
      [[ -z "$PUBLIC_IP" ]] || validate_ip "$PUBLIC_IP" || fail 'IP格式不正确'
    fi
  fi
  local bind=0.0.0.0 public=''
  if [[ -n "$DOMAIN" ]]; then bind=127.0.0.1; public="https://$DOMAIN"; fi
  local pending
  pending="$(mktemp "$ROOT_DIR/.deploy.env.tmp.XXXXXX")"
  printf 'RADAR_DOMAIN=%s\nRADAR_PORT=%s\nRADAR_PUBLIC_IP=%s\nRADAR_BIND_IP=%s\nRADAR_PUBLIC_URL=%s\n' \
    "$DOMAIN" "$PORT" "$PUBLIC_IP" "$bind" "$public" > "$pending"
  chmod 600 "$pending"
  if [[ -f "$CONFIG" ]] && ! cmp -s "$CONFIG" "$pending"; then
    cp -p -- "$CONFIG" "$CONFIG.backup.$(date +%Y%m%d-%H%M%S)"
  fi
  mv -- "$pending" "$CONFIG"
}

select_compose() {
  COMPOSE_FILES=(-f "$ROOT_DIR/compose.yaml")
  [[ -z "$DOMAIN" ]] || COMPOSE_FILES+=(-f "$ROOT_DIR/compose.https.yaml")
}
dc() { docker compose --project-name red-potato-radar --env-file "$CONFIG" "${COMPOSE_FILES[@]}" "$@"; }

show_url() {
  local base
  if [[ -n "$DOMAIN" ]]; then base="https://$DOMAIN"; else base="http://${PUBLIC_IP:-服务器公网IP}:$PORT"; fi
  printf '\n访问地址：%s\n' "$base"
  if dc exec -T radar test -f /app/data/setup-token.txt >/dev/null 2>&1; then
    printf '首次设置口令（只用于创建第一个管理员，请勿分享）：\n'
    dc exec -T radar cat /app/data/setup-token.txt
    printf '\n打开上述网址，粘贴口令并设置你的管理员账号和密码。\n'
  else
    printf '请使用你已创建的账号登录。\n'
  fi
  if [[ -z "$DOMAIN" ]]; then
    printf 'IP方式为HTTP，仅建议先测试；正式使用请配置域名HTTPS。\n'
    printf '浏览器无法连接时，请在云服务器安全组放行TCP %s端口。\n' "$PORT"
  else
    printf '请确认域名已解析到服务器，云服务器安全组与防火墙放行TCP 80和443。\n'
  fi
}

backup_data() {
  local output snapshot_dir
  snapshot_dir="$ROOT_DIR/backups"
  mkdir -p -- "$snapshot_dir"
  chmod 700 "$snapshot_dir"
  output="$(mktemp "$snapshot_dir/radar-$(date +%Y%m%d-%H%M%S)-XXXXXX.db")"
  # SQLite online backup is safe while collection continues; don't copy live WAL files.
  dc exec -T radar python3 -c \
    "import sqlite3,tempfile,os,sys; f=tempfile.NamedTemporaryFile(delete=False); p=f.name; f.close(); s=sqlite3.connect('file:/app/data/monitor.db?mode=ro',uri=True,timeout=30); d=sqlite3.connect(p); s.backup(d); d.close(); s.close(); sys.stdout.buffer.write(open(p,'rb').read()); os.unlink(p)" > "$output"
  [[ -s "$output" ]] || fail '备份为空，请查看服务日志'
  cp -p -- "$CONFIG" "$output.env"
  printf '\n数据库（含商品、账号、设置）已备份到：%s\n' "$output"
  printf '浏览器会话和HTTPS证书保留在Docker数据卷中，本备份不包含它们。\n'
}

if [[ "$ACTION" != deploy && ! -f "$CONFIG" ]]; then fail '尚未部署，请先运行 bash deploy.sh'; fi
if [[ "$ACTION" == deploy ]]; then
  case "$(uname -m)" in x86_64|aarch64|arm64) ;; *) fail '仅支持64位x86或ARM服务器' ;; esac
  configure
fi
select_compose
ensure_docker
dc config --quiet

case "$ACTION" in
  deploy)
    info '构建应用（首次需要下载浏览器镜像，耗时取决于服务器网络）'
    # Build failure leaves existing containers running.
    dc build radar
    if [[ -n "$(dc ps --status running -q radar)" ]]; then backup_data; fi
    info '启动服务并配置自动重启'
    dc up -d --remove-orphans
    ready=0
    for ((attempt=0; attempt<90; attempt++)); do
      if dc exec -T radar python3 -c "import urllib.request; assert urllib.request.urlopen('http://127.0.0.1:8765/api/bootstrap', timeout=3).status == 200" >/dev/null 2>&1; then ready=1; break; fi
      sleep 2
    done
    if ((ready == 0)); then dc logs --tail 80 radar; fail '服务尚未就绪，请运行 bash deploy.sh logs 查看原因'; fi
    info '应用启动成功，业务数据保存在独立Docker数据卷中'
    show_url
    if [[ -n "$DOMAIN" ]]; then
      if command -v curl >/dev/null && curl --fail --silent --show-error --connect-timeout 5 --max-time 20 "https://$DOMAIN/api/bootstrap" >/dev/null; then
        printf '\nHTTPS访问验证成功。\n'
      else
        printf '\n应用已就绪，但HTTPS入口尚未验证成功。请核对域名解析和80/443端口，稍后再访问。\n'
      fi
    fi
    printf '\n管理命令：bash deploy.sh status | logs | restart | backup | stop\n'
    ;;
  status) dc ps ;;
  logs) dc logs --tail 120 ;;
  restart) dc restart; show_url ;;
  stop) dc stop; printf '服务已停止，所有数据保留。重新运行 bash deploy.sh 即可启动。\n' ;;
  backup) backup_data ;;
  url) show_url ;;
esac
