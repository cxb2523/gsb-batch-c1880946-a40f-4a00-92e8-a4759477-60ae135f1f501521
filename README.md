# FrameRelay

FrameRelay 是一个面向视频制作团队的浏览器工作台。素材入库、分拣、在线粗剪、调色、审片审批、母版输出和发布计划都围绕同一份项目与版本记录展开。AI 工作流生成的素材也能接回制作流程，保留来源和生成记录。

浏览器负责时间线操作、节点编排与代理视频预览。服务端使用独立 worker 执行转码、调色预览、母版渲染和 AI 任务。

![FrameRelay 制作工作台，展示项目、素材、审批入口和算力队列](docs/media/workspace.png)

[功能](#功能) · [架构](#架构) · [本地运行](#本地运行) · [体验流程](#体验流程) · [开发与测试](#开发与测试)

## 功能

| 环节          | 可以做什么                                                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 素材入库      | 通过预签名 URL 分片直传 SeaweedFS，支持续传。worker 生成预览代理、缩略图和媒体元数据。                                 |
| 素材分拣      | 对项目素材进行精选、淘汰、分箱和标签筛选，将精选素材送入剪辑器。                                                       |
| 在线粗剪      | 操作多轨时间线、修剪、分割、吸附、撤销重做，设置关键帧、字幕及一期转场和特效。                                         |
| 调色          | 调整基础参数、三段色轮和 LUT 强度，通过异步任务生成带调色的代理。                                                      |
| 审片与审批    | 播放 HLS 或 MP4 代理，按时间点批注，配置会签与或签，通过后锁定版本，打回时回到指定环节。                               |
| 母版与发布    | 按横屏、竖屏、方形等规格异步输出母版。根据时间线、调色和编码参数复用同规格结果。发布中心使用平台适配器管理变体和任务。 |
| AI 视频工作流 | 在节点画布上编排工作流及保存版本。生成任务通过队列调度，结果回填到素材库并记录来源。                                   |
| 团队管理      | 使用部门树、角色和服务端可见范围约束素材、项目和审批数据的访问。                                                       |

### 在线剪辑器

时间线使用代理素材预览。导出请求入队后由 FFmpeg 渲染，用户可在界面查看任务状态并下载结果。

![FrameRelay 的素材池、预览器和多轨时间线](docs/media/editor.png)

### AI 工作流

下面的节点图将空白图像合成为视频，再将视频指定为工作流产出。Mock 模式使用 FFmpeg 生成演示视频，可以在无 GPU 的电脑上验收排队、执行与回填。

![AI 工作流画布，空白图像、合成视频与保存视频三个节点相连](docs/media/workflow.png)

当前发布适配器为 **Mock 模式**，会模拟状态流转。接入真实平台需要相应平台资质与配置。真实 AI 推理需要独立部署的 ComfyUI 与兼容工作流。演示启动方式默认显式启用 Mock AI 和 Mock 发布。

## 架构

```mermaid
flowchart LR
    Web[浏览器] -->|登录与业务请求| API[Fastify API]
    API -->|权限与业务记录| DB[(PostgreSQL)]
    API -->|下发预签名 URL| Web
    Web -->|分片直传与代理播放| Storage[(SeaweedFS)]
    Worker[独立 worker] -->|领取异步任务与写回状态| DB
    Worker -->|读取素材与写入成片| Storage
    Worker --> FFmpeg[FFmpeg 转码与渲染]
    Worker --> Engine[AI 引擎接口]
    Engine --> Mock[Mock AI]
    Engine --> Comfy[独立 ComfyUI 实例]
```

| 模块                                             | 职责与技术                                                                                  |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| [`apps/web`](apps/web)                           | React、Vite、Ant Design、TanStack Query、React Flow。负责登录、工作台、剪辑器和工作流画布。 |
| [`apps/api`](apps/api)                           | Fastify、Prisma、PostgreSQL。负责 API、身份认证、权限隔离、业务状态机及 worker。            |
| [`packages/contracts`](packages/contracts)       | 前后端共享 Zod 数据契约，包括入参、响应、权限码和编辑器数据。                               |
| [`packages/config`](packages/config)             | TypeScript、ESLint、Prettier 公共配置。                                                     |
| [`docs/api/openapi.json`](docs/api/openapi.json) | 与运行时契约比对的 OpenAPI 快照。                                                           |

## 本地运行

准备 Node.js 24、pnpm `11.24.0` 和已启动的 Docker（含 Compose v2.24.4 或更新版本）。示例将网页和对象存储绑定到 `127.0.0.1`，FFmpeg 随 worker 镜像安装。准备一段自己有权使用的 MP4，以便体验素材和剪辑功能。

```bash
git clone https://github.com/Alice-Marx/FrameRelay.git
cd FrameRelay
npm install --global pnpm@11.24.0
pnpm install --frozen-lockfile
pnpm build
```

### Bash（Linux、macOS 或 Git Bash）

在仓库根目录运行以下命令。为演示账号输入 12 至 128 个字符的密码。服务密钥由本机生成并通过当前终端的环境传给 Docker Compose。

```bash
random_hex() { node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"; }
export POSTGRES_PASSWORD="$(random_hex)"
export DATABASE_URL="postgresql://postgres:${POSTGRES_PASSWORD}@db:5432/video_platform?schema=public"
export STORAGE_ACCESS_KEY_ID=framerelay-local
export STORAGE_SECRET_ACCESS_KEY="$(random_hex)"
export JWT_SECRET="$(random_hex)"
export JWT_REFRESH_SECRET="$(random_hex)"
export TOKEN_ENCRYPTION_KEY="$(random_hex)"
export WEB_BIND_ADDRESS=127.0.0.1 WEB_PORT=8080 S3_PORT=8333
export AI_MOCK_ENGINE_ENABLED=true PUBLISH_MOCK_ENABLED=true
read -rsp '演示账号密码（至少 12 个字符）: ' SEED_DEMO_PASSWORD
printf '\n'
export SEED_DEMO_PASSWORD

frame() { docker compose -f docker-compose.yml -f docker-compose.server.yml --profile worker "$@"; }
frame up -d --wait db seaweedfs
frame build api web worker
frame run --rm --no-deps api pnpm db:migrate
frame run --rm --no-deps -e SEED_DEMO_PASSWORD api pnpm db:seed
frame up -d --wait
```

<details>
<summary>Windows PowerShell 7</summary>

```powershell
function New-FrameSecret { node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))" }
$env:POSTGRES_PASSWORD = New-FrameSecret
$env:DATABASE_URL = "postgresql://postgres:$($env:POSTGRES_PASSWORD)@db:5432/video_platform?schema=public"
$env:STORAGE_ACCESS_KEY_ID = 'framerelay-local'
$env:STORAGE_SECRET_ACCESS_KEY = New-FrameSecret
$env:JWT_SECRET = New-FrameSecret
$env:JWT_REFRESH_SECRET = New-FrameSecret
$env:TOKEN_ENCRYPTION_KEY = New-FrameSecret
$env:WEB_BIND_ADDRESS = '127.0.0.1'
$env:WEB_PORT = '8080'
$env:S3_PORT = '8333'
$env:AI_MOCK_ENGINE_ENABLED = 'true'
$env:PUBLISH_MOCK_ENABLED = 'true'
$env:SEED_DEMO_PASSWORD = Read-Host '演示账号密码（至少 12 个字符）' -MaskInput

function frame { docker compose -f docker-compose.yml -f docker-compose.server.yml --profile worker @args }
frame up -d --wait db seaweedfs
frame build api web worker
frame run --rm --no-deps api pnpm db:migrate
frame run --rm --no-deps -e SEED_DEMO_PASSWORD api pnpm db:seed
frame up -d --wait
```

</details>

打开 `http://127.0.0.1:8080`，账号为 `demo_admin`，密码为上一步输入的演示密码。种子还会初始化其他角色、一个演示项目和五套母版规格。已有演示账号保留原密码。

| 操作                   | 位置或命令                            |
| ---------------------- | ------------------------------------- |
| 检查 API               | `http://127.0.0.1:8080/api/v1/health` |
| 查看接口文档           | `http://127.0.0.1:8080/docs`          |
| 检查 SeaweedFS         | `http://127.0.0.1:8333/healthz`       |
| 查看服务与 worker 日志 | `frame ps` 或 `frame logs -f worker`  |
| 停止服务并保留数据卷   | `frame down`                          |

若端口已占用，在启动前调整 `WEB_PORT` 或 `S3_PORT`，访问地址也随之调整。重新启动同一数据卷时，沿用初始化数据库与身份认证时使用的环境变量。

## 体验流程

1. **导入素材**。在「素材库」上传一段 MP4，等待状态变为就绪。打开素材详情，播放 worker 生成的预览代理。
2. **分拣与剪辑**。从「项目」进入演示项目，在分拣工作台选入素材并标记为精选。打开演示版本，把精选素材添加到视频轨，试用分割、修剪和撤销。
3. **调色与送审**。进入版本的调色页，调整参数并请求带调色的代理。按版本检查项准备审片参考，选择审批模板送审。审批成员可批注、通过或打回。
4. **输出母版**。在「母版库」选择版本和输出规格，观察渲染任务生成文件。对同版本、同时间线、同调色和同规格再次提交时，系统复用已有结果。
5. **运行 AI 流程**。在「AI 算力监控」确认 Mock 引擎已就绪。在「AI 工作流」创建本地引擎工作流，连起「空白图像 → 合成视频 → 保存视频」，选中保存节点并勾选「作为工作流产出」。保存后点击「运行工作流」，在「AI 生成任务」查看进度，完成后在素材库查看生成结果及来源记录。

## 开发与测试

| 命令                  | 验证内容                                                      |
| --------------------- | ------------------------------------------------------------- |
| `pnpm verify`         | Prisma Client 生成、lint、TypeScript 检查、前后端测试和编译。 |
| `pnpm test:migration` | 在独立 PostgreSQL 16 容器中从空库应用项目迁移。               |
| `pnpm test:pixels`    | Chromium 预览与真实 FFmpeg 渲染的代表帧像素对比。             |
| `pnpm test:router`    | 在 Nginx 提供的生产构建上验证深链接、登录回跳和权限守卫。     |
| `pnpm openapi:export` | 更新 API 契约快照。                                           |

本地集成与像素测试需要 Docker、`ffmpeg` 和 `ffprobe`。可用 `FFMPEG_PATH` 和 `FFPROBE_PATH` 指定宿主机上的可执行文件。浏览器测试可先安装匹配的 Chromium。

```bash
pnpm exec playwright install chromium
pnpm verify
pnpm test:pixels
pnpm test:router
```

如已安装 Chrome，可将 `PLAYWRIGHT_CHROMIUM_CHANNEL` 设为 `chrome`。GitHub Actions 在 Ubuntu 上执行同一组验证。

## 支持项目

如果这个项目帮你少折腾了一点时间，欢迎点个 Star 支持一下，也欢迎提交 Issue 和 PR，让脚本变得更好用！

### Star History Chart

[![Star History Chart](https://api.star-history.com/svg?repos=Alice-Marx/FrameRelay&type=Date)](https://www.star-history.com/?repos=Alice-Marx%2FFrameRelay&type=date)
