/** 文档下载查询 H5 用户端逻辑 */
(function () {
  const cfg = window.DOC_HUB_CONFIG;
  const U = window.DocHubUtils;
  const $ = U.$;
  // 微信 / QQ 等内置浏览器：无法直接跳出到系统浏览器，给明确引导
  const IN_APP = /MicroMessenger|QQ\/|DingTalk|Weibo/i.test(navigator.userAgent);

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
      const url = cfg.getDownloadUrl(d.path);
      return `<article class="doc-card">
        <div class="doc-top">
          <span class="badge-type ${meta.cls}">${meta.label}</span>
          <div class="doc-main">
            <h2 class="doc-title"><a class="doc-title-link" href="${U.escapeHtml(url)}" target="_blank" rel="noopener">${U.escapeHtml(d.title)}</a></h2>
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
          <a class="btn btn-soft" href="${U.escapeHtml(url)}" target="_blank" rel="noopener" data-open="${i}">浏览器打开</a>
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

  /* ---------------- 文件下载：并发镜像 + 实时进度 ---------------- */

  function withTimeout(promise, ms, message) {
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  function fetchWithTimeout(src, ms) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    return fetch(src.url, { headers: src.headers, signal: ctrl.signal })
      .then(resp => { clearTimeout(timer); return resp; })
      .catch(err => { clearTimeout(timer); throw err; });
  }

  /** 多个 CDN 镜像同时请求，取最先返回 200 响应头的那个，其余立即取消 */
  function raceMirrors(sources, timeoutMs) {
    if (!sources.length) return Promise.reject(new Error('无可用下载源'));
    return new Promise((resolve, reject) => {
      let pending = sources.length;
      let settled = false;
      let lastErr = '网络异常';
      const ctrls = sources.map(() => new AbortController());
      const timers = [];
      sources.forEach((src, i) => {
        timers[i] = setTimeout(() => ctrls[i].abort(), timeoutMs);
        fetch(src.url, { headers: src.headers, signal: ctrls[i].signal })
          .then(resp => {
            clearTimeout(timers[i]);
            if (settled) { try { ctrls[i].abort(); } catch (_) {} return; }
            if (!resp.ok) {
              lastErr = 'HTTP ' + resp.status;
              if (--pending === 0) { settled = true; reject(new Error(lastErr)); }
              return;
            }
            settled = true;
            timers.forEach(t => clearTimeout(t));
            ctrls.forEach((c, j) => { if (j !== i) { try { c.abort(); } catch (_) {} } });
            resolve(resp);
          })
          .catch(err => {
            clearTimeout(timers[i]);
            if (settled) return;
            lastErr = err && err.name === 'AbortError' ? '连接超时' : ((err && err.message) || '网络异常');
            if (--pending === 0) { settled = true; reject(new Error(lastErr)); }
          });
      });
    });
  }

  /** 流式读取响应体，边读边回调进度；超过 idleMs 没收到数据视为读取超时 */
  async function readBlobWithProgress(resp, onProgress) {
    const total = Number(resp.headers.get('content-length')) || 0;
    const type = resp.headers.get('content-type') || 'application/octet-stream';
    if (!resp.body || typeof resp.body.getReader !== 'function') return resp.blob();
    const reader = resp.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await withTimeout(reader.read(), 30000, '读取超时');
      if (done) break;
      chunks.push(value);
      received += value.length;
      if (onProgress) onProgress(received, total);
    }
    return new Blob(chunks, { type });
  }

  function saveBlob(blob, fileName) {
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 60000);
  }

  /** 下载文档：CDN 镜像并发竞速，失败再用 GitHub API raw 兜底；按钮实时显示连接秒数与进度 */
  async function downloadDoc(doc, btn) {
    if (!doc) return;
    if (btn && btn.dataset.busy === '1') return;
    const fileName = doc.fileName || doc.title || 'document';
    const sources = cfg.getDownloadSources(doc.path);
    const mirrors = sources.filter(s => !/\/contents\//.test(s.url));
    const apiSources = sources.filter(s => /\/contents\//.test(s.url));
    const original = btn ? (btn.dataset.origin || (btn.dataset.origin = btn.textContent.trim())) : '';
    const startedAt = Date.now();
    let received = 0, total = 0;

    const render = () => {
      if (!btn) return;
      const secs = Math.floor((Date.now() - startedAt) / 1000);
      if (total > 0) btn.textContent = `下载中 ${Math.min(99, Math.round(received / total * 100))}%`;
      else if (received > 0) btn.textContent = `下载中 ${(received / 1048576).toFixed(1)} MB`;
      else btn.textContent = secs >= 1 ? `连接中 ${secs}s…` : '连接中…';
    };
    const onProgress = (got, len) => { received = got; if (len) total = len; render(); };

    if (btn) { btn.dataset.busy = '1'; btn.disabled = true; render(); }
    const ticker = setInterval(render, 1000);
    let lastErr = '网络异常';
    try {
      let blob = null;
      try {
        const resp = await raceMirrors(mirrors, 15000);
        blob = await readBlobWithProgress(resp, onProgress);
      } catch (e) { lastErr = (e && e.message) || lastErr; }

      for (let i = 0; (!blob || !blob.size) && i < apiSources.length; i++) {
        received = 0; total = 0; render();
        try {
          const resp = await fetchWithTimeout(apiSources[i], 20000);
          if (!resp.ok) throw new Error('HTTP ' + resp.status);
          blob = await readBlobWithProgress(resp, onProgress);
        } catch (e) {
          lastErr = e && e.name === 'AbortError' ? '连接超时' : ((e && e.message) || lastErr);
        }
      }
      if (!blob || !blob.size) throw new Error(lastErr);
      saveBlob(blob, fileName);
      U.toast('下载已开始：' + fileName, 'success');
    } catch (e) {
      U.toast(`下载失败（${(e && e.message) || lastErr}），可在「查看详情」里复制链接手动打开`, 'error');
    } finally {
      clearInterval(ticker);
      if (btn) {
        btn.disabled = false;
        btn.dataset.busy = '';
        btn.textContent = original || '下载文档';
      }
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
    $('#btn-detail-open').href = cfg.getDownloadUrl(doc.path);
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

  // 顶部「在浏览器中打开本页」：新标签/新窗口打开当前页面
  $('#btn-open-browser').addEventListener('click', () => {
    if (IN_APP) { U.toast('请点右上角 ··· 选择「在浏览器中打开」'); return; }
    let win = null;
    try { win = window.open(location.href, '_blank'); } catch (_) {}
    if (!win) U.toast('浏览器拦截了新窗口，请复制地址栏链接到新标签打开', 'error');
  });

  // 内置浏览器（微信/QQ 等）里 target=_blank 跳不出去，统一给出引导
  if (IN_APP) {
    const tip = $('#inapp-tip');
    if (tip) tip.hidden = false;
    document.addEventListener('click', e => {
      const a = e.target && e.target.closest ? e.target.closest('a[target="_blank"]') : null;
      if (a) {
        e.preventDefault();
        U.toast('请点右上角 ··· 选择「在浏览器中打开」后查看或下载');
      }
    });
  }

  loadData(true);
})();
