# 文档下载查询 H5 工具（GitHub + Cloudflare Pages 纯静态方案）

一套**无独立服务器、无数据库**的文档下载查询系统：用户端为移动端适配的 H5 页面，管理后台为纯静态页面，文档文件与 JSON 清单全部托管在 GitHub 仓库，通过 GitHub API 原子提交触发 Cloudflare Pages 自动重建。

---

## 一、架构与数据流

```
管理员浏览器                     GitHub 仓库                        Cloudflare Pages              用户手机 H5
┌──────────────┐    PAT+Git API   ┌──────────────────────┐   push 触发   ┌───────────────────┐   HTTPS   ┌──────────────┐
│ admin.html   │ ───────────────► │ data/documents.json  │ ────────────► │ node scripts/     │ ────────► │ index.html   │
│ 账号密码校验  │  单次原子提交     │ data/categories.json │   Webhook     │   build.js → dist │           │ 搜索/筛选/详情│
│ 上传/改/删    │                 │ docs/*.pdf|docx|xlsx │               │ (仅静态页+JSON)    │           │ 下载按钮     │
└──────────────┘                 └──────────┬───────────┘               └───────────────────┘           └──────┬───────┘
                                            │ jsDelivr CDN 优先 + 多镜像自动回退
                                            └──────────────────────────────────────────────────────────────► │
```

**关键设计说明（重要）**

| 项目 | 方案 | 原因 |
| --- | --- | --- |
| 单文件大小 | 前端限制 50 MB | GitHub Git Blob / raw 上限 100 MB，50 MB 的 Base64 请求体约 67 MB，可正常提交 |
| Cloudflare Pages 单文件上限 | **25 MiB（所有套餐）** | 因此 `scripts/build.js` **不会把 `docs/` 大文件复制到 `dist/`**，避免 Pages 上传失败 |
| 文档下载链路 | jsDelivr / gcore / raw.githubusercontent 三个镜像并发竞速（15s 无响应头即放弃），失败再用 GitHub API raw 兜底 | 绕过 Pages 25 MiB 限制；国内网络下 `raw.githubusercontent.com` 常超时，并发竞速避免串行等待；下载按钮实时显示「连接中 Ns / 下载中 xx%」，前端以 Blob 保存为原文件名（jsDelivr 单文件上限 20 MB，超出自动切换后续源） |
| 提交粒度 | Git Data API 单次原子提交 | 「文件 + 清单」在一次 commit/push 完成，只触发一次 Pages 构建，不会出现数据不一致 |
| 权限 | 账号 + 密码哈希 + 加密内嵌 PAT | 登录只需账号密码；PAT 由管理员密码派生密钥（PBKDF2 + AES-GCM）加密后写入 `config.js`，解密后仅驻留内存用于写仓库 |

---

## 二、目录结构

```
doc-hub/
├── public/                    # H5 静态资源（部署到 Cloudflare Pages）
│   ├── index.html             # 用户端 H5
│   ├── admin.html             # 管理后台
│   ├── _headers               # Pages 缓存控制（清单不缓存，保证同步及时）
│   ├── css/                   # base.css / h5.css / admin.css
│   └── js/
│       ├── config.js          # ★ 部署前必改：仓库信息、管理员账号/哈希/加密凭据、上传限制
│       ├── utils.js           # 校验、格式化、Base64、SHA-256、凭据加密
│       ├── github.js          # GitHub Git Data API 原子提交封装
│       ├── h5.js              # 用户端列表/搜索/筛选/详情/下载
│       └── admin.js           # 后台登录、上传、编辑、删除、分类管理
├── data/
│   ├── documents.json         # 文档清单（元信息）
│   └── categories.json        # 分类清单
├── docs/                      # ★ 文档文件存放目录（不进入 Pages 输出）
│   └── .gitkeep
├── scripts/
│   ├── build.js               # 构建 dist/（仅复制 public + data）
│   └── serve.js               # 本地预览服务器（可选）
├── .gitignore
└── package.json
```

`data/documents.json` 格式：

```json
{
  "version": 1,
  "updatedAt": "2026-12-23T00:00:00.000Z",
  "documents": [
    {
      "id": "doc_xxx",
      "title": "员工手册 2026",
      "description": "公司制度与考勤说明",
      "categoryId": "policy",
      "fileName": "员工手册.pdf",
      "path": "docs/员工手册.pdf",
      "size": 1048576,
      "ext": "pdf",
      "sort": 10,
      "createdAt": "2026-12-23T00:00:00.000Z",
      "updatedAt": "2026-12-23T00:00:00.000Z"
    }
  ]
}
```

`data/categories.json` 格式：

```json
[
  { "id": "policy", "name": "规章制度", "sort": 1 }
]
```

---

## 三、GitHub 仓库配置

### 1. 创建仓库

1. 登录 GitHub → **New repository**。
2. 仓库名例如 `doc-hub`，可见性选 **Public**（H5 用户通过 CDN / GitHub 免鉴权下载文档；若为私有仓库，用户端无法直接下载）。
3. 不要勾选初始化 README / License，保持空仓库（或初始化后覆盖内容亦可）。
4. 默认分支建议 `main`。

### 2. 推送源码

在本地解压本套代码，修改配置后提交：

```bash
cd doc-hub
# 编辑 public/js/config.js（见下一步）
git init
git add .
git commit -m "init: doc-hub"
git branch -M main
git remote add origin https://github.com/<你的用户名>/doc-hub.git
git push -u origin main
```

### 3. 修改 `public/js/config.js`

```js
window.DOC_HUB_CONFIG = {
  owner: '你的GitHub用户名',       // 必改
  repo: 'doc-hub',                 // 必改
  branch: 'main',                  // 与 Pages 绑定的分支一致
  docsDir: 'docs',
  dataDir: 'data',
  adminAccount: 'admin',                    // 管理员账号（登录时输入）
  adminPasswordHash: '这里填生成的哈希',     // 见第 4 步
  adminTokenEncrypted: '这里填加密后的PAT',  // 见第 4 步
  adminSalt: 'doc-hub-static-admin-v1',     // 可改成一个随机字符串，改后需重算哈希与重新加密 PAT
  maxFileSize: 50 * 1024 * 1024,
  allowedExtensions: ['pdf', 'docx', 'xlsx'],
  downloadBaseUrl: '',             // 留空自动使用 jsDelivr CDN，并自动回退到其它镜像
  siteTitle: '文档下载中心',
  siteSubtitle: '快速检索 · 一键下载'
};
```

> `config.js` 会被部署到公网，**不要在此写入明文密码或明文 GitHub Token**；只保存密码哈希与用密码加密后的 Token 密文。

### 4. 生成管理员账号、密码哈希与加密 PAT

密码哈希算法：`SHA-256(adminSalt + ':' + 密码)`，输出 64 位小写十六进制。
Token 密文算法：以密码为 PBKDF2（150000 次，SHA-256，salt=`adminSalt + ':token-encryption'`）派生 AES-256-GCM 密钥，输出 `base64(iv + ciphertext)`。

任选一种方式：

- **方式 A（推荐，后台引导）**：先部署 `adminAccount: ''`、`adminPasswordHash: ''`、`adminTokenEncrypted: ''` 的版本，打开 `/admin.html`，按页面「首次使用：生成管理员配置」填写账号、密码和第 5 步的 PAT，一键生成三项配置并复制填入 `config.js` 后重新提交。也可点「仅本机启用并继续」先在本机浏览器立即使用。
- **方式 B（命令行）**：

```bash
# Node.js ≥ 16；把 myPassword / ghp_xxx / admin 替换成实际值，salt 与 config.js 保持一致
node -e '
const c=require("crypto"), salt="doc-hub-static-admin-v1", pwd="myPassword", token="ghp_xxx";
const hash=c.createHash("sha256").update(salt+":"+pwd).digest("hex");
const key=c.pbkdf2Sync(pwd, salt+":token-encryption", 150000, 32, "sha256");
const iv=c.randomBytes(12), a=c.createCipheriv("aes-256-gcm", key, iv);
const enc=Buffer.concat([a.update(token,"utf8"),a.final()]);
console.log("adminAccount: \x27admin\x27");
console.log("adminPasswordHash: \x27"+hash+"\x27");
console.log("adminTokenEncrypted: \x27"+Buffer.concat([iv,enc,a.getAuthTag()]).toString("base64")+"\x27");
'
```

把输出三项填入 `config.js`，提交推送到 GitHub。以后改密码时，需要同时重算哈希并重新加密 PAT。

### 5. 创建 GitHub 细粒度访问令牌（PAT）

管理后台靠此 Token 写入仓库：

1. 打开 <https://github.com/settings/personal-access-tokens/new>
2. **Token name**：`doc-hub-admin`
3. **Expiration**：建议 90 天（到期后重新生成并在后台重新登录）
4. **Resource owner**：选择你自己（或拥有该仓库的组织）
5. **Repository access**：**Only select repositories** → 只勾选 `doc-hub`
6. **Permissions → Repository permissions**：
   - **Contents**：`Read and write`（必需）
   - **Metadata**：`Read-only`（自动授予）
7. 点击 **Generate new token**，复制保存 `github_pat_...`（只显示一次）。

---

## 四、Cloudflare Pages 绑定与自动部署

### 1. 连接仓库

1. 登录 Cloudflare Dashboard → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**。
2. 授权 GitHub，选择刚创建的 `doc-hub` 仓库。
3. 进入构建配置：

| 配置项 | 填写值 |
| --- | --- |
| Production branch | `main` |
| Framework preset | **None** |
| Build command | `node scripts/build.js` |
| Build output directory | `dist` |
| Root directory | `/`（留空） |

4. 环境变量（可选，建议添加）：`NODE_VERSION = 18`。
5. 点击 **Save and Deploy**。首次部署约 30 秒～2 分钟。

部署完成后得到 `https://doc-hub-xxx.pages.dev`：
- 用户端：`https://doc-hub-xxx.pages.dev/`
- 管理后台：`https://doc-hub-xxx.pages.dev/admin.html`

> 可继续在 **Custom domains** 绑定自有域名（国内访问建议绑定已接入 Cloudflare 的自定义域名，稳定性优于默认 `*.pages.dev`）。

### 2. 自动部署触发方式

```
后台「上传 / 编辑 / 删除 / 分类」→ Git Data API 生成 1 次原子 commit 并 push 到 main
        → GitHub 向 Cloudflare Pages 发送 push Webhook
        → Pages 执行 node scripts/build.js 生成 dist
        → 发布新版本（通常 1~2 分钟）
        → H5 请求 /data/documents.json?t=时间戳（_headers 设置为 no-cache）拿到最新清单
```

可在 Cloudflare Pages **Deployments** 查看每次构建记录与对应的 GitHub commit 信息；后台提交成功后控制台也会打印 commit 链接。

可选优化：Pages 项目 **Settings → Builds → Build watch paths** 可配置只监听 `public/*`、`data/*`、`scripts/*` 变化（注意不要排除 `docs/*` 以外导致异常；默认全监听即可）。若某次纯文本调整不需要重建，commit message 中包含 `[skip ci]` 可跳过构建。

---

## 五、管理后台使用教程

### 1. 登录

1. 打开 `https://你的域名/admin.html`。
2. 若 `config.js` 未配置管理员凭据，按提示输入账号、密码与第 5 步创建的 GitHub PAT → 生成配置 → 建议复制填入 `config.js` 并重新部署；急着使用可点「仅本机启用并继续」。
3. **仅输入管理员账号 + 密码**，点击登录。
   - 后台会用密码核对哈希并用密码解密 `config.js` 中加密保存的 PAT，解密后的 Token 仅存于当前页面内存，不会写入 localStorage；刷新页面需重新登录。
4. 登录后右上角显示 GitHub 用户名和当前仓库，表示校验与仓库权限均通过。

### 2. 上传文档

1. 点击「+ 上传文档」，选择或拖入文件。
2. **前端即时校验（不通过直接拦截，不会发起提交）**：
   - 扩展名必须为 `.pdf`、`.docx`、`.xlsx` 之一；
   - 文件大小 ≤ 50 MB；
   - 空文件被拒绝。
   - 校验结果会在文件卡片上显示「✓ 校验通过」或「✕ 已拦截」并给出具体原因，确认按钮保持禁用。
3. 填写文档名称（自动带出文件名）、简介、分类、排序值（数字越小越靠前）。
4. 点击「确认上传并提交」：
   - 页面显示进度与当前步骤，期间请勿关闭标签页；
   - 文件与 `data/documents.json` 在**同一次 commit** 中提交到 GitHub；
   - 文件名自动做非法字符清理，与已有文件重名时自动追加时间戳后缀，避免覆盖。
5. 看到「上传成功」提示后，等待约 1~2 分钟，刷新 H5 即可看到新文档。

> 大文件提示：50 MB 文件转为 Base64 后请求体约 67 MB，建议在网络稳定、内存充足的桌面浏览器上传，并保持页面打开直至完成。

### 3. 修改文档信息

在「文档管理」列表点击「编辑」，可修改名称、简介、分类、排序值；文件本体不支持替换（如需换文件，删除后重新上传）。保存后只提交 `data/documents.json`，H5 自动同步。

### 4. 删除文档

点击「删除」并在确认框确认：一次提交同时删除 `docs/` 中文件和清单记录，不可撤销（GitHub 历史中仍可找回）。

### 5. 分类管理

切换到「分类管理」标签：
- **新增分类**：填写分类名称和排序值，自动提交 `data/categories.json`；
- **编辑分类**：修改名称和排序；
- **删除分类**：若该分类下仍有文档会给出提示并阻止删除，需先迁移或删除文档。

### 6. 修改管理员账号 / 密码

登录后台后点右上角「修改密码」：输入当前密码、新账号（可保持不变）与新密码（至少 8 位）并保存。后台会自动：

1. 用新密码重新加密仓库 PAT，生成新的 `adminPasswordHash` 与 `adminTokenEncrypted`；
2. 通过 GitHub API 读取并更新 `public/js/config.js`，做一次原子提交触发 Cloudflare Pages 重建；
3. 清除浏览器中的本机临时凭据，之后全站均需使用新账号密码登录（等待约 1~2 分钟构建完成后生效）。

> 如 PAT 到期需要轮换，先用第 5 步生成新 Token，再按第 4 步重新生成 `adminTokenEncrypted` 更新 `config.js` 即可；也可在后台「修改密码」时借机重设密码。

---

## 六、安全边界与建议

1. **静态方案的固有边界**：前端代码与配置在浏览器可见，加密后的 PAT 密文也会被公开下载，因此安全性依赖管理员密码强度（务必 ≥ 12 位且包含大小写/数字/符号）。本方案通过「密码派生密钥加密 + 细粒度 PAT 仅授权单个公开仓库 Contents 读写 + 可设置到期时间」把风险降到可控；请不要把高权限 Token 填进后台，并定期轮换 PAT（轮换后重新生成 `adminTokenEncrypted`）。
2. **密码仅防外人随意操作**：账号密码校验在前端完成，适合内部轻量管理。若文档敏感、需要强鉴权，建议在 Cloudflare 给 `admin.html` 额外启用 **Cloudflare Access**（邮箱验证码 / SSO），或改用 Cloudflare Pages Functions 在服务端托管 Token。
3. **仓库 Public = 文档公开**：任何知道下载链接的人都能下载 `docs/` 文件。密码只保护管理操作，**不保护文档内容本身**。需要文档保密时请改用私有仓库 + 鉴权下载链路（如 R2 + 签名 URL）。
4. **容量建议**：GitHub 单文件硬上限 100 MB、仓库建议 ≤ 1 GB；文档较多时建议定期压缩或按年份拆分目录，避免仓库克隆变慢。

---

## 七、本地预览与常见问题

无需安装依赖（需 Node.js ≥ 16）：

```bash
node scripts/build.js     # 生成 dist/
node scripts/serve.js     # 启动 http://127.0.0.1:4173/
```

**Q1：H5 显示「尚未完成部署配置」**
> 未修改 `public/js/config.js` 的 `owner` / `repo`，修改后重新提交推送。

**Q2：后台登录报「没有仓库写入权限」**
> 检查 PAT 是否勾选 Contents = Read and write、是否授权了目标仓库、是否过期。

**Q3：上传 40MB+ 文件失败**
> 确认未超出 50 MB；Base64 编码与上传期间不要关闭页面；国内网络访问 api.github.com 可能需要稳定代理；如仍失败可将文件压缩到 20 MB 内再试。

**Q4：后台操作成功但 H5 还是旧数据**
> 等待 1~2 分钟让 Pages 完成构建；在 H5 点右上角刷新按钮；检查 Cloudflare Pages Deployments 是否构建成功、是否绑定了正确分支与 `dist` 输出目录。

**Q5：Pages 构建报文件过大（25 MiB）**
> 确认 Build command 为 `node scripts/build.js`、输出目录为 `dist`，不要把 `docs/` 直接放在 Pages 输出目录。

**Q6：点击「下载文档」后 PDF 在浏览器内直接预览了**
> 部分手机浏览器/微信内置浏览器会优先在线打开 PDF；可点详情页「复制链接」在系统浏览器中打开后选择「下载」，或在浏览器菜单中选择保存到本地。Word / Excel 文件通常会直接下载。

**Q7：想立刻跳到浏览器界面打开**
> H5 已提供多个入口：右上角「在浏览器中打开本页」图标（新标签打开当前页）、卡片标题与「浏览器打开」按钮（新标签直接打开文档 CDN 预览）、详情弹窗的「浏览器打开」。在微信 / QQ 等内置浏览器中打开时，页面顶部会显示提示条，点击需要跳转的链接会提示点右上角 `···` 选择「在浏览器中打开」（微信限制无法由网页强制跳出）。
