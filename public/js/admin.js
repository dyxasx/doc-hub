/** 文档管理后台逻辑（纯静态 + GitHub API 原子提交） */
(function () {
  const cfg = window.DOC_HUB_CONFIG;
  const U = window.DocHubUtils;
  const GitHubStore = window.DocHubGitHub;
  const $ = U.$;

  const LS_LOCAL_ACCOUNT = 'dochub_local_account_v1';
  const LS_LOCAL_HASH = 'dochub_local_password_hash_v1';
  const LS_ENC_TOKEN = 'dochub_encrypted_token_v1';

  const state = {
    token: '',
    password: '',
    githubUser: '',
    store: null,
    docsData: { version: 1, updatedAt: '', documents: [] },
    categories: [],
    filterKeyword: '',
    filterCategory: 'all',
    selectedFile: null,
    editDoc: null,
    editCat: null,
    confirmAction: null
  };

  const docsPath = () => `${cfg.dataDir}/documents.json`;
  const catsPath = () => `${cfg.dataDir}/categories.json`;

  function setBusy(show, text) {
    $('#busy-mask').hidden = !show;
    if (text) $('#busy-text').textContent = text;
  }

  function effectiveAccount() {
    return cfg.adminAccount || localStorage.getItem(LS_LOCAL_ACCOUNT) || '';
  }

  function effectiveHash() {
    return cfg.adminPasswordHash || localStorage.getItem(LS_LOCAL_HASH) || '';
  }

  function effectiveEncryptedToken() {
    return cfg.adminTokenEncrypted || localStorage.getItem(LS_ENC_TOKEN) || '';
  }

  function hasAdminConfig() {
    return !!(effectiveAccount() && effectiveHash() && effectiveEncryptedToken());
  }

  function showError(id, msg) {
    const el = $('#' + id);
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('show', !!msg);
  }

  function openModal(id) { $('#' + id).classList.add('open'); }
  function closeModal(id) { $('#' + id).classList.remove('open'); }

  function askConfirm(text, action) {
    $('#confirm-text').textContent = text;
    state.confirmAction = action;
    openModal('confirm-mask');
  }

  function catName(id) {
    const c = state.categories.find(x => x.id === id);
    return c ? c.name : '未分类';
  }

  function nextSort() {
    const arr = state.docsData.documents.map(d => Number(d.sort) || 0);
    return arr.length ? Math.max(...arr) + 10 : 10;
  }

  function catOptions(selected) {
    return state.categories.map(c =>
      `<option value="${U.escapeHtml(c.id)}" ${c.id === selected ? 'selected' : ''}>${U.escapeHtml(c.name)}</option>`
    ).join('');
  }

  /* ---------------- 登录与初始化 ---------------- */

  function init() {
    if (!cfg.isConfigured()) {
      showError('login-error', '请先在 public/js/config.js 中填写 owner 与 repo，再重新部署。');
      $('#btn-login').disabled = true;
    }
    if (!hasAdminConfig()) $('#setup-box').hidden = false;
    bindEvents();
  }

  async function doLogin(e) {
    if (e) e.preventDefault();
    showError('login-error', '');
    try {
      const account = $('#login-account').value.trim();
      const pwd = $('#login-pwd').value;
      const expectedAccount = effectiveAccount();
      const hash = effectiveHash();
      const encToken = effectiveEncryptedToken();
      if (!expectedAccount || !hash || !encToken) { showError('login-error', '请先完成管理员初始化配置'); return; }
      if (!account) { showError('login-error', '请输入管理员账号'); return; }
      if (!pwd) { showError('login-error', '请输入管理员密码'); return; }
      if (!window.crypto || !crypto.subtle) {
        showError('login-error', '当前浏览器环境不支持加密校验，请改用系统浏览器打开后台（或检查是否启用了 HTTPS/代理拦截）');
        return;
      }

      document.title = 'STEP:hash';
      const actual = await U.hashPassword(pwd, cfg.adminSalt);
      if (account !== expectedAccount || actual !== hash) {
        showError('login-error', '账号或密码不正确');
        return;
      }

      document.title = 'STEP:decrypt';
      setBusy(true, '正在校验身份与仓库权限…');
      try {
        let token;
        try {
          token = await U.decryptToken(encToken, pwd, cfg.adminSalt);
        } catch (e) {
          throw new Error('仓库写入凭据解密失败：' + ((e && (e.message || e.name)) || '未知错误'));
        }
        if (!token) throw new Error('仓库写入凭据为空，请重新生成管理员配置');

        const store = new GitHubStore(cfg, token);
        let login;
        document.title = 'STEP:verify';
        try {
          login = await store.verifyToken();
        } catch (e) {
          throw new Error('GitHub 身份校验失败：' + ((e && e.message) || '未知错误'));
        }
        document.title = 'STEP:load';
        state.token = token;
        state.password = pwd;
        state.githubUser = login;
        state.store = store;
        $('#login-view').hidden = true;
        $('#app-view').hidden = false;
        $('#repo-pill').textContent = `${cfg.owner}/${cfg.repo} · ${cfg.branch}`;
        $('#user-pill').textContent = '@' + login;
        await loadData();
      } catch (err) {
        document.title = 'STEP:err:' + (err.message || '?');
        showError('login-error', err.message);
      } finally {
        setBusy(false);
      }
    } catch (err) {
      document.title = 'STEP:outererr:' + ((err && err.message) || '?');
      console.error('[doc-hub] login error:', err);
      showError('login-error', '登录异常：' + ((err && err.message) || String(err)));
      setBusy(false);
    }
  }

  async function loadData() {
    setBusy(true, '正在读取 GitHub 仓库清单…');
    try {
      const [docRes, catRes] = await Promise.all([
        state.store.readJSON(docsPath()),
        state.store.readJSON(catsPath())
      ]);
      state.docsData = docRes.data || { version: 1, updatedAt: '', documents: [] };
      if (!Array.isArray(state.docsData.documents)) state.docsData.documents = [];
      state.categories = Array.isArray(catRes.data) ? catRes.data : [];
      state.categories.sort((a, b) => (a.sort || 0) - (b.sort || 0));
      renderDocFilter();
      renderDocs();
      renderCats();
    } catch (err) {
      U.toast('加载仓库数据失败：' + err.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  /* ---------------- 渲染 ---------------- */

  function renderDocFilter() {
    const val = state.filterCategory;
    $('#doc-filter-cat').innerHTML = `<option value="all">全部分类</option>` + catOptions(val);
    if (!state.categories.some(c => c.id === val)) state.filterCategory = 'all';
    $('#doc-filter-cat').value = state.filterCategory;
  }

  function renderDocs() {
    const kw = state.filterKeyword.trim().toLowerCase();
    const arr = state.docsData.documents.filter(d => {
      if (state.filterCategory !== 'all' && d.categoryId !== state.filterCategory) return false;
      if (!kw) return true;
      return [d.title, d.description, d.fileName].some(v => String(v || '').toLowerCase().includes(kw));
    }).sort((a, b) => (a.sort || 0) - (b.sort || 0) || new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

    $('#doc-count').textContent = `${arr.length} / ${state.docsData.documents.length} 份`;
    $('#doc-empty').hidden = arr.length > 0;
    $('#doc-tbody').innerHTML = arr.map(d => {
      const meta = U.fileMeta(d.ext || U.extOf(d.fileName));
      const url = cfg.getDownloadUrl(d.path);
      return `<tr>
        <td><span class="badge-type table-type ${meta.cls}">${meta.label}</span></td>
        <td>
          <div class="cell-title">${U.escapeHtml(d.title)}</div>
          ${d.description ? `<div class="cell-desc" title="${U.escapeHtml(d.description)}">${U.escapeHtml(d.description)}</div>` : ''}
          <div style="font-size:11px;color:var(--text-3);margin-top:3px">${U.escapeHtml(d.fileName || d.path)}</div>
        </td>
        <td><span class="cat-tag">${U.escapeHtml(catName(d.categoryId))}</span></td>
        <td>${U.formatSize(d.size)}</td>
        <td>${Number(d.sort) || 0}</td>
        <td>${U.formatDate(d.updatedAt || d.createdAt)}</td>
        <td><div class="cell-actions">
          <button class="btn btn-ghost btn-sm" data-edit="${U.escapeHtml(d.id)}">编辑</button>
          <button class="btn btn-danger btn-sm" data-del="${U.escapeHtml(d.id)}">删除</button>
          <a class="btn btn-soft btn-sm" href="${U.escapeHtml(url)}" target="_blank" rel="noopener">打开</a>
        </div></td>
      </tr>`;
    }).join('');

    U.$$('[data-edit]', $('#doc-tbody')).forEach(b => b.addEventListener('click', () => openEditDoc(b.dataset.edit)));
    U.$$('[data-del]', $('#doc-tbody')).forEach(b => b.addEventListener('click', () => confirmDeleteDoc(b.dataset.del)));
  }

  function renderCats() {
    $('#cat-count').textContent = `${state.categories.length} 个分类`;
    $('#cat-tbody').innerHTML = state.categories.map(c => {
      const count = state.docsData.documents.filter(d => d.categoryId === c.id).length;
      return `<tr>
        <td class="cell-title">${U.escapeHtml(c.name)}</td>
        <td style="color:var(--text-3);font-family:monospace;font-size:12px">${U.escapeHtml(c.id)}</td>
        <td>${Number(c.sort) || 0}</td>
        <td>${count} 份</td>
        <td><div class="cell-actions">
          <button class="btn btn-ghost btn-sm" data-edit-cat="${U.escapeHtml(c.id)}">编辑</button>
          <button class="btn btn-danger btn-sm" data-del-cat="${U.escapeHtml(c.id)}">删除</button>
        </div></td>
      </tr>`;
    }).join('') || `<tr><td colspan="5" class="empty-tip">暂无分类</td></tr>`;

    U.$$('[data-edit-cat]', $('#cat-tbody')).forEach(b => b.addEventListener('click', () => openEditCat(b.dataset.editCat)));
    U.$$('[data-del-cat]', $('#cat-tbody')).forEach(b => b.addEventListener('click', () => confirmDeleteCat(b.dataset.delCat)));
  }

  /* ---------------- 上传文档 ---------------- */

  function resetUploadForm() {
    state.selectedFile = null;
    $('#file-input').value = '';
    $('#file-preview').hidden = true;
    $('#file-preview').classList.remove('invalid');
    showError('upload-file-error', '');
    $('#up-title').value = '';
    $('#up-desc').value = '';
    $('#up-sort').value = nextSort();
    $('#up-cat').innerHTML = catOptions(state.categories[0] && state.categories[0].id);
    $('#upload-progress').hidden = true;
    $('#upload-progress-bar').style.width = '0%';
    $('#btn-submit-upload').disabled = true;
  }

  function handleSelectedFile(file) {
    state.selectedFile = file || null;
    showError('upload-file-error', '');
    const preview = $('#file-preview');
    if (!file) {
      preview.hidden = true;
      $('#btn-submit-upload').disabled = true;
      return;
    }
    const check = U.validateFile(file, cfg);
    preview.hidden = false;
    preview.classList.toggle('invalid', !check.ok);
    const meta = U.fileMeta(check.ext || U.extOf(file.name));
    preview.innerHTML = `
      <span class="badge-type ${meta.cls}">${meta.label}</span>
      <div style="flex:1;min-width:0">
        <div class="fp-name">${U.escapeHtml(file.name)}</div>
        <div class="fp-size">${U.formatSize(file.size)}</div>
      </div>
      <span class="fp-ok">${check.ok ? '✓ 校验通过' : '✕ 已拦截'}</span>`;

    if (!check.ok) {
      showError('upload-file-error', check.error);
      $('#btn-submit-upload').disabled = true;
      return;
    }
    $('#btn-submit-upload').disabled = false;
    $('#up-title').value = file.name.replace(/\.[^.]+$/, '');
    $('#up-sort').value = nextSort();
  }

  function uniqueDocPath(fileName) {
    const safe = U.safeFileName(fileName);
    const base = `${cfg.docsDir}/${safe}`;
    const exists = state.docsData.documents.some(d => d.path === base);
    if (!exists) return base;
    const dot = safe.lastIndexOf('.');
    const stem = dot > 0 ? safe.slice(0, dot) : safe;
    const ext = dot > 0 ? safe.slice(dot) : '';
    return `${cfg.docsDir}/${stem}-${Date.now().toString(36)}${ext}`;
  }

  async function submitUpload() {
    const file = state.selectedFile;
    const check = U.validateFile(file, cfg); // 提交前二次校验，防止绕过
    if (!check.ok) { showError('upload-file-error', check.error); return; }
    const title = $('#up-title').value.trim();
    const description = $('#up-desc').value.trim();
    const categoryId = $('#up-cat').value;
    const sort = Number($('#up-sort').value) || 100;
    if (!title) { U.toast('请填写文档名称', 'error'); return; }
    if (!categoryId) { U.toast('请先新增至少一个分类', 'error'); return; }

    const now = new Date().toISOString();
    const path = uniqueDocPath(file.name);
    const entry = {
      id: U.uid('doc'),
      title,
      description,
      categoryId,
      fileName: file.name,
      path,
      size: file.size,
      ext: check.ext,
      sort,
      createdAt: now,
      updatedAt: now
    };

    const progress = $('#upload-progress');
    const pText = $('#upload-progress-text');
    const pBar = $('#upload-progress-bar');
    progress.hidden = false;
    $('#btn-submit-upload').disabled = true;

    try {
      pText.textContent = `正在读取并编码文件（${U.formatSize(file.size)}）…`;
      pBar.style.width = '10%';
      const fileBase64 = await U.fileToBase64(file);

      const manifest = {
        version: 1,
        updatedAt: now,
        documents: [...state.docsData.documents, entry]
      };
      const res = await state.store.commitChanges({
        message: `docs: 上传文档《${title}》`,
        changes: [
          { path, base64: fileBase64 },
          { path: docsPath(), base64: U.base64FromUTF8(JSON.stringify(manifest, null, 2) + '\n') }
        ],
        onProgress: (text, pct) => { pText.textContent = text; pBar.style.width = pct + '%'; }
      });
      closeModal('upload-mask');
      U.toast('上传成功，已自动提交 GitHub 并触发 Pages 更新', 'success');
      console.info('[doc-hub] commit:', res.html_url);
      await loadData();
    } catch (err) {
      pText.textContent = '上传失败：' + err.message;
      U.toast(err.message, 'error');
      $('#btn-submit-upload').disabled = false;
    }
  }

  /* ---------------- 编辑/删除文档 ---------------- */

  function openEditDoc(id) {
    const doc = state.docsData.documents.find(d => d.id === id);
    if (!doc) return;
    state.editDoc = doc;
    $('#ed-file').value = `${doc.fileName}（${U.formatSize(doc.size)}）`;
    $('#ed-title').value = doc.title || '';
    $('#ed-desc').value = doc.description || '';
    $('#ed-cat').innerHTML = catOptions(doc.categoryId);
    $('#ed-sort').value = Number(doc.sort) || 0;
    openModal('edit-mask');
  }

  async function saveEditDoc() {
    const doc = state.editDoc;
    if (!doc) return;
    const title = $('#ed-title').value.trim();
    if (!title) { U.toast('文档名称不能为空', 'error'); return; }
    const updated = {
      ...doc,
      title,
      description: $('#ed-desc').value.trim(),
      categoryId: $('#ed-cat').value,
      sort: Number($('#ed-sort').value) || 0,
      updatedAt: new Date().toISOString()
    };
    const manifest = {
      version: 1,
      updatedAt: updated.updatedAt,
      documents: state.docsData.documents.map(d => d.id === doc.id ? updated : d)
    };
    setBusy(true, '正在提交修改…');
    try {
      const res = await state.store.commitChanges({
        message: `docs: 更新文档《${title}》信息`,
        changes: [{ path: docsPath(), base64: U.base64FromUTF8(JSON.stringify(manifest, null, 2) + '\n') }]
      });
      closeModal('edit-mask');
      U.toast('修改已提交，H5 将在构建完成后更新', 'success');
      console.info('[doc-hub] commit:', res.html_url);
      await loadData();
    } catch (err) {
      U.toast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  function confirmDeleteDoc(id) {
    const doc = state.docsData.documents.find(d => d.id === id);
    if (!doc) return;
    askConfirm(`确定删除文档《${doc.title}》吗？\n\n将同时删除仓库中的文件 ${doc.path} 与清单记录，操作会提交到 GitHub 且不可撤销。`, async () => {
      const now = new Date().toISOString();
      const manifest = {
        version: 1,
        updatedAt: now,
        documents: state.docsData.documents.filter(d => d.id !== doc.id)
      };
      setBusy(true, '正在提交删除…');
      try {
        const res = await state.store.commitChanges({
          message: `docs: 删除文档《${doc.title}》`,
          changes: [
            { path: doc.path, base64: null },
            { path: docsPath(), base64: U.base64FromUTF8(JSON.stringify(manifest, null, 2) + '\n') }
          ]
        });
        U.toast('文档已删除并提交 GitHub', 'success');
        console.info('[doc-hub] commit:', res.html_url);
        await loadData();
      } catch (err) {
        U.toast(err.message, 'error');
      } finally {
        setBusy(false);
      }
    });
  }

  /* ---------------- 分类管理 ---------------- */

  function openAddCat() {
    state.editCat = null;
    $('#cat-modal-title').textContent = '新增分类';
    $('#cat-name').value = '';
    $('#cat-sort').value = (state.categories.length ? Math.max(...state.categories.map(c => Number(c.sort) || 0)) + 10 : 10);
    openModal('cat-mask');
  }

  function openEditCat(id) {
    const cat = state.categories.find(c => c.id === id);
    if (!cat) return;
    state.editCat = cat;
    $('#cat-modal-title').textContent = '编辑分类';
    $('#cat-name').value = cat.name;
    $('#cat-sort').value = Number(cat.sort) || 0;
    openModal('cat-mask');
  }

  async function saveCat() {
    const name = $('#cat-name').value.trim();
    if (!name) { U.toast('请填写分类名称', 'error'); return; }
    const sort = Number($('#cat-sort').value) || 0;
    let categories;
    if (state.editCat) {
      categories = state.categories.map(c => c.id === state.editCat.id ? { ...c, name, sort } : c);
    } else {
      categories = [...state.categories, { id: U.uid('cat'), name, sort }];
    }
    categories.sort((a, b) => (a.sort || 0) - (b.sort || 0));
    setBusy(true, '正在提交分类变更…');
    try {
      const res = await state.store.commitChanges({
        message: `docs: ${state.editCat ? '修改' : '新增'}分类《${name}》`,
        changes: [{ path: catsPath(), base64: U.base64FromUTF8(JSON.stringify(categories, null, 2) + '\n') }]
      });
      closeModal('cat-mask');
      U.toast('分类已提交 GitHub', 'success');
      console.info('[doc-hub] commit:', res.html_url);
      await loadData();
    } catch (err) {
      U.toast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  function confirmDeleteCat(id) {
    const cat = state.categories.find(c => c.id === id);
    if (!cat) return;
    const used = state.docsData.documents.filter(d => d.categoryId === id).length;
    if (used > 0) {
      U.toast(`该分类下还有 ${used} 份文档，请先调整这些文档的分类或删除文档`, 'error');
      return;
    }
    askConfirm(`确定删除分类「${cat.name}」吗？`, async () => {
      const categories = state.categories.filter(c => c.id !== id);
      setBusy(true, '正在提交删除…');
      try {
        const res = await state.store.commitChanges({
          message: `docs: 删除分类《${cat.name}》`,
          changes: [{ path: catsPath(), base64: U.base64FromUTF8(JSON.stringify(categories, null, 2) + '\n') }]
        });
        U.toast('分类已删除并提交 GitHub', 'success');
        console.info('[doc-hub] commit:', res.html_url);
        await loadData();
      } catch (err) {
        U.toast(err.message, 'error');
      } finally {
        setBusy(false);
      }
    });
  }

  /* ---------------- 修改管理员账号/密码 ---------------- */

  function replaceConfigField(text, key, value) {
    const re = new RegExp(`(\\b${key}\\s*:\\s*)(['"])[^'"]*\\2`, 'm');
    if (!re.test(text)) throw new Error(`config.js 中缺少 ${key} 字段，无法自动更新`);
    return text.replace(re, (_, prefix, quote) => {
      const safe = String(value).replace(/\\/g, '\\\\').replace(new RegExp(quote, 'g'), '\\' + quote);
      return prefix + quote + safe + quote;
    });
  }

  function openChangePwd() {
    $('#pwd-old').value = '';
    $('#pwd-account').value = effectiveAccount();
    $('#pwd-new').value = '';
    $('#pwd-new2').value = '';
    showError('pwd-error', '');
    openModal('pwd-mask');
    $('#pwd-old').focus();
  }

  async function saveChangePwd() {
    showError('pwd-error', '');
    const oldPwd = $('#pwd-old').value;
    const account = $('#pwd-account').value.trim();
    const newPwd = $('#pwd-new').value;
    const newPwd2 = $('#pwd-new2').value;
    if (!oldPwd) return showError('pwd-error', '请输入当前密码');
    if (await U.hashPassword(oldPwd, cfg.adminSalt) !== effectiveHash()) {
      return showError('pwd-error', '当前密码不正确');
    }
    if (!account) return showError('pwd-error', '请输入管理员账号');
    if (newPwd.length < 8) return showError('pwd-error', '新密码至少 8 位');
    if (newPwd !== newPwd2) return showError('pwd-error', '两次输入的新密码不一致');
    if (account === effectiveAccount() && newPwd === oldPwd) {
      return showError('pwd-error', '账号和密码均未变化');
    }
    if (!state.token) return showError('pwd-error', '登录凭据已失效，请重新登录');

    setBusy(true, '正在加密新凭据并更新 config.js…');
    try {
      const newHash = await U.hashPassword(newPwd, cfg.adminSalt);
      const newEnc = await U.encryptToken(state.token, newPwd, cfg.adminSalt);
      const cfgPath = 'public/js/config.js';
      const file = await state.store.readFile(cfgPath);
      let text = file.text;
      text = replaceConfigField(text, 'adminAccount', account);
      text = replaceConfigField(text, 'adminPasswordHash', newHash);
      text = replaceConfigField(text, 'adminTokenEncrypted', newEnc);

      const res = await state.store.commitChanges({
        message: 'chore: 更新管理员账号与密码',
        changes: [{ path: cfgPath, base64: U.base64FromUTF8(text) }]
      });
      console.info('[doc-hub] password updated:', res.html_url);

      cfg.adminAccount = account;
      cfg.adminPasswordHash = newHash;
      cfg.adminTokenEncrypted = newEnc;
      state.password = newPwd;
      localStorage.removeItem(LS_LOCAL_ACCOUNT);
      localStorage.removeItem(LS_LOCAL_HASH);
      localStorage.removeItem(LS_ENC_TOKEN);

      closeModal('pwd-mask');
      $('#pwd-old').value = ''; $('#pwd-new').value = ''; $('#pwd-new2').value = '';
      U.toast('已提交 GitHub，约 1~2 分钟后生效，届时请用新账号密码登录', 'success');
    } catch (err) {
      showError('pwd-error', err.message);
    } finally {
      setBusy(false);
    }
  }

  /* ---------------- 事件绑定 ---------------- */

  function bindEvents() {
    $('#btn-gen-hash').addEventListener('click', async () => {
      const account = $('#setup-account').value.trim();
      const a = $('#setup-pwd').value, b = $('#setup-pwd2').value;
      const token = $('#setup-token').value.trim();
      showError('setup-error', '');
      if (!account) return showError('setup-error', '请输入管理员账号');
      if (a.length < 8) return showError('setup-error', '密码长度至少 8 位');
      if (a !== b) return showError('setup-error', '两次输入的密码不一致');
      if (!token) return showError('setup-error', '请输入 GitHub Personal Access Token');
      setBusy(true, '正在生成加密配置…');
      try {
        const hash = await U.hashPassword(a, cfg.adminSalt);
        const enc = await U.encryptToken(token, a, cfg.adminSalt);
        const safeAccount = account.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        $('#hash-output').value =
          `adminAccount: '${safeAccount}',\n` +
          `adminPasswordHash: '${hash}',\n` +
          `adminTokenEncrypted: '${enc}'`;
        $('#hash-box').hidden = false;
        $('#setup-pwd').value = ''; $('#setup-pwd2').value = ''; $('#setup-token').value = '';
        U.toast('配置已生成，请复制并填入 public/js/config.js', 'success');
      } catch (err) {
        showError('setup-error', err.message);
      } finally {
        setBusy(false);
      }
    });
    $('#btn-copy-hash').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText($('#hash-output').value); U.toast('已复制', 'success'); }
      catch (_) { $('#hash-output').select(); document.execCommand('copy'); U.toast('已复制', 'success'); }
    });
    $('#btn-local-hash').addEventListener('click', () => {
      const account = $('#setup-account').value.trim();
      const text = $('#hash-output').value;
      if (!account || !text) return;
      const hash = (text.match(/adminPasswordHash: '([^']+)'/) || [])[1];
      const enc = (text.match(/adminTokenEncrypted: '([^']+)'/) || [])[1];
      if (!hash || !enc) return;
      localStorage.setItem(LS_LOCAL_ACCOUNT, account);
      localStorage.setItem(LS_LOCAL_HASH, hash);
      localStorage.setItem(LS_ENC_TOKEN, enc);
      $('#setup-box').hidden = true;
      U.toast('已在本机启用，请输入账号和密码登录', 'success');
      $('#login-account').value = account;
      $('#login-pwd').focus();
    });
    $('#login-form').addEventListener('submit', doLogin);

    $('#btn-change-pwd').addEventListener('click', openChangePwd);
    $('#btn-save-pwd').addEventListener('click', saveChangePwd);

    $('#btn-logout').addEventListener('click', () => {
      state.token = ''; state.password = ''; state.store = null;
      $('#login-pwd').value = '';
      $('#app-view').hidden = true; $('#login-view').hidden = false;
      $('#login-error').textContent = '';
    });

    U.$$('.tab').forEach(tab => tab.addEventListener('click', () => {
      U.$$('.tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      $('#panel-docs').hidden = tab.dataset.tab !== 'docs';
      $('#panel-cats').hidden = tab.dataset.tab !== 'cats';
    }));

    $('#doc-search').addEventListener('input', e => { state.filterKeyword = e.target.value; renderDocs(); });
    $('#doc-filter-cat').addEventListener('change', e => { state.filterCategory = e.target.value; renderDocs(); });
    $('#btn-reload').addEventListener('click', loadData);

    // 上传
    $('#btn-open-upload').addEventListener('click', () => { resetUploadForm(); openModal('upload-mask'); });
    const dz = $('#dropzone');
    dz.addEventListener('click', () => $('#file-input').click());
    $('#file-input').addEventListener('change', e => handleSelectedFile(e.target.files[0]));
    dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('drag-over'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('drag-over'));
    dz.addEventListener('drop', e => {
      e.preventDefault(); dz.classList.remove('drag-over');
      handleSelectedFile(e.dataTransfer.files && e.dataTransfer.files[0]);
    });
    $('#btn-submit-upload').addEventListener('click', submitUpload);
    $('#btn-save-edit').addEventListener('click', saveEditDoc);
    $('#btn-open-cat').addEventListener('click', openAddCat);
    $('#btn-save-cat').addEventListener('click', saveCat);

    $('#btn-confirm-ok').addEventListener('click', async () => {
      closeModal('confirm-mask');
      const fn = state.confirmAction;
      state.confirmAction = null;
      if (fn) await fn();
    });

    U.$$('[data-close]').forEach(b => b.addEventListener('click', () => closeModal(b.dataset.close)));
    U.$$('.modal-mask').forEach(m => m.addEventListener('click', e => { if (e.target === m) m.classList.remove('open'); }));
    document.addEventListener('keydown', e => { if (e.key === 'Escape') U.$$('.modal-mask.open').forEach(m => m.classList.remove('open')); });
  }

  init();
})();
