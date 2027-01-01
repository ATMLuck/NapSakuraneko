<div align="center">

<img src="webui/src/assets/sakuraneko-avatar.webp" width="112" height="112" alt="NapSakuraneko" />

# NapSakuraneko v1.0.0

**面向无桌面 Linux 服务器的独立个人 QQ OneBot 11 协议端**

C++20 核心引擎 · 内置 Vue 3 管理控制台 · 原生对接 AstrBot

[![C++20](https://img.shields.io/badge/C%2B%2B-20-00599C?style=flat-square&logo=cplusplus&logoColor=white)](CMakeLists.txt)
[![Vue 3](https://img.shields.io/badge/WebUI-Vue%203%20%2B%20TS-4FC08D?style=flat-square&logo=vuedotjs&logoColor=white)](webui/package.json)
[![OneBot 11](https://img.shields.io/badge/Protocol-OneBot%2011%20Reverse%20WS-1687FA?style=flat-square)](https://github.com/botuniverse/onebot-11)
[![Platform](https://img.shields.io/badge/Platform-Linux%20x86__64%20Docker-2496ED?style=flat-square&logo=docker&logoColor=white)](compose.server.yaml)
[![License: MIT](https://img.shields.io/badge/License-MIT-F59E0B?style=flat-square)](LICENSE)

[核心特性](#核心特性) · [系统架构](#系统架构) · [协议与能力矩阵](#协议与能力矩阵) · [WebUI 控制台](#webui-控制台与安全机制) · [部署与配置概览](#部署与配置概览) · [目录结构](#仓库目录结构) · [开源协议](#开源协议)

</div>

---

## 项目简介

**NapSakuraneko** 是一个面向无桌面 Linux `x86_64` 服务器容器部署的个人 QQ [OneBot 11](https://github.com/botuniverse/onebot-11) 协议实现，重点面向与 [AstrBot](https://github.com/AstrBotDevs/AstrBot) 的协同部署与长期稳定运行。

项目采用**单容器单账号**与**核心/桥接解耦**的工程设计：

- **独立实现**：直接接入个人 Linux QQ 客户端，不依赖第三方协议端网关或中转实现，完整掌控登录态、消息映射与协议收发。
- **C++20 核心主导**：协议编解码、短消息 ID 映射、SQLite 持久化、会话访问控制、媒体校验、反向 WebSocket 重连以及 `6960` 端口 WebUI 服务与鉴权全部由单个 C++20 进程统一掌控；轻量 JS 桥接层仅负责与 QQ 客户端原生运行时交互。
- **开箱可运维**：支持空账号配置启动并在首次扫码登录后持久化绑定 UIN；内置鉴权保护的 WebUI 控制台与容器日志字符二维码输出，无需桌面环境即可完成登录、状态监控与故障诊断。

---

## 核心特性

- **OneBot 11 Universal 反向 WebSocket（WS / WSS）**
  - 支持 `X-Client-Role: Universal`、`X-Self-ID` 身份头与 `Authorization: Bearer <token>` 独立令牌文件鉴权。
  - 严格透传原始 `echo`（含存在性、类型与值），事件上报使用有序数组消息段并保证 `X-Self-ID`、`self_id` 与实际登录账号一致。
  - 内置指数退避重连与连接代次隔离，AstrBot 单独重启不影响 QQ 在线态，旧连接在途回执绝不串入新连接。
- **丰富的首版消息与交互能力**
  - 支持私聊与群聊文本收发、群 `@` 提及（`at`）、双向引用回复（`reply` 与 `get_msg`）、机器人发件撤回与撤回事件通知（`delete_msg` / `friend_recall` / `group_recall`）、群成员与陌生人资料查询（`get_group_member_info` / `get_stranger_info`）。
  - 支持私聊与群聊普通 PNG / JPEG 图片收发（发送端接受 `base64://`，入站事件以 data URI 提供给应用端；带尺寸、像素与单帧上限保护，快照仅保留占位不存原图）。
- **一体化 `6960` WebUI 管理控制台**
  - 由 C++ 核心基于 `Boost.Beast` 直接托管 Vue 3 + TypeScript 静态产物与 `/api/v1/*` JSON 接口，运行镜像无需 Nginx 或额外 Node Web 服务。
  - 覆盖首次引导初始化、管理员登录/改密、QQ 扫码与快速登录确认、动态账号绑定/解绑、实时状态总览及脱敏 Doctor 诊断。
- **无桌面服务器友好的登录与日志体验**
  - 容器启动自动打印 WebUI 访问地址；支持按配置在二维码首次就绪或刷新时，向标准输出打印去重的紧凑 UTF-8 半块字符二维码，通过 `docker logs` 即可直接扫码。
  - QQ 登录仅支持**扫码**与**单账号快速登录确认**，不接收或保存 QQ 密码与短信验证码；遇到额外风控验证立即停止自动操作，绝不绕过验证码。
- **默认最小权限与诚实回执语义**
  - 私聊与群聊默认均为空白名单拒绝，支持分别配置白名单或显式启用全量模式，收件入库、事件上报、发送动作与历史查询统一受当前范围约束。
  - 短 `message_id` 先提交 SQLite 映射再发出事件或返回成功；对已交付客户端但未取得可靠回执的操作诚实返回未知（`1204`），绝不盲目重发引发重复消息。

---

## 系统架构

### 1. 部署拓扑与信任边界

单个容器运行一个 QQ 账号与一个 C++ 核心实例，经由私有 Compose 网络向 AstrBot 主动建立一条 OneBot 11 Universal 反向 WebSocket 连接。所有外部管理入口仅暴露经鉴权保护的 `6960` WebUI（默认绑定宿主机回环，建议公网前置 HTTPS 反向代理），内部 OneBot 端口 `6199` 不对外发布。

```mermaid
flowchart LR
    Browser["管理员浏览器"] -->|"HTTP :6960 / 反代 HTTPS"| WebUI
    Ops["服务器运维终端"] -.->|"docker logs 查看地址与一次性字符二维码"| Log["容器轮转日志 stdout"]

    subgraph Server["Linux x86_64 Docker Compose 私有网络"]
        subgraph NS["NapSakuraneko 单账号容器 (UID 11001)"]
            WebUI["WebUI 静态资源与 /api/v1 (:6960)"] <--> Core["C++20 核心服务"]
            Core --> Log
            Core <-->|"Unix 域套接字 bridge.sock"| Bridge["轻量 JS 桥接层"]
            Bridge <-->|"原生会话与消息接口"| QQ["Linux QQ 客户端 + Xvfb"]
            QQ --> Profile[("qq_profile 专属卷")]
            Core --> DB[("state.db 状态卷 (SQLite v3)")]
            Core <--> Media["/run/napsakuraneko (64 MiB tmpfs)"]
            Bridge <--> Media
        end

        subgraph AB["AstrBot 容器"]
            AstrWS["OneBot 11 适配器 (:6199/ws)"]
            AstrUI["AstrBot WebUI (:6185)"]
            AstrWS --- AstrData[("astrbot_data 卷")]
        end

        Core -->|"OneBot 11 Universal 反向 WS/WSS"| AstrWS
    end
```

各组件的职责边界严格隔离：

| 组件 | 核心职责 | 明确边界（不负责） |
| --- | --- | --- |
| **Linux QQ 客户端** | 用户授权登录、平台长连接、原生消息与回执、自有资料卷 | OneBot 协议、消息短编号、AstrBot 连接 |
| **轻量 JS 桥接层 (`bridge/`)** | 经 4 字节定长 UTF-8 JSON 帧连接 `bridge.sock`，封装扫码/刷新/快速登录、原生收发、查询与撤回 | OneBot 路由、密码存储、自动重发、绕过验证码 |
| **C++20 核心 (`include/`, `src/`)** | 身份核验与账号绑定、OneBot 11 编解码与重连、会话权控、短 ID 与 SQLite 存储、媒体校验、`6960` HTTP 服务与鉴权、日志二维码渲染 | 接收或持久化 QQ 密码、静默切换账号、假定客户端版本能力一致 |
| **WebUI 前端 (`webui/`)** | 首次管理员引导、登录/改密、受控扫码与快速登录确认、状态总览、Doctor 诊断与解绑复核 | 直连数据库、接触 QQ 凭据、多账号同实例管理 |
| **AstrBot** | 插件调度、命令处理、大模型推理与回复生成 | 原生消息定位、会话去重与底层持久化 |

### 2. C++ 核心分层与模块设计

核心以单一 C++20 可执行服务组织内部静态库，领域层保持零外部基础设施依赖（不依赖 JSON、网络、数据库或 QQ 运行时对象），由组合入口装配各适配器：

```mermaid
flowchart TD
    Main["main 启动入口与生命周期"] --> Runtime["runtime 应用服务 / 配置 / 管理快照"]
    Main --> WebUI["webui HTTP 托管 / scrypt 鉴权 / 日志二维码"]
    Main --> Transport["transport 反向 WS / WSS / 退避重连"]
    Main --> Bridge["qq Unix 域套接字桥接适配器"]
    Main --> Store["storage SQLite WAL 持久化与迁移"]

    Runtime --> OneBot["onebot11 帧编解码 / CQ 码 / 错误映射"]
    Runtime --> Media["media PNG & JPEG 校验与临时句柄"]
    Runtime --> Domain["domain 领域值对象与纯接口"]

    WebUI --> Runtime
    Transport --> OneBot
    OneBot --> Domain
    Bridge --> Domain
    Store --> Domain
    Media --> Domain
```

### 3. 三状态机解耦与并发模型

为避免单点故障相互放大，核心将运行期生命周期拆分为三条独立推进的状态机：

| 状态机 | 演进路径 | 容错与隔离策略 |
| --- | --- | --- |
| **QQ 身份与绑定** | `unbound` / `unverified` → `login` → `matched` / `mismatch` → `offline` | 空账号配置首次登录成功后原子绑定 UIN；检测到异号立即阻断收发与 WS；切换账号须在 WebUI 经管理员密码复核后显式解绑 |
| **OneBot 反向 WS** | `waiting_token` → `waiting_qq` → `connecting` → `connected` → `backoff` | 设置令牌并通过 QQ 身份核验后才建立连接。重连递增连接代次，旧连接回调与在途响应隔离。重新连接 WS 不触发 QQ 登录 |
| **SQLite 状态存储** | `open` → `migrate (v3)` → `healthy` → `degraded` | 使用 WAL 模式、`synchronous=FULL` 与 `foreign_keys=ON`；存储异常时中止副作用落库但保留管理与诊断通道 |

**异步与线程调度约定**：

- **非阻塞 I/O 循环**：网络（反向 WS/WSS、WebUI HTTP）与本地 IPC（`bridge.sock`、`admin.sock`）统一运行于 `Boost.Asio` C++20 协程事件循环。
- **连接级串行写与并发读**：每条 WS 与 IPC 连接均通过独立队列与 `strand` 串行写出，同时持续读取，避免慢发送或图片操作阻塞心跳与资料查询。
- **阻塞任务离环卸载**：SQLite 事务读写、OpenSSL `scrypt` 慢哈希计算、PNG / JPEG 解码校验全部派发至专用工作线程执行，不阻塞网络事件循环。
- **同会话有序、跨会话并发**：同一会话内的发送与撤回按接收顺序推进，不同会话并发执行；每个操作分配单调唯一的内部操作号，崩溃重启后自动取消未交付操作并将已发出但未确认的操作标记为 `unknown`。

### 4. 典型群聊消息往返流程

```mermaid
sequenceDiagram
    participant Q as QQ 与 JS 桥接
    participant C as C++ 核心
    participant DB as SQLite
    participant A as AstrBot

    Q->>C: session.status (online + UIN + 能力表)
    C->>A: 反向 WS 握手 (X-Self-ID / Bearer) 并发送 lifecycle.connect
    Q->>C: message.receive (群消息: at + text + 原生定位)
    C->>DB: 校验访问范围 -> 去重 -> 分配正 int32 短 ID -> 提交快照
    DB-->>C: short_id = 201
    C->>A: post_type=message (group, 有序消息段)
    A->>C: get_group_member_info (附带 echo)
    C->>Q: member.get (并行调度，不排队在长发件之后)
    Q-->>C: 群名片与昵称
    C-->>A: 原样透传 echo 返回资料
    A->>C: send_group_msg (附带 echo)
    C->>DB: 持久化待发送操作 (dispatching)
    C->>Q: 按会话顺序发出一次 (message.send)
    Q-->>C: 原生回执与自回流确认 (confirmed + nativeId)
    C->>DB: 提交发件映射与快照，标记操作完成
    C-->>A: status=ok, data.message_id=202 (原样透传 echo)
```

---

## 协议与能力矩阵

### 已支持能力

| 类别 | 支持的 OneBot 11 动作 / 事件 / 消息段 | 关键行为与约束 |
| --- | --- | --- |
| **元事件与连接** | `lifecycle/connect`、`heartbeat` | 反向 WS/WSS Universal 单通道；心跳与 `get_status` 共享同一运行状态快照 |
| **基础查询** | `get_login_info`、`get_version_info`、`get_status` | 返回真实登录 UIN/昵称、实现名 `NapSakuraneko`、`protocol_version=v11` 及真实在线/就绪态 |
| **消息收发** | `message.private`、`message.group`、`send_private_msg`、`send_group_msg`、`send_msg` | 兼容消息段数组、单段对象及 CQ 码字符串（支持 `auto_escape`）；自发回流默认不重复触发应用 |
| **群 `@` 与资料** | `at` 消息段、`get_group_member_info`、`get_stranger_info` | 仅支持具体十进制 QQ 号提及，禁用 `@all`；支持 `no_cache` 实时刷新 |
| **引用与回查** | `reply` 消息段、`get_msg` | 严格限定当前账号且同一会话；快照默认保留 7 天、定位映射默认保留 30 天（可配） |
| **消息撤回** | `delete_msg`、`friend_recall`、`group_recall` | 仅允许撤回本账号已记录的发件；撤回后立即清除正文快照，重复通知去重只上报一次 |
| **图片消息** | `image` 消息段（私聊与群聊普通 PNG / JPEG） | 发送要求 `base64://`（拒绝路径、远端 URL 与闪照）；默认单图上限 8 MiB、单条最多 9 张、最大边 8192px / 2000 万像素；快照仅存占位 |

### 响应状态与错误码约定

| 返回状态 / `retcode` | 语义 | 处理原则 |
| --- | --- | --- |
| `ok` / `0` | 操作已取得原生确认并提交映射 | 安全视为完成 |
| `failed` / `1400` | 请求格式错误、参数非法或目标冲突 | 未执行，检查调用参数 |
| `failed` / `1404` | 未实现或未注册的 OneBot 动作 | 按未支持处理 |
| `failed` / `1200` | 会话权限拒绝、策略拦截或当前客户端缺少能力 | 核对访问范围或 Doctor 能力表 |
| `failed` / `1201` | QQ 离线、桥接断开或存储不可用 | 尚未交付客户端 |
| `failed` / `1202` | 消息不存在、已撤回或定位已过期 | 无法定位目标消息 |
| `failed` / `1203` | 限流、队列过载或无副作用查询超时 | 可按需退避重试查询 |
| `failed` / `1204` | **已交付客户端但结果未知**（如发送/撤回回流超时） | **禁止自动重发**，须人工核对对端实况 |

### 当前边界与后续扩展方向

首版聚焦个人 QQ 与 AstrBot 的核心对话闭环，以下特性**暂未包含**，留作后续按需扩展：

- 正向 WebSocket、HTTP API、HTTP POST 事件上报与 OneBot 12
- 语音、视频、通用文件、闪照、合并转发与戳一戳等富媒体消息
- 群管理动作（禁言、踢人、改名片等）及 `@全体成员`
- 单容器内多账号多租户运行（推荐每账号独立容器与独立数据卷）

---

## WebUI 控制台与安全机制

C++ 核心在 `6960` 端口内置完整 WebUI（基于 Vue 3 + TypeScript + Vite 构建，源码位于 `webui/`）：

- **三大工作视图**
  1. **首次引导（`SetupView`）**：空状态库首次启动时生成 128-bit 一次性初始化引导码（打印于容器日志，也支持经只读文件 `/run/secrets/webui_setup_code` 预置），引导创建唯一管理员账户，防止公网抢注；初始化后引导接口永久拒绝（`403`）。
  2. **管理员登录（`LoginView`）**：校验管理员账号密码，内置来源 IP 与全局失败限流保护。
  3. **运行控制台（`ConsoleView`）**：
     - **总览与 QQ 登录**：实时展示核心存活/在线/就绪链路、二维码图片展示与过期一键刷新、单账号快速登录确认、手机确认状态提示、QQ/AstrBot 连接代次与心跳计数。
     - **运行配置**　管理私聊和群聊权限、AstrBot 地址与令牌、心跳与重连、数据保留时间、资源限制和日志二维码。保存需复核管理员密码，支持恢复部署默认值。
     - **Doctor 深度诊断**：按需拉取脱敏诊断快照，展示组件版本、目录权限、原生能力矩阵、队列水位、消息/引用/撤回/图片统计及上次掉线原因。
     - **安全与账号绑定**：修改管理员密码（即时注销全部已有会话）、在动态绑定模式下经管理员密码二次确认后显式解绑并重置当前账号。
- **凭据与接口防护**
  - 管理员密码通过 OpenSSL `EVP_PBE_scrypt`（`N=32768, r=8, p=1`）+ 32 字节密码学随机盐派生落盘于 SQLite `webui_admin` 表，恒定时间比对并在校验后使用 `OPENSSL_cleanse` 擦除内存明文。
  - 会话采用 256-bit 随机内存令牌与 `HttpOnly; SameSite=Strict` Cookie（HTTPS 反代或配置 HTTPS 公开地址时自动附加 `Secure`），所有写操作强制校验 `Content-Type: application/json` 与会话绑定的 `X-NS-CSRF` 请求头。
  - 静态资源托管采用白名单后缀、无查询串、`O_NOFOLLOW` 逐级安全打开与严格 CSP / `X-Frame-Options: DENY` 响应头。
  - 启用 WebUI 时，本地管理套接字仅保留非交互状态与诊断，禁止绕过鉴权发起登录操作；反向 WS 通道与 WebUI 管理通道完全物理隔离。

---

## 技术栈

| 层级 | 技术选型 | 说明 |
| --- | --- | --- |
| **核心语言与构建** | C++20、CMake 3.28+、Ninja、vcpkg manifest | 严格目标级编译告警与依赖隔离，面向 Linux `x86_64` |
| **网络与异步 I/O** | Boost.Asio、Boost.Beast、Boost.URL、OpenSSL | 统一协程事件循环，支撑反向 WS/WSS 与 `6960` HTTP 服务 |
| **数据与媒体** | SQLite 3（WAL）、nlohmann/json、`libpng`、`libjpeg-turbo` | 版本化 Schema 迁移、精确大整数字符串边界与图片安全校验 |
| **WebUI 前端** | Vue 3、TypeScript、Vite | 独立 `webui/` 工程，经 Docker 多阶段构建输出纯静态资源 |
| **QQ 客户端适配** | 轻量 CommonJS 桥接（`bridge/`）、Linux QQ + Xvfb | 与核心通过本地 Unix 域套接字隔离，不共享进程内存与数据库 |
| **容器与安全基线** | Docker 多阶段构建、Docker Compose v2 | 非 root `UID 11001`、`cap_drop: [ALL]`、`no-new-privileges`、定制 `seccomp`、`tmpfs` |

---

## 部署与配置概览

两种部署的 Compose 服务名和容器名均为 `napsakuraneko`。可用 `docker logs napsakuraneko` 查看日志，或在独立部署目录运行 `docker compose logs napsakuraneko`。同一 Docker 引擎内已停止的同名容器也会占用该名称。

项目面向 **Linux `x86_64` Docker Engine + Docker Compose v2** 部署（Windows 环境建议通过 WSL2 + Docker Desktop 运行 Linux 容器）。

**旧服务改名**　旧清单若使用 `client`，先在旧项目内停止该服务并备份数据，确认挂载后使用旧清单执行 `docker compose rm client` 移除已停止的旧容器，保留数据卷。文件模式的命令需带原来的 `-f` 和项目参数。换用新清单后保持项目名、网络和卷名不变，核对 `config` 再启动。不要让新旧服务同时挂载同一资料卷。

### 新部署 · 独立启动

只需本项目的新版 `live` 镜像、Docker、Compose 和 tar。默认只启动客户端，自动创建网络、QQ 资料卷和状态卷。使用 Linux 或 WSL2 的 Bash，在新目录导出[启动清单](deploy/compose.quick.yaml)和 QQ 沙箱配置。请保留导出的文件供重建使用。

```bash
set -euo pipefail
mkdir napsakuraneko-quick
cd napsakuraneko-quick
export NS_CLIENT_IMAGE=napsakuraneko:quick
docker run --rm --pull never --network none "$NS_CLIENT_IMAGE" bundle | tar -xf -
docker compose up -d --no-build --pull never --wait
docker compose ps
```

1. 在可信终端查看 `docker compose logs napsakuraneko` 获取引导码，访问 [NapSakuraneko](http://127.0.0.1:6960/) 创建管理员。日志可能包含二维码和引导码，请勿转发。远程可使用 SSH 本地端口转发。
2. [独立默认配置](config/standalone.example.json)允许直接登录 QQ。私聊和群聊名单为空，全量关闭。初始没有 OneBot 令牌，反向 WS 保持 `waiting_token`，不会连接任何对端。
3. 需要接入 OneBot 应用时，在「运行配置」输入对端的反向 WS 地址及令牌，或点击「生成随机令牌」并在保存前复制到对端。填写需要开放的名单。保存后在「运行日志」点击「重启」，也可以在部署目录执行 `docker compose restart napsakuraneko`，重启前仍使用原有权限。新打开的令牌框始终为空，已有令牌时留空保留，更换地址须填写新令牌。
4. 按需启动独立的 [AstrBot](http://127.0.0.1:16185/)，在同一目录运行 `docker compose --profile pair up -d --no-build --pull never --wait`。此选项需要本地已有清单指定的 AstrBot 镜像，也可设 `NS_ASTRBOT_IMAGE` 指向本地标签。NapSakuraneko 不写入 AstrBot 配置。请在 AstrBot 自行添加 OneBot v11 平台，监听 `0.0.0.0:6199`，令牌两端保持一致。此时客户端可用 `ws://astrbot:6199/ws`。
5. 「运行日志」可筛选接收、发送和异常事件，查看最近 200 条运行记录。消息正文只在管理员页面预览，媒体使用占位符。日志预览最多保留 30 分钟，撤回后移除，解绑或重启清空。`docker logs` 输出收发结果，不含聊天正文，仍需保护引导码和登录二维码。
6. 「运行日志」中的「重启」和「关机」需复核管理员密码，仅影响客户端。关机后执行 `docker compose start napsakuraneko` 恢复。请同步更新 Compose 清单，客户端使用 `restart: on-failure`，旧的 `unless-stopped` 会在关机后自动重启。主机或 Docker 重启后请手动启动客户端。
7. 停机使用 `docker compose down`。启用双容器时使用 `docker compose --profile pair down`。请保留数据卷，避免执行 `down -v`。管理端口仅绑定回环，可设置 `NS_WEBUI_PORT` 和 `NS_ASTRBOT_PORT`。OneBot 端口不对外发布。

从源码构建时，先按 [准备脚本](deploy/prepare.ps1)准备固定版本的 Linux QQ 安装包，在项目根目录执行以下命令。第二条命令用 Node 断网验证独立启动和保卷重建，可加 `--pair` 检查可选 AstrBot 的平台仍为空。测试使用独立临时卷，不登录 QQ。

```bash
docker build -f deploy/probe.Dockerfile --build-context package=./.temp/download --target live -t napsakuraneko:quick .
node deploy/check-quick.cjs
```

### 既有部署 · 外部文件与网络

根目录提供一体化服务器编排文件 [`compose.server.yaml`](compose.server.yaml)，支持两种拓扑：

1. **接入既有 AstrBot（默认模式）**：仅启动 `napsakuraneko` 服务，接入宿主机已有的 AstrBot Docker 私有网络。
2. **双容器协同模式（`--profile pair`）**：在同一 Compose 项目与私有网络中同时编排 `napsakuraneko` 与 `astrbot` 容器，管理端口默认仅绑定宿主机回环（`127.0.0.1:6960` 与 `127.0.0.1:16185`），OneBot 端口 `6199` 仅在容器网络内部通信。

```bash
# 仅启动 NapSakuraneko 并接入已有 AstrBot 网络
docker compose -f compose.server.yaml up -d

# 或与 AstrBot 双容器一键协同启动
docker compose -f compose.server.yaml --profile pair up -d
```

> 从源码构建需准备官方 [Linux QQ `x86_64` 安装包](https://im.qq.com/linuxqq/index.shtml)。两种部署共用仓库中的 [QQ 沙箱配置](deploy/seccomp-qq.json)。文件模式可用 `NS_SECCOMP_PROFILE` 指定独立路径。每个账号独占状态卷、QQ 资料卷和只读令牌卷。

从旧版迁移时，请先停机备份并记录原项目名、卷名和网络。旧版客户端编排和 WebUI 覆盖文件已合并到 `compose.server.yaml`。按下方 v2 样例迁移必要字段，显式设置 `NS_CLIENT_CONFIG`、`NS_PROFILE_VOLUME`、`NS_SECRET_VOLUME` 与 `NS_ASTRBOT_NETWORK`，并核对 `docker compose -f compose.server.yaml config` 展开的状态卷。不要将历史测试目标或授权带入正常部署。

### 核心配置结构

独立和外部文件部署均使用 v2 格式。独立默认值见 [standalone.example.json](config/standalone.example.json)，下表对应 [server.example.json](config/server.example.json) 外部文件模式。

| 配置段 | 主要作用 | 默认安全基线 |
| --- | --- | --- |
| `account` | 设置 `expectedUin`（留空则支持首次登录自动动态绑定；填写十进制 QQ 号则强制锁定） | `""`（开箱动态绑定） |
| `webui` | 开关 `6960` WebUI、公开地址（反代场景）、会话超时与容器日志二维码开关 `logQrCode` | 启用，监听 `6960`，空闲超时 2 小时 |
| `network` | OneBot 11 反向 WS/WSS 目标地址、心跳间隔、重连退避与只读令牌路径 `tokenFile` | `ws://astrbot:6199/ws`，令牌从 `/run/secrets/onebot_token` 读取 |
| `storage` | SQLite 路径、消息快照保留天数与消息映射保留天数 | 快照 7 天，映射 30 天 |
| `limits` | 单帧/单图字节上限、队列项数与字节预算、查询/发送/图片超时 | 单图 8 MiB，单帧 16 MiB，发送超时 15s |
| `access` | 私聊与群聊独立白名单及全量开关 | 均默认关闭全量、白名单为空 |

### 外部文件模式的上线流程

文件模式默认由运维管理。使用新版镜像时，可显式设置 `NS_CLIENT_SETUP=managed` 后重建客户端，将已挂载的 v2 单连接配置作为初始值，保留挂载的令牌。数据库目录需由容器 UID 11001 独占且权限为 0700。WebUI 保存的字段优先于初始值。改回 `file` 时只读外部配置，原状态卷中的编辑仍保留。临时联调模式始终禁用配置编辑。

1. **准备隔离资源**：复制 [`config/server.example.json`](config/server.example.json) 到宿主机私有路径并配置 AstrBot 地址与会话白名单；为当前账号准备独立的 `qq_profile` 卷、状态卷和 `0400` 只读 `onebot_token` 密钥卷。
2. **启动并初始化 WebUI**：拉起容器后，在受控终端查看容器启动日志中的 WebUI 地址与一次性引导码，访问 `http://127.0.0.1:6960/`（或经 HTTPS 反向代理）创建管理员账户。
3. **扫码登录并自动建连**：在 WebUI 或容器日志中通过手机 QQ 扫码（重启后若资料卷可用亦可在 WebUI 显式触发快速登录），核心自动完成 UIN 绑定核验并建立 AstrBot 反向 WebSocket 连接。

---

## 仓库目录结构

```text
NapSakuraneko/
├── include/               # C++20 公共与内部头文件（domain / onebot11 / transport / qq / storage / media / webui / runtime / main）
├── src/                   # C++20 核心服务与 CLI 源码实现
├── bridge/                # Linux QQ 客户端轻量 JS 桥接层（登录态、消息与图片适配、本地 IPC）
├── webui/                 # Vue 3 + TypeScript + Vite 管理控制台前端工程
├── config/                # v2 独立默认值 standalone.example.json 与外部文件样例 server.example.json
├── deploy/                # Docker 多阶段构建、compose.quick.yaml、QQ 沙箱配置和辅助脚本
├── tests/                 # 离线单元、契约与无账号模拟集成测试
├── compose.server.yaml    # 服务器一体化 Docker Compose 编排（支持 --profile pair 双容器协同）
├── compose.client.test.yaml  # 授权联调专用覆盖文件，须在 compose.server.yaml 后加载
├── CMakeLists.txt         # CMake 工程与目标级构建定义
├── CMakePresets.json      # Linux Debug / ASan 构建预设
├── vcpkg.json             # C++ 第三方依赖清单与版本基线
└── LICENSE                # MIT 开源许可证
```

---

## 免责声明

本项目仅供个人学习、技术研究与自托管个人账号自动化使用。使用前请充分了解并遵守相关平台服务协议与当地法律法规：

- 请勿将包含个人登录资料卷、真实账号配置、密钥令牌或聊天记录的镜像与日志对外分发。
- 生产环境对外暴露 WebUI 时，请务必配合 HTTPS 反向代理与最小访问来源控制。

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。

[QQ 沙箱配置](deploy/seccomp-qq.json)基于 Moby profiles 的 [Apache 2.0](deploy/Apache-2.0) 文件修改，来源和改动见 [NOTICE](deploy/NOTICE.txt)。

Copyright © 2026 **ATMLuck**
