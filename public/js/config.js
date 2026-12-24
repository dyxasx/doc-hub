/**
 * 部署配置（部署前必改）
 * 本文件会随 H5 一起公开，请勿在此填写 GitHub Token 或明文密码。
 * 管理员密码只保存 SHA-256 加盐哈希，Token 由管理员登录时输入并加密保存在其本机浏览器。
 */
window.DOC_HUB_CONFIG = {
  // GitHub 仓库所有者（用户名或组织名）
  owner: 'dyxasx',
  // GitHub 仓库名（不含 .git）
  repo: 'doc-hub',
  // 触发 Cloudflare Pages 自动部署的分支
  branch: 'main',

  // 文档文件与 JSON 清单在仓库中的目录
  docsDir: 'docs',
  dataDir: 'data',

  // 管理员密码哈希：SHA-256(adminSalt + ':' + 密码) 的十六进制小写字符串
  // 留空时后台首次访问会引导设置密码（可一键生成哈希）
  adminPasswordHash: 'c5e5b7df5cde5b4f0ec971d807ef7574666e031bafe8be905852e39e6bab954b',
  adminSalt: 'doc-hub-static-admin-v1',

  // 上传限制
  maxFileSize: 50 * 1024 * 1024, // 50 MB
  allowedExtensions: ['pdf', 'docx', 'xlsx'],

  // 文档下载根地址；留空默认 https://raw.githubusercontent.com/{owner}/{repo}/{branch}
  // 如需自定义域名/镜像（例如 jsDelivr 仅适合 <20MB 文件），可在此覆盖
  downloadBaseUrl: '',

  // 页面文案
  siteTitle: '文档下载中心',
  siteSubtitle: '快速检索 · 一键下载'
};

(function () {
  const c = window.DOC_HUB_CONFIG;
  c.isConfigured = function () {
    return c.owner && c.repo && !/^YOUR_/.test(c.owner) && !/^YOUR_/.test(c.repo);
  };
  c.getDownloadBase = function () {
    if (c.downloadBaseUrl) return c.downloadBaseUrl.replace(/\/+$/, '');
    return `https://raw.githubusercontent.com/${c.owner}/${c.repo}/${c.branch}`;
  };
  c.getDownloadUrl = function (repoPath) {
    const clean = String(repoPath || '').replace(/^\/+/, '');
    return c.getDownloadBase() + '/' + clean.split('/').map(encodeURIComponent).join('/');
  };
  c.getGitHubBlobUrl = function (repoPath) {
    const clean = String(repoPath || '').replace(/^\/+/, '');
    return `https://github.com/${c.owner}/${c.repo}/blob/${c.branch}/${clean.split('/').map(encodeURIComponent).join('/')}`;
  };
})();
