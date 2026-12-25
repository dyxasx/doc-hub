// Cloudflare Pages Functions - 处理所有 /api/* 请求
// v3: 读取直连 GitHub REST API（无 CDN 缓存，实时数据）；
//     写入改用 Git Data API（blobs/trees/commits/refs），突破 Contents API 的 1MB 限制；
//     写入失败会直接报错返回前端，不再静默吞掉（避免"显示成功但数据没存上"）。
// 部署：Cloudflare Pages，functions 目录自动识别
// 环境：wrangler 原生 runtime（无 Buffer，用 atob/btoa；无 Node crypto，用 Web Crypto）

// ========== 配置 ==========

function getEnv(env) {
  return {
    GH_TOKEN: env.GITHUB_TOKEN || "",
    GH_OWNER: env.GITHUB_OWNER || "dyxasx",
    GH_REPO: env.GITHUB_REPO || "doc-hub",
    GH_BRANCH: env.GITHUB_BRANCH || "main",
  };
}

const DATA_FILE = "data/store.json";
const FILES_DIR = "data/files";
const MAX_UPLOAD_SIZE = 100 * 1024 * 1024; // 单文件上限 100MB（与前端一致）
const API_VERSION = "v3";

// 内存缓存（同一 isolate 内复用，减少 GitHub API 调用；写操作会同步刷新）
let _cache = null;
let _cacheTime = 0;
const CACHE_TTL = 5000;

// ========== 默认数据 ==========

function getDefaultData(adminHash) {
  return {
    admin: { username: "admin", password: adminHash },
    categories: [
      { id: "cat-1", name: "规章制度", icon: "fa-gavel" },
      { id: "cat-2", name: "技术文档", icon: "fa-code" },
      { id: "cat-3", name: "通知公告", icon: "fa-bullhorn" },
      { id: "cat-4", name: "培训资料", icon: "fa-graduation-cap" },
      { id: "cat-5", name: "其他", icon: "fa-folder" },
    ],
    documents: [],
    initialized: true,
  };
}

// ========== 编解码工具（替代 Buffer） ==========

function b64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function bytesToB64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function strToB64(str) {
  return bytesToB64(new TextEncoder().encode(str));
}

// ========== 加密工具（Web Crypto） ==========

async function hashPassword(password) {
  const data = new TextEncoder().encode(password);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, "0")).join("");
}

// ========== 会话令牌 ==========
// HMAC-SHA256 签名令牌：密钥由服务端密钥（环境变量 GITHUB_TOKEN，不随仓库公开）
// 与当前管理员密码哈希共同派生。效果：
//   1) 未签名/伪造的 base64 令牌全部失效；
//   2) 修改管理员密码后，旧令牌自动全部失效（需重新登录）；
//   3) 不再信任仓库里公开的 data/store.json 作为签名密钥。

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 登录有效期 12 小时

function bytesToB64url(bytes) {
  return bytesToB64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function bytesFromB64url(str) {
  const s = String(str || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
  const bin = atob(s + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function getSessionKey(cfg, adminHash) {
  const material = `doc-hub-session-v2|${cfg.GH_TOKEN || "no-token"}|${adminHash || ""}`;
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function makeToken(cfg, data, username) {
  const admin = (data && data.admin) || {};
  const now = Date.now();
  const payload = {
    u: username,
    iat: now,
    exp: now + TOKEN_TTL_MS,
    r: bytesToB64url(crypto.getRandomValues(new Uint8Array(9))),
  };
  const body = bytesToB64url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await getSessionKey(cfg, admin.password || "");
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return `${body}.${bytesToB64url(new Uint8Array(sig))}`;
}

async function verifyToken(cfg, authHeader) {
  if (!authHeader) return null;
  const token = String(authHeader).replace(/^Bearer\s+/i, "").trim();
  const dot = token.indexOf(".");
  if (dot <= 0 || dot !== token.lastIndexOf(".")) return null;
  const body = token.slice(0, dot);
  const sigStr = token.slice(dot + 1);
  try {
    const data = await loadData(cfg);
    const admin = data.admin || {};
    const key = await getSessionKey(cfg, admin.password || "");
    const sig = bytesFromB64url(sigStr);
    const ok = await crypto.subtle.verify("HMAC", key, sig, new TextEncoder().encode(body));
    if (!ok) return null;
    const payload = JSON.parse(new TextDecoder().decode(bytesFromB64url(body)));
    if (!payload || !payload.u || payload.u !== admin.username) return null;
    if (!payload.exp || typeof payload.exp !== "number" || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

// ========== GitHub API（全部直连 api.github.com，无 CDN 缓存） ==========

function ghHeaders(cfg) {
  const headers = {
    "Accept": "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "doc-hub",
  };
  // 未配置 Token 时不带 Authorization，公开仓库的只读接口仍可匿名访问
  if (cfg.GH_TOKEN) headers["Authorization"] = `Bearer ${cfg.GH_TOKEN}`;
  return headers;
}

async function ghApi(cfg, apiPath, options = {}) {
  const url = `https://api.github.com/repos/${cfg.GH_OWNER}/${cfg.GH_REPO}${apiPath}`;
  return fetch(url, {
    ...options,
    headers: { ...ghHeaders(cfg), ...(options.headers || {}) },
    cf: { cacheTtl: 0, cacheEverything: false },
  });
}

async function loadData(cfg) {
  if (_cache && Date.now() - _cacheTime < CACHE_TTL) return _cache;
  let status = 0;
  try {
    // 直连 Contents API 读元数据（带认证的 API 请求不会被 CDN 缓存，永远是最新数据）
    const metaRes = await ghApi(cfg, `/contents/${DATA_FILE}?ref=${cfg.GH_BRANCH}`);
    status = metaRes.status;
    if (metaRes.status === 200) {
      const meta = await metaRes.json();
      let b64 = meta.content;
      if (!b64) {
        // store.json 超过 1MB 时 Contents API 不返回内容，改用 Blobs API（支持到 100MB）
        const blobRes = await ghApi(cfg, `/git/blobs/${meta.sha}`);
        if (blobRes.status !== 200) throw new Error(`读取 blob 失败: HTTP ${blobRes.status}`);
        b64 = (await blobRes.json()).content;
      }
      const bytes = b64ToBytes(b64.replace(/\n/g, ""));
      const text = new TextDecoder("utf-8").decode(bytes);
      _cache = JSON.parse(text);
      _cacheTime = Date.now();
      return _cache;
    }
    if (metaRes.status === 404) {
      // 首次使用：store.json 不存在，初始化默认数据
      const adminHash = await hashPassword("admin123");
      _cache = getDefaultData(adminHash);
      _cacheTime = Date.now();
      await saveData(cfg, _cache);
      return _cache;
    }
  } catch (e) {
    console.log("[store] loadData error:", e.message);
  }
  // GitHub 暂时不可达或返回异常：优先使用旧缓存兜底，避免误初始化清空全部文档
  if (_cache) return _cache;
  throw new Error(`存储读取失败（HTTP ${status}），请稍后重试`);
}

async function getBranchHead(cfg) {
  const res = await ghApi(cfg, `/git/ref/heads/${cfg.GH_BRANCH}`);
  if (res.status !== 200) throw new Error(`获取分支 HEAD 失败: HTTP ${res.status}`);
  return (await res.json()).object.sha;
}

// 通过 Git Data API 提交文件变更（支持超过 1MB 的大文件）
// changes: [{ path, sha }]，sha 为已存在的 blob sha；sha 为 null 表示删除该文件
async function commitFiles(cfg, message, changes) {
  if (!cfg.GH_TOKEN) throw new Error("GITHUB_TOKEN 未配置");

  const head = await getBranchHead(cfg);
  const headRes = await ghApi(cfg, `/git/commits/${head}`);
  if (headRes.status !== 200) throw new Error(`读取提交失败: HTTP ${headRes.status}`);
  const headCommit = await headRes.json();

  const treeRes = await ghApi(cfg, `/git/trees`, {
    method: "POST",
    body: JSON.stringify({
      base_tree: headCommit.tree.sha,
      tree: changes.map(c => ({ path: c.path, mode: "100644", type: "blob", sha: c.sha })),
    }),
  });
  if (treeRes.status !== 201) {
    throw new Error(`创建树失败: HTTP ${treeRes.status} ${(await treeRes.text()).slice(0, 200)}`);
  }
  const treeSha = (await treeRes.json()).sha;

  const commitRes = await ghApi(cfg, `/git/commits`, {
    method: "POST",
    body: JSON.stringify({ message, tree: treeSha, parents: [head] }),
  });
  if (commitRes.status !== 201) throw new Error(`创建提交失败: HTTP ${commitRes.status}`);
  const commitSha = (await commitRes.json()).sha;

  const refRes = await ghApi(cfg, `/git/refs/heads/${cfg.GH_BRANCH}`, {
    method: "PATCH",
    body: JSON.stringify({ sha: commitSha }),
  });
  if (refRes.status !== 200) {
    throw new Error(`更新分支失败: HTTP ${refRes.status}（可能存在并发写入，请重试）`);
  }
  return commitSha;
}

async function saveData(cfg, data) {
  _cache = data;
  _cacheTime = Date.now();
  if (!cfg.GH_TOKEN) return;

  const content = strToB64(JSON.stringify(data, null, 2));
  const blobRes = await ghApi(cfg, `/git/blobs`, {
    method: "POST",
    body: JSON.stringify({ content, encoding: "base64" }),
  });
  if (blobRes.status !== 201) throw new Error(`写入存储失败（blob HTTP ${blobRes.status}）`);
  const blobSha = (await blobRes.json()).sha;

  await commitFiles(cfg, "update store data", [{ path: DATA_FILE, sha: blobSha }]);
}

async function uploadFileToGitHub(cfg, filePath, base64Content) {
  if (!cfg.GH_TOKEN) throw new Error("GITHUB_TOKEN 未配置");
  const blobRes = await ghApi(cfg, `/git/blobs`, {
    method: "POST",
    body: JSON.stringify({ content: base64Content, encoding: "base64" }),
  });
  if (blobRes.status !== 201) throw new Error(`GitHub 上传失败（blob HTTP ${blobRes.status}）`);
  const blobSha = (await blobRes.json()).sha;
  await commitFiles(cfg, `upload file ${filePath}`, [{ path: filePath, sha: blobSha }]);
}

// 大文件走 GitHub Release 附件存储：uploads.github.com 接受原始二进制流（单附件上限 2GB），
// 不需要 base64（+33% 体积），也不进 Git 历史；56MB+ 文件也不会触发 blob API 的 422 过大限制。
const STORAGE_RELEASE_TAG = "doc-files-storage";
let _storageReleaseId = null;

async function getStorageRelease(cfg) {
  if (_storageReleaseId) return _storageReleaseId;
  const apiBase = `https://api.github.com/repos/${cfg.GH_OWNER}/${cfg.GH_REPO}`;
  let res = await fetch(`${apiBase}/releases/tags/${STORAGE_RELEASE_TAG}`, { headers: ghHeaders(cfg) });
  if (res.status === 200) {
    _storageReleaseId = (await res.json()).id;
    return _storageReleaseId;
  }
  if (res.status !== 404) throw new Error(`读取存储发布记录失败: HTTP ${res.status}`);
  res = await fetch(`${apiBase}/releases`, {
    method: "POST",
    headers: { ...ghHeaders(cfg), "Content-Type": "application/json" },
    body: JSON.stringify({
      tag_name: STORAGE_RELEASE_TAG,
      name: "文档文件存储",
      body: "H5 文档中心上传的文件本体（由 /api/documents/raw 上传，通过 /api/documents/:id/file 读取）。请勿手动删除此 Release 及其附件。",
      draft: false,
      prerelease: false,
    }),
  });
  if (res.status === 201) {
    _storageReleaseId = (await res.json()).id;
    return _storageReleaseId;
  }
  // 并发创建时可能返回 422：再查一次
  const retry = await fetch(`${apiBase}/releases/tags/${STORAGE_RELEASE_TAG}`, { headers: ghHeaders(cfg) });
  if (retry.status === 200) {
    _storageReleaseId = (await retry.json()).id;
    return _storageReleaseId;
  }
  const t = await res.text().catch(() => "");
  throw new Error(`创建存储发布记录失败: HTTP ${res.status}${t ? " " + t.slice(0, 120) : ""}`);
}

function makeFixedStream(len) {
  if (typeof FixedLengthStream !== "undefined") {
    const fl = new FixedLengthStream(len);
    return { readable: fl.readable, writable: fl.writable };
  }
  const ts = new TransformStream();
  return { readable: ts.readable, writable: ts.writable };
}

// 边读请求体边流入 GitHub Release 附件上传接口，内存占用只有单个分片
async function uploadStreamToRelease(cfg, readableSrc, size, assetName) {
  const releaseId = await getStorageRelease(cfg);
  const { readable, writable } = makeFixedStream(size);

  const pump = (async () => {
    const writer = writable.getWriter();
    const reader = readableSrc.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength) await writer.write(value);
      }
      await writer.close();
    } catch (err) {
      try { await reader.cancel(err); } catch (_) { /* ignore */ }
      try { await writer.abort(err); } catch (_) { /* ignore */ }
      throw err;
    }
  })();
  pump.catch(() => { /* 错误由 fetch 抛出体现 */ });

  const url = `https://uploads.github.com/repos/${cfg.GH_OWNER}/${cfg.GH_REPO}/releases/${releaseId}/assets?name=${encodeURIComponent(assetName)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { ...ghHeaders(cfg), "Content-Type": "application/octet-stream" },
    body: readable,
  });
  if (res.status !== 201) {
    const t = await res.text().catch(() => "");
    throw new Error(`GitHub 上传附件失败（HTTP ${res.status}）${t ? ": " + t.slice(0, 180) : ""}`);
  }
  return await res.json();
}

async function deleteReleaseAsset(cfg, assetId) {
  if (!cfg.GH_TOKEN || !assetId) return;
  try {
    await fetch(`https://api.github.com/repos/${cfg.GH_OWNER}/${cfg.GH_REPO}/releases/assets/${assetId}`, {
      method: "DELETE",
      headers: ghHeaders(cfg),
    });
  } catch (e) {
    console.log("[store] deleteReleaseAsset error:", e.message);
  }
}

async function deleteFileFromGitHub(cfg, filePath) {
  if (!cfg.GH_TOKEN) return;
  try {
    await commitFiles(cfg, `delete file ${filePath}`, [{ path: filePath, sha: null }]);
  } catch (e) {
    console.log("[store] deleteFile error:", e.message);
  }
}

// ========== 响应工具 ==========

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Range, x-file-size, x-doc-filename, x-doc-title, x-doc-description, x-doc-category, x-doc-mime",
  "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges",
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS_HEADERS },
  });
}

function getFileIcon(filetype) {
  const map = {
    pdf: "fa-file-pdf", doc: "fa-file-word", docx: "fa-file-word",
    xls: "fa-file-excel", xlsx: "fa-file-excel",
    ppt: "fa-file-powerpoint", pptx: "fa-file-powerpoint",
    txt: "fa-file-lines", md: "fa-file-lines", csv: "fa-file-csv",
    png: "fa-file-image", jpg: "fa-file-image", jpeg: "fa-file-image",
    gif: "fa-file-image", bmp: "fa-file-image", webp: "fa-file-image", svg: "fa-file-image",
    zip: "fa-file-zipper", rar: "fa-file-zipper", "7z": "fa-file-zipper",
    mp4: "fa-file-video", mp3: "fa-file-audio", wav: "fa-file-audio",
  };
  return map[filetype] || "fa-file";
}

function isPreviewable(filetype) {
  return ["pdf", "txt", "md", "csv", "png", "jpg", "jpeg", "gif", "bmp", "webp", "svg"].includes(filetype);
}

function isImage(filetype) {
  return ["png", "jpg", "jpeg", "gif", "bmp", "webp", "svg"].includes(filetype);
}

function formatSize(bytes) {
  if (!bytes) return "0 B";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / 1048576).toFixed(1) + " MB";
}

function safeFilename(filename) {
  return filename.replace(/[^a-zA-Z0-9._\u4e00-\u9fa5\-]/g, "_").slice(-100);
}

// ========== 入口 ==========

export async function onRequest(context) {
  const { request, env } = context;
  const cfg = getEnv(env);

  if (request.method === "OPTIONS") {
    return new Response("", { status: 200, headers: CORS_HEADERS });
  }

  const url = new URL(request.url);
  const rawPath = url.pathname;
  const segments = rawPath.replace(/^\/api\/?/, "").split("/").filter(Boolean);
  const method = request.method;

  // 解析 body（二进制直传上传走流式处理，不能提前把 body 当 JSON 读掉）
  const isRawUpload = method === "POST" && segments[0] === "documents" && segments[1] === "raw";
  let body = {};
  if (method === "POST" && !isRawUpload) {
    try { body = await request.json(); } catch { /* 非 JSON */ }
  }

  const authPayload = await verifyToken(cfg, request.headers.get("Authorization"));

  try {
    // GET /api/documents 或 /api
    if (method === "GET" && (segments.length === 0 || (segments[0] === "documents" && !segments[1]))) {
      return await handleListDocuments(cfg, url);
    }
    // GET /api/documents/:id
    if (method === "GET" && segments[0] === "documents" && segments[1] && !segments[2]) {
      return await handleGetDocument(cfg, segments[1]);
    }
    // GET /api/documents/:id/file
    if (method === "GET" && segments[0] === "documents" && segments[2] === "file") {
      return await handleDownloadFile(cfg, segments[1], request);
    }
    // POST /api/documents/raw（二进制流式上传，避免 base64 JSON 撑爆 Worker 128MB 内存）
    if (method === "POST" && segments[0] === "documents" && segments[1] === "raw") {
      if (!authPayload) return json({ error: "未登录" }, 401);
      return await handleUploadDocumentRaw(cfg, request);
    }
    // POST /api/documents
    if (method === "POST" && segments[0] === "documents" && !segments[1]) {
      if (!authPayload) return json({ error: "未登录" }, 401);
      return await handleUploadDocument(cfg, body);
    }
    // DELETE /api/documents/:id
    if (method === "DELETE" && segments[0] === "documents" && segments[1]) {
      if (!authPayload) return json({ error: "未登录" }, 401);
      return await handleDeleteDocument(cfg, segments[1]);
    }
    // GET /api/categories
    if (method === "GET" && segments[0] === "categories") {
      return await handleListCategories(cfg);
    }
    // POST /api/categories
    if (method === "POST" && segments[0] === "categories") {
      if (!authPayload) return json({ error: "未登录" }, 401);
      return await handleAddCategory(cfg, body);
    }
    // DELETE /api/categories/:id
    if (method === "DELETE" && segments[0] === "categories" && segments[1]) {
      if (!authPayload) return json({ error: "未登录" }, 401);
      return await handleDeleteCategory(cfg, segments[1]);
    }
    // GET /api/me（校验当前登录态是否仍然有效）
    if (method === "GET" && segments[0] === "me") {
      if (!authPayload) return json({ error: "未登录" }, 401);
      return json({ ok: true, username: authPayload.u, exp: authPayload.exp });
    }
    // POST /api/login
    if (method === "POST" && segments[0] === "login") {
      return await handleLogin(cfg, body);
    }
    // POST /api/password
    if (method === "POST" && segments[0] === "password") {
      if (!authPayload) return json({ error: "未登录" }, 401);
      return await handleChangePassword(cfg, body);
    }
    // GET /api/stats
    if (method === "GET" && segments[0] === "stats") {
      if (!authPayload) return json({ error: "未登录" }, 401);
      return await handleStats(cfg);
    }
    // GET /api/health
    if (method === "GET" && segments[0] === "health") {
      return json({
        ok: true,
        version: API_VERSION,
        platform: "cloudflare",
        token: cfg.GH_TOKEN ? "set" : "missing",
        repo: `${cfg.GH_OWNER}/${cfg.GH_REPO}`,
        branch: cfg.GH_BRANCH,
      });
    }

    return json({ error: "接口不存在", path: rawPath }, 404);
  } catch (err) {
    console.error("API Error:", err);
    return json({ error: "服务器错误: " + (err.message || "unknown") }, 500);
  }
}

// ========== 处理函数 ==========

async function handleLogin(cfg, body) {
  const { username, password } = body || {};
  const data = await loadData(cfg);
  const admin = data.admin || {};
  const hash = await hashPassword(password || "");

  if (!admin.username || username !== admin.username || admin.password !== hash) {
    return json({ error: "用户名或密码错误" }, 401);
  }
  return json({ token: await makeToken(cfg, data, username), username });
}

async function handleChangePassword(cfg, body) {
  const { oldPassword, newPassword } = body || {};
  const data = await loadData(cfg);
  const admin = data.admin || {};

  const oldHash = await hashPassword(oldPassword || "");
  if (admin.password !== oldHash) return json({ error: "原密码错误" }, 400);
  if (!newPassword || newPassword.length < 6) return json({ error: "新密码至少6位" }, 400);

  data.admin = { ...admin, password: await hashPassword(newPassword) };
  await saveData(cfg, data);
  return json({ success: true, message: "密码修改成功" });
}

async function handleListDocuments(cfg, url) {
  const keyword = (url.searchParams.get("q") || "").toLowerCase().trim();
  const categoryId = url.searchParams.get("category") || "";
  const page = parseInt(url.searchParams.get("page")) || 1;
  const perPage = parseInt(url.searchParams.get("perPage")) || 12;

  const data = await loadData(cfg);
  let documents = (data.documents || []).slice();

  if (keyword) {
    documents = documents.filter(d =>
      (d.title || "").toLowerCase().includes(keyword) ||
      (d.description || "").toLowerCase().includes(keyword)
    );
  }
  if (categoryId) documents = documents.filter(d => d.categoryId === categoryId);

  documents.sort((a, b) => (b.uploadTime || 0) - (a.uploadTime || 0));

  const total = documents.length;
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  const paged = documents.slice((page - 1) * perPage, page * perPage);

  const catMap = {};
  for (const c of (data.categories || [])) catMap[c.id] = c;

  const result = paged.map(d => ({
    id: d.id, title: d.title, description: d.description,
    categoryId: d.categoryId, filename: d.filename, filetype: d.filetype,
    fileSize: d.fileSize, downloadCount: d.downloadCount || 0,
    uploadTime: d.uploadTime,
    category: catMap[d.categoryId] || null,
    fileSizeFormatted: formatSize(d.fileSize),
    fileIcon: getFileIcon(d.filetype),
    isPreviewable: isPreviewable(d.filetype),
    uploadTimeFormatted: new Date(d.uploadTime).toLocaleString("zh-CN"),
  }));

  return json({ documents: result, total, page, totalPages, perPage });
}

async function handleGetDocument(cfg, id) {
  const data = await loadData(cfg);
  const doc = (data.documents || []).find(d => d.id === id);
  if (!doc) return json({ error: "文档不存在" }, 404);

  // 浏览计数只更新内存，不写回（避免每次浏览都触发 GitHub 提交）
  doc.downloadCount = (doc.downloadCount || 0) + 1;

  const cat = doc.categoryId ? (data.categories || []).find(c => c.id === doc.categoryId) : null;

  return json({
    id: doc.id, title: doc.title, description: doc.description,
    categoryId: doc.categoryId, filename: doc.filename, filetype: doc.filetype,
    mimeType: doc.mimeType, fileSize: doc.fileSize,
    downloadCount: doc.downloadCount, uploadTime: doc.uploadTime,
    hasFile: !!(doc.assetId || doc.filePath || doc.fileData),
    category: cat,
    fileSizeFormatted: formatSize(doc.fileSize),
    fileIcon: getFileIcon(doc.filetype),
    isPreviewable: isPreviewable(doc.filetype),
    isImage: isImage(doc.filetype),
    uploadTimeFormatted: new Date(doc.uploadTime).toLocaleString("zh-CN"),
  });
}

function fileResponseFromUpstream(res, headers) {
  const status = res.status === 206 ? 206 : 200;
  const out = { ...headers, "Accept-Ranges": "bytes" };
  if (status === 206) {
    const cr = res.headers.get("Content-Range");
    const cl = res.headers.get("Content-Length");
    if (cr) out["Content-Range"] = cr;
    if (cl) out["Content-Length"] = cl;
  }
  return new Response(res.body, { status, headers: out });
}

async function handleDownloadFile(cfg, id, request) {
  const data = await loadData(cfg);
  const doc = (data.documents || []).find(d => d.id === id);
  if (!doc) return json({ error: "文档不存在" }, 404);

  // 支持 HTTP Range（206），让在线预览可按页按需加载，大文件无需等整份下载完
  // 带 ?download=1 时按附件下载返回，确保手机浏览器/内置浏览器也会保存为文件
  const rangeHeader = request ? request.headers.get("Range") : null;
  let wantsDownload = false;
  try { wantsDownload = !!request && new URL(request.url).searchParams.get("download") === "1"; } catch (_) { /* ignore */ }
  const headers = {
    "Content-Type": doc.mimeType || "application/octet-stream",
    "Content-Disposition": `${wantsDownload ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(doc.filename)}`,
    "Accept-Ranges": "bytes",
    ...CORS_HEADERS,
  };

  // 新版上传的文件存在 GitHub Release 附件（uploads.github.com，支持大文件）；历史文档仍在仓库 data/files/
  if (doc.assetId) {
    const assetApi = `https://api.github.com/repos/${cfg.GH_OWNER}/${cfg.GH_REPO}/releases/assets/${doc.assetId}`;
    const reqHeaders = { ...ghHeaders(cfg), Accept: "application/octet-stream" };
    if (rangeHeader) reqHeaders["Range"] = rangeHeader;
    let res = await fetch(assetApi, {
      headers: reqHeaders,
      redirect: "follow",
      cf: { cacheTtl: 0, cacheEverything: false },
    });
    if (res.status !== 200 && res.status !== 206 && doc.assetUrl) {
      res = await fetch(doc.assetUrl, {
        headers: rangeHeader ? { Range: rangeHeader } : undefined,
        redirect: "follow",
        cf: { cacheTtl: 0, cacheEverything: false },
      });
    }
    if (res.status === 200 || res.status === 206) {
      return fileResponseFromUpstream(res, headers);
    }
  }

  // 历史文档：文件本体存在 GitHub 仓库 data/files/ 目录
  // 文件路径含唯一ID、内容不可变，直接走 raw（带认证头回源拿数据，不受 CDN 缓存影响）
  if (doc.filePath) {
    const rawUrl = `https://raw.githubusercontent.com/${cfg.GH_OWNER}/${cfg.GH_REPO}/${cfg.GH_BRANCH}/${doc.filePath}`;
    const headersRaw = cfg.GH_TOKEN ? { "Authorization": `Bearer ${cfg.GH_TOKEN}` } : {};
    if (rangeHeader) headersRaw["Range"] = rangeHeader;
    const res = await fetch(rawUrl, { headers: headersRaw, cf: { cacheTtl: 0, cacheEverything: false } });
    if (res.status === 200 || res.status === 206) {
      return fileResponseFromUpstream(res, headers);
    }
  }

  // 旧版兼容：fileData 内嵌 base64
  if (doc.fileData) {
    const bytes = b64ToBytes(doc.fileData);
    return new Response(bytes, { status: 200, headers });
  }

  return json({ error: "文件数据不存在" }, 404);
}

// 二进制流式上传：请求体就是文件本身，元数据放请求头（encodeURIComponent 编码）
async function handleUploadDocumentRaw(cfg, request) {
  const h = request.headers;
  const dec = (v) => { try { return decodeURIComponent(v || "").trim(); } catch (_) { return ""; } };
  const filename = dec(h.get("x-doc-filename"));
  const title = dec(h.get("x-doc-title"));
  const description = dec(h.get("x-doc-description"));
  const categoryId = dec(h.get("x-doc-category"));
  const mimeType = dec(h.get("x-doc-mime")) || "application/octet-stream";
  const size = parseInt(h.get("x-file-size") || "0", 10);

  if (!filename) return json({ error: "缺少文件信息" }, 400);
  if (!size || size <= 0) return json({ error: "缺少文件内容" }, 400);
  if (size > MAX_UPLOAD_SIZE) return json({ error: "文件太大，最大支持100MB" }, 400);
  if (!request.body) return json({ error: "缺少文件内容" }, 400);

  // 1. 先读最新数据（读取失败立即报错，不会留下孤儿文件）
  const data = await loadData(cfg);

  const docId = "doc-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
  const safeName = safeFilename(filename);

  // 2. 流式上传文件本体到 GitHub Release 附件（不经 base64、不进 Git 历史，大文件不占 Worker 内存）
  const asset = await uploadStreamToRelease(cfg, request.body, size, `${docId}-${safeName}`);

  // 3. 元数据写入 store.json；失败则回滚删除刚上传的附件
  const doc = {
    id: docId,
    title: title || filename.replace(/\.[^.]+$/, ""),
    description: description || "",
    categoryId: categoryId || null,
    filename,
    filetype: filename.split(".").pop().toLowerCase(),
    mimeType,
    fileSize: size,
    assetId: asset.id,
    assetUrl: asset.browser_download_url,
    downloadCount: 0,
    uploadTime: Date.now(),
  };

  try {
    data.documents = data.documents || [];
    data.documents.push(doc);
    await saveData(cfg, data);
  } catch (err) {
    await deleteReleaseAsset(cfg, asset.id);
    throw err;
  }

  return json({ success: true, message: "上传成功", id: docId, title: doc.title });
}

async function handleUploadDocument(cfg, body) {
  const { title, description, categoryId, filename, filetype, mimeType, fileData } = body || {};

  if (!filename || !fileData) return json({ error: "缺少文件信息" }, 400);

  const bytes = b64ToBytes(fileData);
  const fileSize = bytes.length;

  // 单文件最大 100MB（与前端一致）
  if (fileSize > MAX_UPLOAD_SIZE) {
    return json({ error: "文件太大，最大支持100MB" }, 400);
  }

  // 1. 先读最新数据（读取失败立即报错，不会留下孤儿文件）
  const data = await loadData(cfg);

  const docId = "doc-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
  const safeName = safeFilename(filename);
  const filePath = `${FILES_DIR}/${docId}-${safeName}`;

  // 2. 文件本体上传到 GitHub 仓库（Git Data API，支持大文件）
  await uploadFileToGitHub(cfg, filePath, fileData);

  // 3. 元数据写入 store.json（不再内嵌 base64）
  const doc = {
    id: docId,
    title: title || filename.replace(/\.[^.]+$/, ""),
    description: description || "",
    categoryId: categoryId || null,
    filename,
    filetype: filetype || filename.split(".").pop().toLowerCase(),
    mimeType: mimeType || "application/octet-stream",
    fileSize,
    filePath,
    downloadCount: 0,
    uploadTime: Date.now(),
  };

  data.documents = data.documents || [];
  data.documents.push(doc);
  await saveData(cfg, data);

  return json({ success: true, message: "上传成功", id: docId, title: doc.title });
}

async function handleDeleteDocument(cfg, id) {
  const data = await loadData(cfg);
  const idx = (data.documents || []).findIndex(d => d.id === id);
  if (idx === -1) return json({ error: "文档不存在" }, 404);

  const doc = data.documents[idx];
  if (doc.assetId) await deleteReleaseAsset(cfg, doc.assetId);
  else if (doc.filePath) await deleteFileFromGitHub(cfg, doc.filePath);

  data.documents.splice(idx, 1);
  await saveData(cfg, data);
  return json({ success: true, message: `文档「${doc.title}」已删除` });
}

async function handleListCategories(cfg) {
  const data = await loadData(cfg);
  const docCountMap = {};
  for (const doc of (data.documents || [])) {
    if (doc.categoryId) docCountMap[doc.categoryId] = (docCountMap[doc.categoryId] || 0) + 1;
  }
  const result = (data.categories || []).map(c => ({ ...c, docCount: docCountMap[c.id] || 0 }));
  result.sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  return json({ categories: result });
}

async function handleAddCategory(cfg, body) {
  const { name, icon } = body || {};
  if (!name) return json({ error: "分类名称不能为空" }, 400);

  const data = await loadData(cfg);
  const categories = data.categories || [];
  if (categories.some(c => c.name === name)) return json({ error: "分类已存在" }, 400);

  const cat = { id: "cat-" + Date.now(), name, icon: icon || "fa-folder" };
  data.categories = [...categories, cat];
  await saveData(cfg, data);
  return json({ success: true, message: "分类添加成功", category: cat });
}

async function handleDeleteCategory(cfg, id) {
  const data = await loadData(cfg);
  data.categories = (data.categories || []).filter(c => c.id !== id);
  await saveData(cfg, data);
  return json({ success: true, message: "分类已删除" });
}

async function handleStats(cfg) {
  const data = await loadData(cfg);
  const documents = data.documents || [];
  let totalSize = 0, totalDownloads = 0;
  for (const doc of documents) {
    totalSize += doc.fileSize || 0;
    totalDownloads += doc.downloadCount || 0;
  }
  return json({
    totalDocs: documents.length,
    totalCategories: (data.categories || []).length,
    totalDownloads,
    totalSize,
    totalSizeFormatted: formatSize(totalSize),
  });
}
