# H5 文档查询系统（doc-hub）

一个文档查询与管理系统：H5 前台检索/筛选/在线预览/下载，管理后台支持上传、删除、分类管理与修改密码。

> 本仓库的工具源码与文档数据复制自 `dyxasx/doc-query-system`（原库保持不动）。复制后做了两处适配：
> 1. 后端默认仓库改为本仓库 `dyxasx/doc-hub`，数据独立存放在本仓库 `data/`，**不会再读写原库**；
> 2. 构建与部署适配本仓库的 Cloudflare Pages 项目（`node scripts/build.js` → `dist/`，仓库根目录 `functions/` 作为 Pages Functions）。

## 功能

- **H5 前台**：文档搜索、分类筛选、在线预览（PDF / 图片 / 文本）、文件下载、中/英/德多语言
- **后台管理**：上传文档（支持图片自动压缩）、删除文档、分类管理、统计面板、修改密码
- **登录认证**：管理员账号密码登录（HMAC 签名令牌 + 12 小时有效期 + 服务端逐次校验）保护后台与写入接口；关闭页面即退出
- **响应式**：手机 / 平板 / 桌面自适应

## 技术架构

| 层面 | 技术 |
|------|------|
| 前端 | 纯 HTML + CSS + JS（无框架依赖），`public/` |
| API | Cloudflare Pages Functions（`functions/api/[[path]].js`，处理 `/api/*`） |
| 数据存储 | 本仓库的 `data/store.json`（文档元信息、分类、管理员密码哈希） |
| 文件存储 | 历史文档在 `data/files/*`；新上传文件存 GitHub Release `doc-files-storage` 的附件（二进制流式直传，不进 Git 历史、不占 Worker 内存）；统一经 `/api/documents/:id/file` 读取 |
| 部署 | Cloudflare Pages（构建命令 `node scripts/build.js`，输出目录 `dist`） |

## 部署（Cloudflare Pages）

1. Cloudflare Dashboard → Workers & Pages → `doc-hub` → 设置：
   - Build command：`node scripts/build.js`
   - Build output directory：`dist`
   - Production branch：`main`
2. 环境变量（Production）：

| 变量名 | 值 | 必填 |
|--------|----|------|
| `GITHUB_TOKEN` | GitHub PAT（Classic，勾选 `repo`） | 写入/统计/登录后操作必填；不配则仅匿名只读。同时作为登录令牌 HMAC 签名的服务端密钥材料（不会下发到前端） |
| `GITHUB_OWNER` | `dyxasx` | 可选（默认 `dyxasx`） |
| `GITHUB_REPO` | `doc-hub` | 可选（默认 `doc-hub`） |
| `GITHUB_BRANCH` | `main` | 可选（默认 `main`） |

3. 推送 `main` 后等待 Pages 自动部署；访问 `https://doc-hub-eae.pages.dev/api/health` 应返回 `ok: true` 且 `token: "set"`。
4. 管理员入口：`/login.html`；首次/重置后的默认账号为 `admin`，密码 `admin123`（SHA-256 哈希存于 `data/store.json` 的 `admin.password`），登录后请立即到后台「修改密码」。

## 目录结构

```
doc-hub/
├── functions/api/[[path]].js   # Cloudflare Pages Functions：/api/* 全部接口
├── netlify-functions/index.js  # 同一套 API 的 Netlify Functions 版本（备用）
├── netlify.toml                # Netlify 部署配置（备用）
├── data/
│   ├── store.json              # 文档清单、分类、管理员（存储于仓库，自动更新）
│   └── files/                  # 文档原文件
├── public/                     # 静态前端（构建到 dist/）
│   ├── index.html              # 首页：搜索 / 分类 / 文档列表
│   ├── view.html               # 在线预览页（PDF.js 渲染 PDF，支持图片/文本）
│   ├── login.html              # 管理员登录
│   ├── admin.html              # 后台管理
│   ├── upload.html             # 上传文档
│   ├── css/style.css           # 站点样式
│   ├── css/viewer.css          # 预览页样式（viewer-base.css 为其基础变量/组件）
│   ├── js/app.js               # 公共脚本：多语言、API、Auth 会话管理
│   ├── js/viewer.js            # 预览页脚本（PDF.js 分页/缩放、图片/文本、下载）
│   └── vendor/pdfjs/           # 本地内置 PDF.js（含 cmaps 与标准字体，离线可用）
├── scripts/build.js            # 复制 public/ → dist/
├── package.json
└── .env.example
```

## API 接口

| 方法 | 路径 | 功能 | 认证 |
|------|------|------|------|
| GET | `/api/documents` | 查询文档列表（分页/搜索/分类） | 公开 |
| GET | `/api/documents/:id` | 单个文档详情 | 公开 |
| GET | `/api/documents/:id/file` | 预览 / 下载文件 | 公开 |
| POST | `/api/documents/raw` | 上传文档（请求体为文件二进制流，元数据走请求头；前端使用） | 需登录 |
| POST | `/api/documents` | 上传文档（旧版 JSON + base64，兼容用；受 GitHub blob API 约几十 MB 上限约束） | 需登录 |
| DELETE | `/api/documents/:id` | 删除文档 | 需登录 |
| GET | `/api/categories` | 分类列表 | 公开 |
| POST | `/api/categories` | 添加分类 | 需登录 |
| DELETE | `/api/categories/:id` | 删除分类 | 需登录 |
| POST | `/api/login` | 管理员登录（返回 HMAC 签名令牌） | 公开 |
| GET | `/api/me` | 校验当前登录令牌是否有效 | 需登录 |
| POST | `/api/password` | 修改密码（改密后所有旧令牌失效） | 需登录 |
| GET | `/api/stats` | 统计数据 | 需登录 |
| GET | `/api/health` | 健康检查 | 公开 |

## 使用说明

- **前台**：打开首页搜索或按分类筛选，点击文档卡片进入预览页；PDF 用内置 PDF.js 逐页渲染（支持缩放、页码、进度条，微信内置浏览器也能看），图片与文本直接预览，其余格式（xlsx / docx 等）提供下载。
- **后台**：访问 `/login.html` 登录 → 管理页查看统计、管理文档与分类、修改密码；点「上传文档」选择文件并填写信息。未登录或令牌失效时访问 `/admin`、`/upload` 会被服务端校验拦截并跳回登录页。
- **登录态**：令牌存于 `sessionStorage`（关闭标签页即退出），由服务端用环境变量密钥 + 当前密码哈希做 HMAC-SHA256 签名并校验，有效期 12 小时；修改密码后旧令牌全部失效，需重新登录。
- **数据位置**：元信息在 `data/store.json`，历史文件在 `data/files/`，新上传文件在 GitHub Releases 的 `doc-files-storage` 发布附件中（删除文档时对应附件一并删除），均可直接在 GitHub 查看。

## 限制说明

- 单文件上限 100MB（前端 `<input>` 队列校验 + 服务端校验）。上传走 `/api/documents/raw` 二进制直传：Worker 流式转发到 GitHub Release 附件，不经过 base64 也不整体读入内存，因此 25MB 以上、直至接近 100MB 的文件都可正常上传（Cloudflare 请求体上限 100MB）。前端已对超过阈值的大图做压缩。
- GitHub API 认证用户每小时 5000 次请求（函数内 5 秒内存缓存减少调用）。
- 仓库为 Public：文档本身公开可下载，登录只保护后台写操作。

## 常见问题

**Q：`/api/*` 返回 500 或提示 `GITHUB_TOKEN 未配置`？**
> 在 Cloudflare Pages 项目 → 设置 → 环境变量（Production）添加 `GITHUB_TOKEN` 后重新部署即可；未配置时公开只读接口仍可匿名访问。

**Q：忘记管理员密码怎么办？**
> 在 GitHub 仓库编辑 `data/store.json`，把 `admin.password` 改回 `240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9`（即 `admin123` 的 SHA-256），等待 Pages 重新部署后用 `admin / admin123` 登录，再立刻到后台修改密码。

**Q：为什么以前不用输密码就能进后台？**
> 旧版本前端只看 `localStorage` 里是否存在 `doc_token`，而后端仅做 base64 解码、不验签，导致旧工具遗留的令牌或伪造令牌都能直接进后台。现已改为：前端必须通过 `/api/me` 校验，后端对令牌做 HMAC-SHA256 验签并校验有效期与账号，同时清除了 `localStorage` 里的旧令牌。

**Q：在线预览支持哪些格式？**
> PDF（PDF.js 渲染，含中文字体映射，不依赖浏览器插件）、常见图片（png/jpg/gif/webp/bmp/svg）、文本类（txt/md/csv/json/log/xml）。Office 文档（xlsx/docx/pptx）与压缩包提供下载按钮。

**Q：数据存在哪？**
> 元信息在仓库 `data/store.json`，历史文件在 `data/files/`，新上传文件存本仓库 Releases 的 `doc-files-storage` 附件；与原库 `doc-query-system` 完全独立。请勿手动删除该 Release。
