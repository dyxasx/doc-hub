/**
 * 部署配置（部署前必改）
 * 本文件会随 H5 一起公开，请勿在此填写 GitHub Token 或明文密码。
 * 登录只需管理员账号 + 密码；只保存密码 SHA-256 加盐哈希，
 * GitHub PAT 由管理员密码派生密钥（PBKDF2 + AES-GCM）加密后保存在 adminTokenEncrypted。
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

  // 管理员账号（登录时输入）
  adminAccount: 'yrkj',
  // 管理员密码哈希：SHA-256(adminSalt + ':' + 密码) 的十六进制小写字符串
  adminPasswordHash: 'b612784d99cf3939eab4b4cde533a71a24cdafe47c4078c0b06603d8f846467c',
  // GitHub PAT 密文：以管理员密码派生 AES-256-GCM 密钥加密，base64(iv + ciphertext + tag)
  adminTokenEncrypted: 'o3aF8TkL014z0pYksnTrkr2HjrufJFDeZfFfQ9sc7pdKlPI7y1blImzX0EX3p6F+/LzZWWdi/9wrGyMbQvnEy2tUEVM=',
  // 改密码或轮换 PAT 时需同步重算上述哈希与密文
  adminSalt: 'doc-hub-static-admin-v1',

  // 上传限制
  maxFileSize: 50 * 1024 * 1024, // 50 MB
  allowedExtensions: ['pdf', 'docx', 'xlsx'],

  // 文档下载根地址；留空默认使用 jsDelivr CDN，并在下载时自动回退到其它镜像
  // 如需自定义域名/镜像，可在此覆盖（优先级最高）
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
  c.getRawBase = function () {
    return `https://raw.githubusercontent.com/${c.owner}/${c.repo}/${c.branch}`;
  };
  c.getDownloadBase = function () {
    if (c.downloadBaseUrl) return c.downloadBaseUrl.replace(/\/+$/, '');
    return `https://cdn.jsdelivr.net/gh/${c.owner}/${c.repo}@${c.branch}`;
  };
  c.getDownloadUrl = function (repoPath) {
    const clean = String(repoPath || '').replace(/^\/+/, '');
    return c.getDownloadBase() + '/' + clean.split('/').map(encodeURIComponent).join('/');
  };
  /** 按优先级返回多个可用下载地址，供前端逐个回退 */
  c.getDownloadSources = function (repoPath) {
    const clean = String(repoPath || '').replace(/^\/+/, '');
    const encoded = clean.split('/').map(encodeURIComponent).join('/');
    const list = [];
    const add = (url, headers) => {
      if (url && !list.some(x => x.url === url)) list.push({ url, headers: headers || {} });
    };
    if (c.downloadBaseUrl) add(c.getDownloadUrl(clean));
    add(`https://cdn.jsdelivr.net/gh/${c.owner}/${c.repo}@${c.branch}/${encoded}`);
    add(`https://gcore.jsdelivr.net/gh/${c.owner}/${c.repo}@${c.branch}/${encoded}`);
    add(`${c.getRawBase()}/${encoded}`);
    add(
      `https://api.github.com/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}/contents/${encoded}?ref=${encodeURIComponent(c.branch)}`,
      { Accept: 'application/vnd.github.raw+json' }
    );
    return list;
  };
  c.getGitHubBlobUrl = function (repoPath) {
    const clean = String(repoPath || '').replace(/^\/+/, '');
    return `https://github.com/${c.owner}/${c.repo}/blob/${c.branch}/${clean.split('/').map(encodeURIComponent).join('/')}`;
  };
})();
