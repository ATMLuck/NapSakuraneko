# Linux 服务器从零部署指南

[返回 README](../README.md) · [构建脚本](../build.sh) · [独立 Compose](../deploy/compose.quick.yaml) · [外部文件 Compose](../compose.server.yaml) · [升级脚本](../upgrade.sh)

本文档面向无桌面 Linux `x86_64` 服务器，分别提供**由本项目拉起双容器（NapSakuraneko + AstrBot）**与**加入已有 AstrBot 容器**两种完整部署流程。

> **分发与端口约定**
> - 本仓库不分发公开 Docker 镜像与 QQ 安装包，需通过 [build.sh](../build.sh) 在本机构建，或从同架构受控主机导入该脚本导出的 `./.temp/napsakuraneko-<version>.tar`。
> - OneBot 11 反向 WebSocket 端口 `6199` **仅在 Docker 容器网络内通信，不发布到宿主机**。
> - 独立部署清单 [deploy/compose.quick.yaml](../deploy/compose.quick.yaml) 直接映射宿主机端口（`6960` / `16185`）；外部文件清单 [compose.server.yaml](../compose.server.yaml) 默认仅绑定宿主机回环地址 `127.0.0.1`。

## 部署方式选型

| 场景 | 推荐清单 | 配置管理方式 | 适用对象 |
| --- | --- | --- | --- |
| **方式一：由本项目拉起双容器** | [deploy/compose.quick.yaml](../deploy/compose.quick.yaml)（`--profile pair`） | `managed`（WebUI 托管配置） | 服务器上尚无 AstrBot，希望一次拉起 NapSakuraneko 与原版 AstrBot |
| **方式二（方案 2A）：加入已有 AstrBot（推荐）** | [deploy/compose.quick.yaml](../deploy/compose.quick.yaml) + 外部网络覆盖文件 | `managed`（WebUI 托管配置） | 已有运行中的 AstrBot，希望保留 WebUI 配置管理与后续一键源码升级体验 |
| **方式二（方案 2B）：加入已有 AstrBot（只读文件模式）** | [compose.server.yaml](../compose.server.yaml) | `file`（宿主机只读配置 + 外部密钥卷） | 要求禁止通过 WebUI 编辑配置、由宿主机严格只读管控配置与回环访问 |

---

<a id="prerequisites"></a>

## 一、通用前置准备（两种方式共用）

### 1. 检查服务器环境

需要 **Linux `x86_64` (`linux/amd64`)** 主机，并安装以下工具：

- 基础依赖：`git`、`bash`、`curl`、`python3`（构建需 3.7+，使用 [upgrade.sh](../upgrade.sh) 需 3.9+）、`sha256sum`（`coreutils`）、`tar`、`gzip`、`flock`
- 容器依赖：Docker Engine、Docker Buildx、Docker Compose v2

执行检查：

```bash
uname -m
docker version --format '{{.Server.Os}}/{{.Server.Arch}} {{.Server.Version}}'
docker buildx version
docker compose version
```

确认输出架构为 `linux/amd64`。

### 2. 获取源码并准备本地镜像（二选一）

#### 方式 A：在服务器直接联网构建（推荐）

```bash
git clone https://github.com/ATMLuck/NapSakuraneko.git
cd NapSakuraneko

# 可选：若无法访问默认 Ubuntu 镜像或软件源，在构建前指定可信镜像与 APT 源
# export NS_BASE=ubuntu:24.04
# export NS_APT_MIRROR=https://mirrors.tuna.tsinghua.edu.cn/ubuntu

bash build.sh
```

[build.sh](../build.sh) 每次从腾讯官方接口获取固定版本的 Linux QQ（amd64）安装包并校验 SHA-256，编译通过后：
- 本机 Docker 会生成 `napsakuraneko:1.0.0` 和 `napsakuraneko:quick` 两个指向同一镜像的标签；
- 同步在 `./.temp/napsakuraneko-1.0.0.tar` 导出一份离线镜像归档（内含 Linux QQ，**请勿公开分发**）；
- 脚本退出时自动清理临时下载的 `.deb` 安装包。

#### 方式 B：在同架构受控机器构建后离线导入

1. 在构建机（Linux `x86_64` 或 WSL2）运行 `bash build.sh`，获取 `./.temp/napsakuraneko-1.0.0.tar`。
2. 在目标服务器克隆仓库（确保包含 [deploy/compose.quick.yaml](../deploy/compose.quick.yaml)、[deploy/seccomp-qq.json](../deploy/seccomp-qq.json) 等部署文件），并将 `.tar` 归档安全传输到服务器私有目录。
3. 在服务器导入并核对镜像：

```bash
docker load -i napsakuraneko-1.0.0.tar
docker image inspect napsakuraneko:1.0.0 --format '{{.Id}} {{.Os}}/{{.Architecture}}'
```

`docker load` 会自动同时恢复 `napsakuraneko:1.0.0` 和 `napsakuraneko:quick` 标签。

### 3. 防火墙与反向代理基线

- [deploy/compose.quick.yaml](../deploy/compose.quick.yaml) 直接映射宿主机 `6960`（WebUI）及 `--profile pair` 下的 `16185`（AstrBot）。公网服务器务必通过防火墙或云安全组限制访问来源 IP。
- 生产环境建议前置 HTTPS 反向代理：保持根路径转发、透传原始 `Host` 头，并由可信代理覆写 `X-Forwarded-Proto: https`。

---

<a id="pair-deployment"></a>

## 二、方式一：由本项目拉起双容器（全新部署，推荐）

本方式使用 [deploy/compose.quick.yaml](../deploy/compose.quick.yaml) 的 `--profile pair` 同时拉起 `napsakuraneko` 与原版 `astrbot`。客户端使用 [config/standalone.example.json](../config/standalone.example.json) 作为默认托管配置，所有运行参数均在 WebUI 管理；编排不会修改 AstrBot 的平台、令牌或模型配置。

### 步骤 1：（可选）将 AstrBot 数据改为宿主机指定目录

清单默认将 AstrBot 数据保存在 Docker 命名卷 `astrbot_data`（临时目录 `/AstrBot/data/temp` 使用 128 MiB tmpfs）。如果希望改为挂载宿主机目录（例如 `/opt/astrbot/data`），请**不要直接修改仓库内的清单文件**（避免影响后续 [upgrade.sh](../upgrade.sh) 升级），而是创建一个位于稳定绝对路径的 Compose 覆盖文件：

```bash
mkdir -p /opt/astrbot/data "$HOME/.local/share/napsakuraneko"
cat <<'EOF' > "$HOME/.local/share/napsakuraneko/compose.astrbot-data.yaml"
services:
  astrbot:
    volumes: !override
      - /opt/astrbot/data:/AstrBot/data
EOF
```

启用该覆盖文件时，后续所有 `docker compose` 命令在 `-f deploy/compose.quick.yaml` 之后追加 `-f "$HOME/.local/share/napsakuraneko/compose.astrbot-data.yaml"` 即可。不需要自定义目录可跳过此步。

### 步骤 2：拉取 AstrBot 镜像并启动双容器

在仓库根目录执行：

```bash
export NS_CLIENT_IMAGE=napsakuraneko:1.0.0
# 可选：自定义宿主机映射端口（默认 WebUI 6960，AstrBot 16185）
# export NS_WEBUI_PORT=6960
# export NS_ASTRBOT_PORT=16185
# 可选：若清单锁定的默认 AstrBot 镜像摘要无法拉取，可指定已审核的镜像标签
# export NS_ASTRBOT_IMAGE=soulter/astrbot:latest

# 仅拉取 AstrBot 镜像（napsakuraneko 固定使用本地镜像，pull_policy: never）
docker compose -f deploy/compose.quick.yaml --profile pair pull astrbot

# 启动双容器并等待健康检查通过
docker compose -f deploy/compose.quick.yaml --profile pair up -d --no-build --pull never --wait

# 核对运行与健康状态
docker compose -f deploy/compose.quick.yaml --profile pair ps
```

### 步骤 3：初始化 NapSakuraneko WebUI 管理员

在本人私密终端查看容器日志中的一次性引导码（**切勿分享、录屏或转发包含引导码或二维码的日志**）：

```bash
docker logs napsakuraneko
```

1. 浏览器访问 `http://<服务器IP>:6960/`（若调整了 `NS_WEBUI_PORT` 请替换为对应端口）。
2. 输入日志打印的 128-bit 一次性引导码，创建唯一管理员账号（用户名 3–32 位 ASCII 字母/数字/下划线/短横线；密码至少 10 个字符且不超过 256 字节，建议存入密码管理器）。

### 步骤 4：扫码登录并持久化绑定 QQ

1. 登录 WebUI 进入「总览」，等待二维码就绪（也可在私密终端执行 `docker logs -f napsakuraneko` 直接扫描终端输出的字符二维码）。
2. 使用目标 QQ 手机端扫码并确认登录。本项目仅支持**扫码**与**单账号快速登录确认**，不接收 QQ 密码或短信验证码。
3. 首次登录成功后会自动将当前 UIN 绑定到状态卷。确认总览状态显示 `bridge=true`、`online=true`、`identity=matched`。
   - 此时显示 `wsState=waiting_token`、`ready=false` 属正常状态（尚未设置 OneBot 令牌与白名单）。

### 步骤 5：在 AstrBot 创建 OneBot v11 平台

1. 浏览器打开 `http://<服务器IP>:16185/`（默认 `NS_ASTRBOT_PORT=16185`），完成 AstrBot 管理员初始化。
2. 进入 AstrBot「机器人 / 平台管理」，新增 **OneBot v11 (`aiocqhttp`)** 适配器：
   - **反向 WebSocket 监听地址**：`0.0.0.0`
   - **监听端口**：`6199`（仅容器内网通信，无需映射到宿主机）
   - **反向 WebSocket 令牌 (`ws_reverse_token`)**：先留待下一步填入与 NapSakuraneko 一致的令牌。

### 步骤 6：在 NapSakuraneko 配置反向 WS、令牌与白名单

1. 回到 NapSakuraneko WebUI，打开「运行配置」：
   - **反向 WebSocket 地址**：保持默认 `ws://astrbot:6199/ws`（双容器位于同一 Compose 网络，按服务名 `astrbot` 自动解析）。
   - **OneBot 令牌**：点击「生成随机令牌」（由浏览器本地生成 32 字节 / 64 位十六进制随机串）→ 点击「复制令牌」→ 粘贴到 AstrBot 的 `ws_reverse_token` 中并保存启用 AstrBot 平台。
   - **访问范围（白名单）**：默认私聊和群聊白名单均为空且全量关闭。按需添加允许交互的私聊 QQ 号或群号（建议先放行单个测试对象验证，不要用全量开关排障）。
2. 输入 NapSakuraneko WebUI 管理员密码并点击「保存」。

### 步骤 7：重启客户端生效并验收

「运行配置」修改后**在重启客户端后生效**：

1. 进入 WebUI「运行日志」点击「重启」（输入管理员密码确认），或在宿主机执行 `docker restart napsakuraneko`。
2. 重启后旧 WebUI 会话会失效，重新登录管理端，并按提示确认 QQ 快速登录（或重新扫码）。
3. 核对连通性与就绪状态：

```bash
docker exec napsakuraneko napsakuraneko status --json
docker exec napsakuraneko napsakuraneko doctor --json
```

验收判据：
- `bridge=true`、`online=true`、`identity=matched`、`storageHealthy=true`
- `wsState=connected`、`wsGeneration > 0`、`heartbeatsWritten` 随心跳增长
- 开放至少一个会话后 `ready=true`（`docker exec napsakuraneko napsakuraneko status --ready` 返回退出码 `0`），且 AstrBot 侧显示 OneBot 平台已连接。

---

<a id="existing-astrbot"></a>

## 三、方式二：加入已有 AstrBot 容器

根据运维偏好，接入已有 AstrBot 可选以下两种方案：
- **方案 2A（推荐）**：继续使用独立托管清单 [deploy/compose.quick.yaml](../deploy/compose.quick.yaml)，通过外部网络覆盖文件接入已有 AstrBot 网络；全程可在 WebUI 管理配置，并与 [upgrade.sh](../upgrade.sh) 完全兼容。
- **方案 2B（可选）**：使用根目录 [compose.server.yaml](../compose.server.yaml) 的只读外部文件模式，禁止通过 WebUI 修改配置，默认只将 `6960` 绑定到宿主机回环 `127.0.0.1`。

### 方案 2A（推荐）：独立托管模式 + 外部网络覆盖文件

#### 步骤 1：核实已有 AstrBot 的容器名与 Docker 网络

将 `<astrbot容器名>` 替换为服务器上实际运行的 AstrBot 容器名：

```bash
docker ps --format '{{.Names}}\t{{.Image}}\t{{.Ports}}'
docker inspect <astrbot容器名> --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} (aliases={{$v.Aliases}}){{println}}{{end}}'
```

记录输出中的 **Docker 网络名**（例如 `astrbot_default` 或 `astrbot_astrbot_network`）及容器名/服务别名。

> **如果已有 AstrBot 运行在默认 `bridge` 网络**
> Docker 默认 `bridge` 网络**不支持按容器名自动 DNS 解析**（填写 `ws://astrbot:6199/ws` 会解析失败）。若查出它仅位于 `bridge` 网络，请新建一个自定义 bridge 网络并将已有容器接入（不会重启已有 AstrBot）：
> ```bash
> docker network create astrbot-shared
> docker network connect astrbot-shared <astrbot容器名>
> ```
> 随后在下一步将外部网络名填为 `astrbot-shared`。
> （若已有 AstrBot 使用 `network_mode: host` 或部署在另一台服务器，则无需挂入同一 Docker 网络，直接跳过步骤 2 按默认独立方式启动客户端，并在 WebUI 填写可达的 `ws://` / `wss://` 地址即可；注意容器内的 `127.0.0.1` 指向客户端自身，不是宿主机。）

#### 步骤 2：编写稳定路径的外部网络覆盖文件

不要仅在启动后手工执行 `docker network connect`，否则容器重建或执行 [upgrade.sh](../upgrade.sh) 时网络连接会丢失或触发布局校验失败。请在稳定绝对路径创建覆盖文件：

```bash
mkdir -p "$HOME/.local/share/napsakuraneko"
cat <<'EOF' > "$HOME/.local/share/napsakuraneko/compose.existing-net.yaml"
services:
  napsakuraneko:
    networks:
      - astrbot_existing

networks:
  astrbot_existing:
    external: true
    name: <替换为第1步查到的已有AstrBot网络名>
EOF
```

*(要求该外部网络具备外网出站能力，供 Linux QQ 访问腾讯服务器；若该已有网络为 `internal` 隔离网络，请在 `napsakuraneko.networks` 中同时保留 `default` 与 `astrbot_existing`。)*

#### 步骤 3：仅启动 NapSakuraneko 容器

在仓库根目录执行（务必将 `deploy/compose.quick.yaml` 放在第一个 `-f`，确保相对路径 `./seccomp-qq.json` 正确解析）：

```bash
export NS_CLIENT_IMAGE=napsakuraneko:1.0.0
# 可选：自定义宿主机 WebUI 端口（默认 6960）
# export NS_WEBUI_PORT=6960

docker compose \
  -f "$PWD/deploy/compose.quick.yaml" \
  -f "$HOME/.local/share/napsakuraneko/compose.existing-net.yaml" \
  up -d --no-build --pull never --wait

docker compose \
  -f "$PWD/deploy/compose.quick.yaml" \
  -f "$HOME/.local/share/napsakuraneko/compose.existing-net.yaml" \
  ps
```

#### 步骤 4：初始化管理员、扫码绑定 QQ 并对接 AstrBot

1. 按「方式一」的步骤 3、步骤 4 查看 `docker logs napsakuraneko`，打开 `http://<服务器IP>:6960/` 创建管理员并扫码绑定 QQ。
2. 在已有 AstrBot 中检查或新建 **OneBot v11 (`aiocqhttp`)** 平台，监听 `0.0.0.0:6199`（若 `6199` 已被其他协议端占用，改用空闲端口并在下一项同步调整），确认反向 WebSocket 令牌（避免覆盖其他业务在用的配置）。
3. 在 NapSakuraneko WebUI →「运行配置」中填写：
   - **反向 WebSocket 地址**：`ws://<AstrBot容器名或服务别名>:6199/ws`
   - **OneBot 令牌**：输入与 AstrBot 平台一致的令牌（或点击「生成随机令牌」后复制填入 AstrBot）
   - **访问范围（白名单）**：填入允许交互的私聊 QQ 号 / 群号
4. 输入管理员密码保存，在「运行日志」点击「重启」（或 `docker restart napsakuraneko`），重新登录并按「方式一」步骤 7 验收。

---

### 方案 2B（可选）：使用 `compose.server.yaml` 的只读外部文件模式

若希望由宿主机以只读文件和独立密钥卷严格管控配置（禁用 WebUI 编辑运行配置），并默认仅把 WebUI 监听在 `127.0.0.1:6960`（配合 SSH 隧道或本机反向代理），可按以下步骤使用 [compose.server.yaml](../compose.server.yaml)。

#### 步骤 1：声明环境变量并准备外部卷

```bash
umask 077
export ROOT="$PWD"
export INSTANCE=ns-prod
export RUNTIME="$HOME/.local/share/napsakuraneko/$INSTANCE"
mkdir -p "$RUNTIME" && chmod 700 "$RUNTIME"

export NS_CLIENT_IMAGE=napsakuraneko:1.0.0
export NS_CLIENT_SETUP=file
export NS_ASTRBOT_NETWORK=<已有AstrBot外部网络名>
export NS_PROFILE_VOLUME="${INSTANCE}-qq"
export NS_SECRET_VOLUME="${INSTANCE}-key"
export NS_CLIENT_CONFIG="$RUNTIME/config.json"
export NS_SECCOMP_PROFILE="$ROOT/deploy/seccomp-qq.json"
export NS_WEBUI_BIND=127.0.0.1        # 如需宿主机直连可改为 0.0.0.0
export NS_WEBUI_PORT=6960
export NS_RESTART_POLICY=on-failure   # 默认 no，按需调整

docker volume create "$NS_PROFILE_VOLUME"
docker volume create "$NS_SECRET_VOLUME"
```

#### 步骤 2：离线写入 OneBot 令牌到外部密钥卷

文件模式下，核心以非 root 用户 `UID/GID 11001` 只读加载 `/run/secrets/onebot_token`。以下命令通过标准输入离线写入，避免明文进入命令行参数或日志：

```bash
(
  set +x
  read -r -s -p '输入与 AstrBot 完全一致的 OneBot 令牌，回车确认: ' token || exit 1
  printf '\n' >&2
  test -n "$token" || { echo '令牌不能为空' >&2; exit 1; }
  printf %s "$token" | docker run --rm -i --network none --user 0:0 --entrypoint /bin/sh \
    -v "$NS_SECRET_VOLUME:/keys" "$NS_CLIENT_IMAGE" -ec '
      umask 077
      set -C
      test ! -e /keys/onebot_token
      cat > /keys/onebot_token
      chown 11001:11001 /keys/onebot_token
      chmod 0400 /keys/onebot_token'
)
```

验证容器运行用户可读（不打印内容）：

```bash
docker run --rm --network none --entrypoint /bin/sh \
  -v "$NS_SECRET_VOLUME:/run/secrets:ro" "$NS_CLIENT_IMAGE" \
  -ec 'test "$(id -u)" = 11001 && test -r /run/secrets/onebot_token && test -s /run/secrets/onebot_token && echo readable'
```

#### 步骤 3：准备并离线校验只读配置文件

从 [config/server.example.json](../config/server.example.json) 创建私有工作副本，切勿直接修改仓库样例：

```bash
install -m 0600 "$ROOT/config/server.example.json" "$RUNTIME/config.edit.json"
```

编辑 `$RUNTIME/config.edit.json`，重点核对：
- `network.websocketClients[0].url`：改为 `ws://<AstrBot容器名或服务别名>:6199/ws`（`tokenFile` 保持 `/run/secrets/onebot_token`）；
- `access.privateUins` / `access.groupUins`：冷启动建议先保持空数组，核验身份与连接后再开放授权会话；
- `account.expectedUin`：留空则首次扫码后动态绑定，填入具体十进制 QQ 号则锁定为该账号且禁止解绑。

安装为只读配置并用容器内命令离线校验：

```bash
sudo install -o 11001 -g 11001 -m 0400 "$RUNTIME/config.edit.json" "$NS_CLIENT_CONFIG"
docker run --rm --network none --entrypoint /usr/local/bin/napsakuraneko \
  -e NS_CLIENT_SETUP=file \
  --mount "type=bind,src=$NS_CLIENT_CONFIG,dst=/etc/napsakuraneko/config.json,readonly" \
  -v "$NS_SECRET_VOLUME:/run/secrets:ro" "$NS_CLIENT_IMAGE" \
  check-config --config /etc/napsakuraneko/config.json
```

确认输出 `Configuration valid` 后再启动。

#### 步骤 4：启动客户端并完成登录

```bash
docker compose -p "$INSTANCE" -f "$ROOT/compose.server.yaml" up -d --no-build --pull never --wait napsakuraneko
docker logs napsakuraneko
```

若保持 `NS_WEBUI_BIND=127.0.0.1`，可在本地电脑建立 SSH 隧道后访问 `http://127.0.0.1:16960/`：

```bash
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:16960:127.0.0.1:6960 user@<服务器IP>
```

> **后续更新只读配置**：`$NS_CLIENT_CONFIG` 属主为 `11001:11001` 且权限为 `0400`，且单文件只读 bind mount 在宿主机原子替换后可能仍指向旧 inode。请先编辑可写副本 `$RUNTIME/config.edit.json`，按步骤 3 重新执行 `sudo install -o 11001 -g 11001 -m 0400 "$RUNTIME/config.edit.json" "$NS_CLIENT_CONFIG"` 与离线 `check-config` 校验通过后，再重建客户端容器使其生效：
> ```bash
> docker compose -p "$INSTANCE" -f "$ROOT/compose.server.yaml" \
>   up -d --no-deps --force-recreate --no-build --pull never napsakuraneko
> ```

---

<a id="operations"></a>

## 四、日常运维、数据卷与升级速查

1. **停机勿删卷**：停止服务使用 `docker compose ... down`，**严禁追加 `-v`**，否则会永久删除 `qq_profile`（QQ 资料卷）、`state`（SQLite、管理员、账号绑定与托管配置）及 `astrbot_data` 卷。
2. **一卷一账号独占**：严禁让两个容器同时挂载同一份 `qq_profile` 或 `state` 卷。单容器只服务单个 QQ 账号，换号须先在 WebUI 经管理员密码复核执行「解绑」，停机后更换新的独占 `qq_profile` 卷再登录。
3. **关机与重启策略**：[deploy/compose.quick.yaml](../deploy/compose.quick.yaml) 采用 `restart: on-failure`——在 WebUI 点击「关机」后容器正常退出并保持停止，不会自动拉起；需在宿主机执行 `docker compose ... start napsakuraneko` 恢复。宿主机重启后同样需要手动拉起或交由 systemd 等主机服务管理器托管。
4. **宿主机源码升级与回滚**：后续发布新正式版本后，在服务器原仓库目录执行：
   ```bash
   bash upgrade.sh --check
   bash upgrade.sh
   ```
   升级过程会先在无网络临时容器验证候选镜像，通过后再备份卷并切换客户端，不重启 AstrBot。需要回退时执行 `bash upgrade.sh --rollback`。首次成功升级后，日常 Compose 操作应改用持久化参数文件（若当前终端曾手工导出 `COMPOSE_FILE`、`COMPOSE_PROJECT_NAME` 或 `COMPOSE_PROFILES`，请先执行 `unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES` 或新开终端，避免外层环境变量覆盖 `deployment.env`）：
   ```bash
   docker compose --env-file "$HOME/.local/share/napsakuraneko/deployment.env" ps
   ```
