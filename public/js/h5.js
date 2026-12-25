/** 文档下载查询 H5 用户端逻辑 */
(function () {
  const cfg = window.DOC_HUB_CONFIG;
  const U = window.DocHubUtils;
  const $ = U.$;

  const state = {
    docs: [],
    categories: [],
    keyword: '',
    category: 'all',
    sort: 'default',
    currentDoc: null,
    lastUpdated: ''
  };

  document.title = cfg.siteTitle;
  $('#site-title').textContent = cfg.siteTitle;
  $('#site-subtitle').textContent = cfg.siteSubtitle;

  async function fetchJSON(localPath, remotePath) {
    const t = Date.now();
    try {
      const r = await fetch(`${localPath}?t=${t}`, { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) {
      if (!cfg.isConfigured()) throw e;
      const r = await fetch(`${remotePath}?t=${t}`, { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    }
  }

  function showStatus(type, title, desc, actionLabel, actionFn) {
    const el = $('#status');
    const icons = { loading: '📄', empty: '📂', error: '⚠️', config: '⚙️' };
    el.innerHTML = `<div class="status-icon">${icons[type] || '📄'}</div>
      <h3>${U.escapeHtml(title)}</h3>
      ${desc ? `<p>${U.escapeHtml(desc)}</p>` : ''}
      ${actionLabel ? `<button class="btn btn-primary btn-sm" id="status-action">${U.escapeHtml(actionLabel)}</button>` : ''}`;
    el.hidden = false;
    $('#list').innerHTML = '';
    if (actionFn) $('#status-action').addEventListener('click', actionFn);
  }

  function showSkeleton() {
    $('#status').hidden = true;
    $('#list').innerHTML = Array.from({ length: 4 }, () =>
      `<div class="skeleton"><div class="sk-line" style="width:60%"></div><div class="sk-line" style="width:92%"></div><div class="sk-line" style="width:45%"></div></div>`
    ).join('');
  }

  async function loadData(showLoading) {
    if (showLoading) showSkeleton();
    if (!cfg.isConfigured()) {
      showStatus('config', '尚未完成部署配置', '请先修改 public/js/config.js 中的 GitHub 仓库 owner 与 repo，再重新部署。');
      return;
    }
    try {
      const [docFile, catFile] = await Promise.all([
        fetchJSON('./data/documents.json', cfg.getDownloadUrl(`${cfg.dataDir}/documents.json`)),
        fetchJSON('./data/categories.json', cfg.getDownloadUrl(`${cfg.dataDir}/categories.json`))
      ]);
      state.docs = Array.isArray(docFile) ? docFile : (docFile.documents || []);
      state.lastUpdated = docFile.updatedAt || '';
      state.categories = Array.isArray(catFile) ? catFile : (catFile.categories || []);
      state.categories.sort((a, b) => (a.sort || 0) - (b.sort || 0));
      renderChips();
      renderList();
    } catch (err) {
      showStatus('error', '文档加载失败', '请检查网络或仓库配置后重试。' + (err.message ? `（${err.message}）` : ''), '重新加载', () => loadData(true));
    }
  }

  function catName(id) {
    const c = state.categories.find(x => x.id === id);
    return c ? c.name : '未分类';
  }

  function renderChips() {
    const items = [{ id: 'all', name: '全部' }, ...state.categories];
    $('#category-chips').innerHTML = items.map(c =>
      `<button class="chip ${state.category === c.id ? 'active' : ''}" data-cat="${U.escapeHtml(c.id)}">${U.escapeHtml(c.name)}</button>`
    ).join('');
    if (!items.some(c => c.id === state.category)) state.category = 'all';
  }

  function getFilteredDocs() {
    const kw = state.keyword.trim().toLowerCase();
    let arr = state.docs.filter(d => {
      if (state.category !== 'all' && d.categoryId !== state.category) return false;
      if (!kw) return true;
      return [d.title, d.description, d.fileName, catName(d.categoryId)]
        .some(v => String(v || '').toLowerCase().includes(kw));
    });
    if (state.sort === 'newest') {
      arr.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    } else if (state.sort === 'name') {
      arr.sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN'));
    } else {
      arr.sort((a, b) => (a.sort || 0) - (b.sort || 0) || new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    }
    return arr;
  }

  function renderList() {
    const arr = getFilteredDocs();
    $('#result-count').textContent = `共 ${arr.length} 份文档` + (state.lastUpdated ? ` · 更新于 ${U.formatDate(state.lastUpdated)}` : '');
    $('#category-chips').innerHTML = [{ id: 'all', name: '全部' }, ...state.categories].map(c =>
      `<button class="chip ${state.category === c.id ? 'active' : ''}" data-cat="${U.escapeHtml(c.id)}">${U.escapeHtml(c.name)}</button>`
    ).join('');

    if (!arr.length) {
      showStatus('empty', state.docs.length ? '没有匹配的文档' : '暂无文档',
        state.docs.length ? '试试更换关键词或分类筛选。' : '管理员上传文档后，这里会自动展示。');
      // 保留筛选栏状态
      $('#status').hidden = false;
      return;
    }
    $('#status').hidden = true;
    $('#list').innerHTML = arr.map((d, i) => {
      const meta = U.fileMeta(d.ext || U.extOf(d.fileName));
      return `<article class="doc-card">
        <div class="doc-top">
          <span class="badge-type ${meta.cls}">${meta.label}</span>
          <div class="doc-main">
            <h2 class="doc-title">${U.escapeHtml(d.title)}</h2>
            ${d.description ? `<p class="doc-desc">${U.escapeHtml(d.description)}</p>` : ''}
            <div class="doc-meta">
              <span class="tag-cat">${U.escapeHtml(catName(d.categoryId))}</span>
              <span class="dot"></span><span>${U.formatSize(d.size)}</span>
              <span class="dot"></span><span>${U.formatDate(d.createdAt)}</span>
            </div>
          </div>
        </div>
        <div class="doc-actions">
          <button class="btn btn-ghost" data-detail="${i}">查看详情</button>
          <button class="btn btn-primary" data-download="${i}">下载文档</button>
        </div>
      </article>`;
    }).join('');

    // 绑定卡片事件
    U.$$('[data-detail]', $('#list')).forEach(btn => {
      btn.addEventListener('click', () => openDetail(arr[Number(btn.dataset.detail)]));
    });
    U.$$('[data-download]', $('#list')).forEach(btn => {
      btn.addEventListener('click', () => downloadDoc(arr[Number(btn.dataset.download)], btn));
    });
  }

  /** 多镜像逐个尝试，成功后以 Blob 形式保存为指定文件名 */
  async function downloadDoc(doc, btn) {
    if (!doc) return;
    const fileName = doc.fileName || doc.title || 'document';
    const sources = cfg.getDownloadSources(doc.path);
    if (btn) { btn.disabled = true; btn.dataset.origin = btn.textContent; btn.textContent = '准备中…'; }
    U.toast('正在准备下载：' + doc.title + '…');
    let lastErr = '网络异常';
    try {
      for (const src of sources) {
        let timer;
        try {
          const controller = new AbortController();
          timer = setTimeout(() => controller.abort(), 25000);
          const resp = await fetch(src.url, { cache: 'no-store', headers: src.headers, signal: controller.signal });
          clearTimeout(timer); timer = null;
          if (!resp.ok) throw new Error('HTTP ' + resp.status);
          const blob = await resp.blob();
          if (!blob || !blob.size) throw new Error('文件内容为空');
          const objUrl = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = objUrl;
          a.download = fileName;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(objUrl), 60000);
          U.toast('下载已开始：' + fileName, 'success');
          return;
        } catch (e) {
          if (timer) clearTimeout(timer);
          lastErr = e.name === 'AbortError' ? '连接超时' : (e.message || '网络异常');
        }
      }
      U.toast(`下载失败（${lastErr}），可在「查看详情」中复制链接手动打开`, 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = btn.dataset.origin || '下载文档'; }
    }
  }

  function openDetail(doc) {
    if (!doc) return;
    state.currentDoc = doc;
    const meta = U.fileMeta(doc.ext || U.extOf(doc.fileName));
    $('#detail-body').innerHTML = `
      <div class="detail-head">
        <span class="badge-type ${meta.cls}">${meta.label}</span>
        <h4>${U.escapeHtml(doc.title)}</h4>
      </div>
      ${doc.description ? `<p class="detail-desc">${U.escapeHtml(doc.description)}</p>` : ''}
      <div class="detail-table">
        <div class="detail-row"><span class="k">所属分类</span><span class="v">${U.escapeHtml(catName(doc.categoryId))}</span></div>
        <div class="detail-row"><span class="k">文件名称</span><span class="v">${U.escapeHtml(doc.fileName || '—')}</span></div>
        <div class="detail-row"><span class="k">文件格式</span><span class="v">${U.escapeHtml(meta.desc)}</span></div>
        <div class="detail-row"><span class="k">文件大小</span><span class="v">${U.formatSize(doc.size)}</span></div>
        <div class="detail-row"><span class="k">上传时间</span><span class="v">${U.formatDateTime(doc.createdAt)}</span></div>
      </div>`;
    $('#detail-mask').classList.add('open');
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      U.toast('下载链接已复制', 'success');
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); ta.remove();
      U.toast('下载链接已复制', 'success');
    }
  }

  // 事件绑定
  $('#search').addEventListener('input', e => {
    state.keyword = e.target.value;
    $('#search-clear').hidden = !state.keyword;
    renderList();
  });
  $('#search-clear').addEventListener('click', () => {
    state.keyword = ''; $('#search').value = ''; $('#search-clear').hidden = true; renderList();
  });
  $('#sort').addEventListener('change', e => { state.sort = e.target.value; renderList(); });
  $('#category-chips').addEventListener('click', e => {
    const btn = e.target.closest('[data-cat]');
    if (!btn) return;
    state.category = btn.dataset.cat;
    renderList();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  $('#btn-refresh').addEventListener('click', e => {
    e.currentTarget.classList.add('spinning');
    loadData(false).finally(() => setTimeout(() => e.currentTarget.classList.remove('spinning'), 400));
  });
  U.$$('[data-close]').forEach(b => b.addEventListener('click', () => $('#' + b.dataset.close).classList.remove('open')));
  $('#detail-mask').addEventListener('click', e => { if (e.target === e.currentTarget) e.currentTarget.classList.remove('open'); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') $('#detail-mask').classList.remove('open'); });
  $('#btn-copy-link').addEventListener('click', () => {
    if (state.currentDoc) copyText(cfg.getDownloadUrl(state.currentDoc.path));
  });
  $('#btn-detail-download').addEventListener('click', e => {
    downloadDoc(state.currentDoc, e.currentTarget);
  });

  loadData(true);
})();
