#!/usr/bin/env bash
# Sourced by deploy.sh. Engine installation follows Tencent Cloud's OS-specific guide.
radar_detect_system() {
  [[ -f /etc/os-release ]] || fail '无法识别服务器系统，请提供 cat /etc/os-release 的结果'
  . /etc/os-release
  RADAR_OS_ID="${ID,,}"
  RADAR_OS_VERSION="${VERSION_ID:-}"
  RADAR_OS_CODENAME="${UBUNTU_CODENAME:-${VERSION_CODENAME:-}}"
  info "检测到系统：${PRETTY_NAME:-$ID}"
}

radar_rpm_command() {
  if command -v dnf >/dev/null; then printf dnf; elif command -v yum >/dev/null; then printf yum; else fail '系统缺少dnf/yum包管理器'; fi
}

radar_install_engine() {
  local pkg
  case "$RADAR_OS_ID" in
    tencentos|tlinux|tencent)
      pkg="$(radar_rpm_command)"
      "$pkg" install -y ca-certificates curl
      if [[ "$RADAR_OS_VERSION" == 4* ]]; then
        # TencentOS 4 is independently maintained; never map it to CentOS 4.
        "$pkg" install -y moby || "$pkg" install -y docker
      elif [[ "$RADAR_OS_VERSION" == 3* ]]; then
        if ! "$pkg" install -y docker-ce --nobest; then
          "$pkg" install -y tencentos-release-docker-ce
          "$pkg" install -y docker-ce --nobest
        fi
      elif [[ "$RADAR_OS_VERSION" == 2* ]]; then
        "$pkg" install -y docker-ce
      else
        fail '此TencentOS版本尚未适配，请提供 cat /etc/os-release 的结果'
      fi
      ;;
    opencloudos)
      pkg="$(radar_rpm_command)"
      "$pkg" install -y ca-certificates curl
      if [[ "$RADAR_OS_VERSION" == 9* ]]; then
        "$pkg" install -y docker
      else
        radar_add_centos_repo "$pkg"
        "$pkg" install -y docker-ce --nobest
      fi
      ;;
    centos|rocky|almalinux)
      pkg="$(radar_rpm_command)"
      "$pkg" install -y ca-certificates curl
      radar_add_centos_repo "$pkg"
      "$pkg" install -y docker-ce docker-ce-cli containerd.io
      ;;
    ubuntu|debian)
      [[ -n "$RADAR_OS_CODENAME" ]] || fail '系统缺少发行版代号，请先安装Docker'
      export DEBIAN_FRONTEND=noninteractive
      apt-get update
      apt-get install -y ca-certificates curl
      install -m 0755 -d /etc/apt/keyrings
      curl --fail --show-error --location --retry 2 --connect-timeout 15 --max-time 90 \
        "https://download.docker.com/linux/$RADAR_OS_ID/gpg" -o /etc/apt/keyrings/docker.asc
      chmod a+r /etc/apt/keyrings/docker.asc
      cat > /etc/apt/sources.list.d/red-potato-docker.sources <<REPO
Types: deb
URIs: https://download.docker.com/linux/$RADAR_OS_ID
Suites: $RADAR_OS_CODENAME
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
REPO
      apt-get update
      apt-get install -y docker-ce docker-ce-cli containerd.io
      ;;
    *) fail "当前系统 $RADAR_OS_ID 未适配自动安装，请先通过服务器面板安装Docker后重试" ;;
  esac
}

radar_add_centos_repo() {
  local pkg="$1"
  if [[ "$pkg" == dnf ]]; then
    "$pkg" install -y dnf-plugins-core
    "$pkg" config-manager --add-repo=https://mirrors.cloud.tencent.com/docker-ce/linux/centos/docker-ce.repo
  else
    "$pkg" install -y yum-utils
    yum-config-manager --add-repo=https://mirrors.cloud.tencent.com/docker-ce/linux/centos/docker-ce.repo
  fi
}

radar_plugin_from_package() {
  local plugin="$1"
  case "$RADAR_OS_ID" in
    tencentos|tlinux|tencent|opencloudos|centos|rocky|almalinux)
      "$(radar_rpm_command)" install -y "docker-$plugin-plugin" ;;
    ubuntu|debian) apt-get install -y "docker-$plugin-plugin" ;;
    *) return 1 ;;
  esac
}

radar_download_plugin() {
  local plugin="$1" arch asset url checksum downloaded dest
  arch="$(uname -m)"
  case "$plugin:$arch" in
    compose:x86_64)
      asset=docker-compose-linux-x86_64
      checksum=7af95166a730b87e172d4fc9aefea8725d3c6c7327d59149267b452114ddb7d4 ;;
    compose:aarch64|compose:arm64)
      asset=docker-compose-linux-aarch64
      checksum=49082844b87f03cdcd5f5bbef1ba8c9c897b7a2dfb80cea18d61ec8ca6117e0c ;;
    buildx:x86_64)
      asset=buildx-v0.26.1.linux-amd64
      checksum=9451034b6ca5354e8bf88a2002a413aedabf110fd0f12ebb0b2f2cc241be8e41 ;;
    buildx:aarch64|buildx:arm64)
      asset=buildx-v0.26.1.linux-arm64
      checksum=b610d3c24836b2e7fecab5ef2c9466239a0f0156993a0406ea58943b87bff918 ;;
    *) fail '暂不支持此服务器架构' ;;
  esac
  if [[ "$plugin" == compose ]]; then
    url="https://github.com/docker/compose/releases/download/v2.39.4/$asset"
  else
    url="https://github.com/docker/buildx/releases/download/v0.26.1/$asset"
  fi
  command -v curl >/dev/null || fail '缺少curl，请先用服务器包管理器安装curl'
  downloaded="$(mktemp "$ROOT_DIR/.radar-plugin.XXXXXX")"
  info "软件源未提供$plugin，正在从Docker官方发布页下载并校验"
  if ! curl --fail --show-error --location --retry 2 --connect-timeout 15 --max-time 600 "$url" -o "$downloaded"; then
    fail "无法下载$plugin。请在服务器面板安装Docker的Compose与Buildx插件后重试。"
  fi
  printf '%s  %s\n' "$checksum" "$downloaded" | sha256sum --check --status || fail "$plugin 文件校验失败，未安装"
  dest="/usr/local/lib/docker/cli-plugins/docker-$plugin"
  install -d -m 0755 /usr/local/lib/docker/cli-plugins
  [[ ! -e "$dest" ]] || cp -p -- "$dest" "$dest.radar-backup.$(date +%Y%m%d-%H%M%S)"
  install -m 0755 "$downloaded" "$dest"
  rm -f -- "$downloaded"
}

radar_ensure_plugins() {
  if ! docker compose version >/dev/null 2>&1; then
    radar_plugin_from_package compose || true
    docker compose version >/dev/null 2>&1 || radar_download_plugin compose
  fi
  if ! docker buildx version >/dev/null 2>&1; then
    radar_plugin_from_package buildx || true
    docker buildx version >/dev/null 2>&1 || radar_download_plugin buildx
  fi
  docker compose version >/dev/null || fail 'Compose插件无法运行，请检查Docker版本'
  docker buildx version >/dev/null || fail 'Buildx插件无法运行，请检查Docker版本'
}
