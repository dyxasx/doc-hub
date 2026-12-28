/**
 * 文档在线预览页
 * 用 PDF.js 把 PDF 逐页渲染成 Canvas，不依赖浏览器自带的 PDF 插件，
 * 因此在微信/QQ 内置浏览器、手机浏览器、桌面预览面板里都能正常显示。
 */
(function () {
  // 本页为独立预览页，不依赖其它脚本：内置最小工具集
  const $ = (sel, root) => (root || document).querySelector(sel);
  const U = {
    $(sel, root) { return (root || document).querySelector(sel); },
    extOf(path) {
      const m = /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(String(path || ''));
      return m ? m[1].toLowerCase() : '';
    },
    formatSize(bytes) {
      if (!bytes) return '0 B';
      if (bytes < 1024) return bytes + ' B';
      if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
      return (bytes / 1048576).toFixed(1) + ' MB';
    },
    fileMeta(ext) {
      const names = {
        doc: 'Word 文档', docx: 'Word 文档', xls: 'Excel 表格', xlsx: 'Excel 表格',
        ppt: 'PPT 演示文稿', pptx: 'PPT 演示文稿', zip: '压缩包', rar: '压缩包', '7z': '压缩包',
        mp4: '视频文件', mp3: '音频文件', wav: '音频文件', bin: '二进制文件'
      };
      return { desc: names[ext] || (ext ? ext.toUpperCase() + ' 文件' : '未知类型文件') };
    },
    toast(msg, type) {
      let box = document.querySelector('.toast-box');
      if (!box) {
        box = document.createElement('div');
        box.className = 'toast-box';
        document.body.appendChild(box);
      }
      const el = document.createElement('div');
      el.className = 'toast' + (type === 'success' ? ' toast-success' : type === 'error' ? ' toast-error' : '');
      el.textContent = msg;
      box.appendChild(el);
      setTimeout(() => {
        el.classList.add('toast-out');
        setTimeout(() => el.remove(), 260);
      }, 2600);
    }
  };

  const ICON_FILE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M9 13h6"/><path d="M9 17h6"/></svg>';
  const ICON_WARN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.6 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.6a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>';

  const MIME = {
    pdf: 'application/pdf',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ppt: 'application/vnd.ms-powerpoint',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
    txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8', csv: 'text/csv; charset=utf-8'
  };
  const ZOOMS = [0.6, 0.8, 1, 1.25, 1.5, 2, 3];
  const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg'];
  const TEXT_EXTS = ['txt', 'md', 'csv', 'json', 'log', 'xml'];

  const els = {
    progress: $('#viewer-progress'),
    bar: $('#viewer-progress-bar'),
    title: $('#viewer-title'),
    dl: $('#btn-viewer-download'),
    state: $('#viewer-state'),
    stateIcon: $('#viewer-state-icon'),
    spinner: $('#viewer-spinner'),
    stateTitle: $('#viewer-state-title'),
    stateDesc: $('#viewer-state-desc'),
    actions: $('#viewer-state-actions'),
    pages: $('#pdf-pages'),
    tools: $('#viewer-tools'),
    zoomOut: $('#zoom-out'),
    zoomIn: $('#zoom-in'),
    hd: $('#btn-hd'),
    zoomLabel: $('#zoom-label'),
    pageInd: $('#page-indicator')
  };

  const qs = new URLSearchParams(location.search);
  // 文档 ID 来自列表页跳转：view.html?id=doc-xxxx
  const docId = String(qs.get('id') || qs.get('docId') || '').trim();
  let ext = '';
  let fileName = 'document';
  let docTitle = '文档预览';
  let fileUrl = '';

  const state = {
    pdf: null,
    loadingTask: null,
    numPages: 0,
    pageProxies: [],
    pages: [],
    maxW: 1,
    fitScale: 1,
    zoomIdx: 2, // ZOOMS[2] === 1
    zoom: 1,
    hd: true, // 默认按 PDF 内嵌图片原始分辨率渲染，与原文件一样清晰
    nativeScales: {}, // 每页内嵌图片的原始像素 / PDF 点数
    nativePending: {},
    generation: 0,
    renderChain: Promise.resolve(),
    currentPage: 1,
    docMeta: null,
    busy: false,
    loading: false
  };

  /* ---------------- 状态展示 ---------------- */

  function showState(opts) {
    els.state.hidden = false;
    els.stateIcon.hidden = !!opts.spinner;
    els.spinner.hidden = !opts.spinner;
    els.stateIcon.innerHTML = opts.iconHTML || '';
    els.stateTitle.textContent = opts.title || '';
    els.stateDesc.textContent = opts.desc || '';
    els.stateDesc.hidden = !opts.desc;
    els.actions.innerHTML = '';
    const list = opts.actions || [];
    els.actions.hidden = !list.length;
    list.forEach((a) => {
      let el;
      if (a.href) {
        el = document.createElement('a');
        el.href = a.href;
      } else {
        el = document.createElement('button');
        el.type = 'button';
        if (a.onClick) el.addEventListener('click', a.onClick);
      }
      el.className = a.cls || 'btn btn-ghost';
      el.textContent = a.label;
      els.actions.appendChild(el);
    });
  }

  function showLoading(desc) {
    showState({ spinner: true, title: '正在加载文档…', desc: desc || '正在连接下载源' });
  }

  function showError(title, desc) {
    els.pages.hidden = true;
    els.tools.hidden = true;
    els.dl.disabled = false;
    showState({
      iconHTML: ICON_WARN,
      title: title,
      desc: desc,
      actions: [
        { label: '重试', cls: 'btn btn-primary', onClick: () => location.reload() },
        { label: '下载原文件', cls: 'btn btn-soft', onClick: () => downloadDoc() },
        { label: '返回列表', cls: 'btn btn-ghost', href: '/index.html' }
      ]
    });
  }

  function resetPages() {
    els.pages.innerHTML = '';
    state.pages = [];
    state.pageProxies = [];
    state.numPages = 0;
    state.pdf = null;
    state.generation++;
  }

  /* ---------------- 元信息 ---------------- */

  async function loadMeta() {
    const r = await fetch(`/api/documents/${encodeURIComponent(docId)}`, { cache: 'no-store' });
    if (!r.ok) {
      let msg = '文档不存在（HTTP ' + r.status + '）';
      try { const j = await r.json(); if (j && j.error) msg = j.error; } catch (_) { /* ignore */ }
      throw new Error(msg);
    }
    const doc = await r.json();
    state.docMeta = doc;
    fileName = doc.filename || 'document';
    docTitle = doc.title || fileName;
    ext = String(doc.filetype || U.extOf(fileName)).toLowerCase();
    fileUrl = `/api/documents/${encodeURIComponent(docId)}/file`;
    els.title.textContent = docTitle;
    els.title.title = docTitle;
    document.title = docTitle + ' · 在线预览';
    return doc;
  }

  /* ---------------- 下载源竞速 ---------------- */

  function withTimeout(promise, ms, message) {
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  function fetchWithTimeout(src, ms) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    return fetch(src.url, { headers: src.headers, signal: ctrl.signal })
      .then((resp) => { clearTimeout(timer); return resp; })
      .catch((err) => { clearTimeout(timer); throw err; });
  }

  /** 多个 CDN 镜像同时请求，取最先返回 200 的那个，其余立即取消 */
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
          .then((resp) => {
            clearTimeout(timers[i]);
            if (settled) { try { ctrls[i].abort(); } catch (_) { /* ignore */ } return; }
            if (!resp.ok) {
              lastErr = 'HTTP ' + resp.status;
              if (--pending === 0) { settled = true; reject(new Error(lastErr)); }
              return;
            }
            settled = true;
            timers.forEach(t => clearTimeout(t));
            ctrls.forEach((c, j) => { if (j !== i) { try { c.abort(); } catch (_) { /* ignore */ } } });
            resolve(resp);
          })
          .catch((err) => {
            clearTimeout(timers[i]);
            if (settled) return;
            lastErr = err && err.name === 'AbortError' ? '连接超时' : ((err && err.message) || '网络异常');
            if (--pending === 0) { settled = true; reject(new Error(lastErr)); }
          });
      });
    });
  }

  /** 流式读取响应体，边读边回调进度；超过 30s 没收到新数据视为读取超时 */
  async function readBytesWithProgress(resp, onProgress) {
    const total = Number(resp.headers.get('content-length')) || 0;
    if (!resp.body || typeof resp.body.getReader !== 'function') {
      const buf = new Uint8Array(await resp.arrayBuffer());
      if (onProgress) onProgress(buf.length, total || buf.length);
      return buf;
    }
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
    const out = new Uint8Array(received);
    let offset = 0;
    for (const c of chunks) { out.set(c, offset); offset += c.length; }
    return out;
  }

  async function fetchBytes(onProgress) {
    const ctrl = new AbortController();
    const connectTimer = setTimeout(() => { try { ctrl.abort(); } catch (_) { /* ignore */ } }, 45000);
    try {
      const resp = await fetch(fileUrl, { cache: 'no-store', signal: ctrl.signal });
      clearTimeout(connectTimer);
      if (!resp.ok) {
        let msg = 'HTTP ' + resp.status;
        try { const j = await resp.json(); if (j && j.error) msg = j.error; } catch (_) { /* ignore */ }
        throw new Error(msg);
      }
      return await readBytesWithProgress(resp, onProgress);
    } catch (err) {
      clearTimeout(connectTimer);
      if (err && err.name === 'AbortError') throw new Error('连接超时，请检查网络后重试');
      throw err;
    }
  }

  function isPdfBytes(bytes) {
    if (!bytes || bytes.length < 5) return false;
    return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46; // %PDF
  }

  /* ---------------- PDF 加载与渲染 ---------------- */

  async function loadPdf() {
    if (state.loading) return;
    if (!window.pdfjsLib) {
      showError('预览组件加载失败', '请刷新页面重试，或直接下载文档查看。');
      return;
    }
    state.loading = true;
    resetPages();
    els.tools.hidden = true;
    els.dl.disabled = true;
    els.progress.hidden = false;
    els.progress.classList.add('indeterminate');
    els.bar.style.width = '0%';
    showLoading('正在连接服务器');

    let lastPercent = -1;
    try {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/build/pdf.worker.min.js';
      // 通过 Range 分片按需加载：先渲染首屏页面，后续页滚动到时再取，不用等整份大文件下载完
      const task = window.pdfjsLib.getDocument({
        url: fileUrl,
        cMapUrl: '/vendor/pdfjs/cmaps/',
        cMapPacked: true,
        standardFontDataUrl: '/vendor/pdfjs/standard_fonts/',
        rangeChunkSize: 2097152, // 2MB 分片：扫描图单页可达数 MB，减少往返次数
        disableAutoFetch: true,
        withCredentials: false
      });
      state.loadingTask = task;
      task.onProgress = ({ loaded, total }) => {
        if (!total) {
          if (loaded) els.stateDesc.textContent = `正在加载文档（已接收 ${U.formatSize(loaded)}）`;
          return;
        }
        const pct = Math.min(99, Math.round(loaded / total * 100));
        els.progress.classList.remove('indeterminate');
        els.bar.style.width = pct + '%';
        if (pct !== lastPercent) {
          lastPercent = pct;
          els.stateDesc.textContent = `正在加载文档 ${pct}%（${U.formatSize(loaded)} / ${U.formatSize(total)}）`;
        }
      };
      const pdf = await task.promise;
      state.pdf = pdf;
      state.numPages = pdf.numPages;
      els.bar.style.width = '100%';
      els.progress.classList.add('indeterminate');
      els.stateDesc.textContent = '正在解析文档版式…';
      await buildPages(pdf);

      els.state.hidden = true;
      els.pages.hidden = false;
      els.tools.hidden = false;
      els.dl.disabled = false;
      state.currentPage = 1;
      els.pageInd.textContent = `1 / ${state.numPages}`;

      // 等浏览器完成布局（拿到容器宽度）后再计算缩放
      requestAnimationFrame(() => {
        lastWidth = window.innerWidth;
        computeFitScale();
        applyZoom();
        window.scrollTo(0, 0);
        observeAll();
      });
    } catch (err) {
      console.warn('[viewer] load failed:', err);
      const raw = (err && err.message) || '';
      const msg = /Invalid PDF|InvalidPDF|结构/i.test(raw)
        ? '文档解析失败，文件可能损坏，请下载后查看。'
        : `加载失败（${raw || '网络异常'}），请检查网络后重试，或下载原文件查看。`;
      showError('文档打开失败', msg);
    } finally {
      state.loading = false;
      els.progress.hidden = true;
      els.progress.classList.remove('indeterminate');
    }
  }

  async function buildPages(pdf) {
    const sizes = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const vp = page.getViewport({ scale: 1 });
      sizes.push({ w: vp.width, h: vp.height });
      state.pageProxies[i - 1] = page;
    }
    state.maxW = Math.max.apply(null, sizes.map(s => s.w)) || 595;
    els.pages.innerHTML = '';
    state.pages = sizes.map((s, i) => {
      const el = document.createElement('div');
      el.className = 'pdf-page';
      el.dataset.page = String(i + 1);
      el.style.aspectRatio = `${s.w} / ${s.h}`;
      el.style.width = '100%';
      el.innerHTML = `<div class="pdf-page-loading"><span>${i + 1}</span></div>`;
      els.pages.appendChild(el);
      return { el, w: s.w, h: s.h, canvas: null, renderedZoom: 0, renderedHd: false, renderTask: null, queued: false, visible: false };
    });
  }

  function computeFitScale() {
    const avail = Math.max(240, els.pages.clientWidth || (window.innerWidth - 24));
    const target = Math.min(avail, 1000);
    state.fitScale = Math.max(0.1, (target - 1) / state.maxW);
  }

  function cancelActiveRender() {
    state.pages.forEach((p) => {
      if (p.renderTask) {
        try { p.renderTask.cancel(); } catch (_) { /* ignore */ }
      }
    });
  }

  function mulMatrix(a, b) {
    return [
      a[0] * b[0] + a[2] * b[1],
      a[1] * b[0] + a[3] * b[1],
      a[0] * b[2] + a[2] * b[3],
      a[1] * b[2] + a[3] * b[3],
      a[0] * b[4] + a[2] * b[5] + a[4],
      a[1] * b[4] + a[3] * b[5] + a[5]
    ];
  }

  /** 读取本页内嵌扫描图的原始像素密度（像素 / PDF 点），用于 1:1 还原原图清晰度 */
  async function detectNativeScale(page) {
    try {
      const OPS = window.pdfjsLib.OPS;
      const list = await page.getOperatorList();
      let ctm = [1, 0, 0, 1, 0, 0];
      const stack = [];
      let best = 0;
      let checked = 0;
      const n = Math.min(list.fnArray.length, 500);
      for (let i = 0; i < n; i++) {
        const fn = list.fnArray[i];
        const args = list.argsArray[i] || [];
        if (fn === OPS.save) stack.push(ctm.slice());
        else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
        else if (fn === OPS.transform && args.length >= 6) ctm = mulMatrix(ctm, args.slice(0, 6));
        else if (fn === OPS.paintImageXObject || fn === OPS.paintJpegXObject || fn === OPS.paintInlineImageXObject) {
          let w = 0, h = 0;
          if (fn === OPS.paintInlineImageXObject) {
            const img = args[0];
            w = img && img.width;
            h = img && img.height;
          } else {
            try {
              const imgObj = await page.objs.get(args[0]);
              if (imgObj) { w = imgObj.width; h = imgObj.height; }
            } catch (_) { /* ignore */ }
          }
          if (w && h) {
            const wPt = Math.hypot(ctm[0], ctm[1]) || 1;
            const hPt = Math.hypot(ctm[2], ctm[3]) || 1;
            best = Math.max(best, w / wPt, h / hPt);
            if (++checked >= 4) break;
          }
        }
      }
      return best;
    } catch (err) {
      console.warn('[viewer] native scale detect failed:', err);
      return 0;
    }
  }

  /** 计算渲染倍率：高清模式按内嵌原图像素 1:1 绘制；标准模式更省内存 */
  function getRenderDpr(p, fitZoom, nativeScale) {
    const device = Math.min(window.devicePixelRatio || 1, 3);
    if (!state.hd) {
      let dpr = Math.max(device, 1.25);
      const over = Math.max(p.w, p.h) * fitZoom * dpr / 4096;
      return over > 1 ? dpr / over : dpr;
    }
    const displayDpr = fitZoom * Math.max(device, 2);
    let pxPerPt = Math.max(nativeScale || 3.2, displayDpr);
    const lowMem = typeof navigator !== "undefined" && navigator.deviceMemory && navigator.deviceMemory <= 4;
    const maxDim = lowMem ? 4096 : 6144;
    const over = Math.max(p.w, p.h) * pxPerPt / maxDim;
    if (over > 1) pxPerPt = pxPerPt / over;
    return pxPerPt / fitZoom;
  }

  /** 按当前缩放重新计算每页尺寸，并对可见页重新渲染 */
  function applyZoom() {
    if (!state.pages.length) return;
    state.generation++;
    const gen = state.generation;
    state.renderChain = Promise.resolve();
    cancelActiveRender();
    state.pages.forEach((p, i) => {
      p.queued = false;
      p.renderedZoom = 0;
      p.renderedHd = false;
      const cssW = Math.max(1, Math.floor(p.w * state.fitScale * state.zoom));
      const cssH = Math.max(1, Math.floor(p.h * state.fitScale * state.zoom));
      p.el.style.width = cssW + 'px';
      p.el.style.height = cssH + 'px';
      p.el.style.aspectRatio = '';
      if (p.visible) scheduleRender(i, gen);
    });
    els.zoomLabel.textContent = Math.round(state.zoom * 100) + '%';
    els.zoomOut.disabled = state.zoomIdx <= 0;
    els.zoomIn.disabled = state.zoomIdx >= ZOOMS.length - 1;
  }

  function scheduleRender(i, gen) {
    const p = state.pages[i];
    if (!p || p.queued || (p.renderedZoom === state.zoom && p.renderedHd === state.hd)) return;
    p.queued = true;
    state.renderChain = state.renderChain.then(async () => {
      p.queued = false;
      if (gen !== state.generation || (p.renderedZoom === state.zoom && p.renderedHd === state.hd)) return;
      await renderPage(i, gen);
    }).catch(() => { /* 单页失败不影响其它页 */ });
  }

  async function renderPage(i, gen) {
    const p = state.pages[i];
    const page = state.pageProxies[i];
    if (!p || !page) return;
    // 同一张 canvas 上不能同时有两个 render 任务：先等上一轮（已取消的）任务彻底结束
    if (p.renderTask) {
      const prev = p.renderTask;
      try { prev.cancel(); } catch (_) { /* ignore */ }
      try { await prev.promise; } catch (_) { /* ignore */ }
      if (p.renderTask === prev) p.renderTask = null;
    }
    try {
      if (gen !== state.generation) return;
      const fitZoom = state.fitScale * state.zoom;
      if (state.hd && !state.nativeScales[i]) {
        if (!state.nativePending[i]) {
          state.nativePending[i] = detectNativeScale(page).then(function(scale) {
            state.nativeScales[i] = scale || 3.2;
          });
        }
        await state.nativePending[i];
        if (gen !== state.generation) return;
      }
      const dpr = getRenderDpr(p, fitZoom, state.nativeScales[i]);
      const viewport = page.getViewport({ scale: fitZoom * dpr });
      let canvas = p.canvas;
      if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.className = 'pdf-canvas';
        p.el.appendChild(canvas);
        p.canvas = canvas;
      }
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      // 使用透明背景 + CSS 白底，避免重新渲染时 canvas 瞬间变黑
      const ctx = canvas.getContext('2d');
      const task = page.render({ canvasContext: ctx, viewport: viewport });
      p.renderTask = task;
      try {
        await task.promise;
      } finally {
        if (p.renderTask === task) p.renderTask = null;
      }
      if (gen === state.generation) {
        p.renderedZoom = state.zoom;
        p.renderedHd = state.hd;
        p.el.classList.add('is-rendered');
      }
    } catch (err) {
      if (err && err.name === 'RenderingCancelledException') return;
      console.warn('[viewer] render page failed:', i + 1, err);
      p.el.classList.add('is-failed');
    }
  }

  let observer = null;
  function observeAll() {
    if (observer) observer.disconnect();
    if (typeof IntersectionObserver !== 'function') {
      // 极老浏览器：直接全部渲染
      const gen = state.generation;
      state.pages.forEach((p, i) => scheduleRender(i, gen));
      return;
    }
    observer = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        const idx = Number(en.target.dataset.page) - 1;
        const p = state.pages[idx];
        if (!p) return;
        p.visible = en.isIntersecting;
        if (en.isIntersecting) scheduleRender(idx, state.generation);
      });
    }, { rootMargin: '400px 0px' });
    state.pages.forEach(p => observer.observe(p.el));
  }

  /* ---------------- 缩放、滚动与页码 ---------------- */

  function getAnchor() {
    const y = window.scrollY + window.innerHeight * 0.35;
    for (let i = 0; i < state.pages.length; i++) {
      const r = state.pages[i].el.getBoundingClientRect();
      const top = r.top + window.scrollY;
      if (top <= y && top + r.height >= y) {
        return { index: i, ratio: (y - top) / Math.max(1, r.height) };
      }
    }
    return { index: Math.min(state.currentPage - 1, state.pages.length - 1), ratio: 0 };
  }

  function restoreAnchor(anchor) {
    const p = state.pages[anchor.index];
    if (!p) return;
    const r = p.el.getBoundingClientRect();
    const top = r.top + window.scrollY;
    window.scrollTo(0, Math.max(0, top + r.height * anchor.ratio - window.innerHeight * 0.35));
  }

  function setZoomIdx(next) {
    if (!state.pdf || next < 0 || next > ZOOMS.length - 1 || next === state.zoomIdx) return;
    const anchor = getAnchor();
    state.zoomIdx = next;
    state.zoom = ZOOMS[next];
    applyZoom();
    restoreAnchor(anchor);
  }

  els.zoomOut.addEventListener('click', () => setZoomIdx(state.zoomIdx - 1));
  els.zoomIn.addEventListener('click', () => setZoomIdx(state.zoomIdx + 1));
  els.hd.addEventListener('click', () => {
    state.hd = !state.hd;
    els.hd.classList.toggle('active', state.hd);
    els.hd.setAttribute('aria-pressed', String(state.hd));
    applyZoom();
  });

  let ticking = false;
  function updateCurrentPage() {
    ticking = false;
    if (!state.pages.length) return;
    const line = window.innerHeight * 0.45;
    let cur = state.pages.length;
    for (let i = 0; i < state.pages.length; i++) {
      if (state.pages[i].el.getBoundingClientRect().bottom >= line) { cur = i + 1; break; }
    }
    if (cur !== state.currentPage) {
      state.currentPage = cur;
      els.pageInd.textContent = `${cur} / ${state.numPages}`;
    }
  }
  window.addEventListener('scroll', () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(updateCurrentPage);
  }, { passive: true });

  // 只在宽度变化（如横竖屏切换、窗口拉伸）时重排；忽略手机地址栏收起引起的纯高度变化
  let lastWidth = window.innerWidth;
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (!state.pdf || window.innerWidth === lastWidth) return;
    lastWidth = window.innerWidth;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!state.pdf) return;
      const cur = state.currentPage;
      computeFitScale();
      applyZoom();
      const p = state.pages[cur - 1];
      if (p) window.scrollTo(0, p.el.getBoundingClientRect().top + window.scrollY);
    }, 180);
  });

  /* ---------------- 下载 ---------------- */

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

  async function downloadDoc() {
    if (state.busy) return;
    state.busy = true;
    const fname = fileName || 'document';
    const startedAt = Date.now();
    let received = 0, total = 0;
    const render = () => {
      const secs = Math.floor((Date.now() - startedAt) / 1000);
      if (total > 0) els.dl.textContent = `下载中 ${Math.min(99, Math.round(received / total * 100))}%`;
      else if (received > 0) els.dl.textContent = `下载中 ${(received / 1048576).toFixed(1)}MB`;
      else els.dl.textContent = secs >= 1 ? `连接中 ${secs}s` : '连接中…';
    };
    els.dl.disabled = true;
    render();
    const ticker = setInterval(render, 1000);
    try {
      const bytes = await fetchBytes((got, len) => { received = got; if (len) total = len; render(); });
      if (!bytes || !bytes.length) throw new Error('下载内容为空');
      const blob = new Blob([bytes], { type: MIME[ext] || 'application/octet-stream' });
      saveBlob(blob, fname);
      U.toast('下载已开始：' + fname, 'success');
    } catch (err) {
      U.toast('下载失败（' + ((err && err.message) || '网络异常') + '），请稍后重试', 'error');
    } finally {
      clearInterval(ticker);
      state.busy = false;
      els.dl.disabled = false;
      els.dl.textContent = '下载';
    }
  }

  els.dl.addEventListener('click', downloadDoc);

  /* ---------------- 图片 / 文本预览 ---------------- */

  function showUnsupported() {
    const meta = U.fileMeta(ext);
    els.dl.disabled = false;
    els.progress.hidden = true;
    els.tools.hidden = true;
    showState({
      iconHTML: ICON_FILE,
      title: docTitle || fileName,
      desc: `该文档为 ${meta.desc}（.${ext}），暂不支持在线预览。请下载后使用 Office 或 WPS 打开。`,
      actions: [
        { label: '下载文档', cls: 'btn btn-primary', onClick: () => downloadDoc() },
        { label: '返回列表', cls: 'btn btn-ghost', href: '/index.html' }
      ]
    });
  }

  function showBusyState(desc) {
    els.progress.hidden = false;
    els.progress.classList.add('indeterminate');
    showLoading(desc);
  }

  function hideBusyState() {
    els.state.hidden = true;
    els.progress.hidden = true;
    els.progress.classList.remove('indeterminate');
  }

  function clearStage() {
    const old = document.getElementById('viewer-stage');
    if (old) old.remove();
  }

  function createStage(className) {
    clearStage();
    const box = document.createElement('div');
    box.id = 'viewer-stage';
    box.className = className || '';
    els.pages.parentNode.appendChild(box);
    return box;
  }

  async function loadImage() {
    showBusyState('正在加载图片');
    const img = document.createElement('img');
    img.className = 'viewer-image';
    img.alt = docTitle || fileName;
    const ok = await new Promise((resolve, reject) => {
      img.onload = () => resolve(true);
      img.onerror = () => reject(new Error('图片加载失败，文件可能已损坏'));
      img.src = fileUrl;
    });
    const box = createStage('viewer-image-wrap');
    box.appendChild(img);
    if (!ok) throw new Error('图片加载失败');
    hideBusyState();
    els.dl.disabled = false;
  }

  async function loadText() {
    showBusyState('正在读取文本内容');
    const resp = await fetch(fileUrl, { cache: 'no-store' });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    let text = await resp.text();
    if (text.length > 300000) {
      text = text.slice(0, 300000) + '\n\n…（内容较长，已截断，完整内容请点击右上角下载查看）';
    }
    const box = createStage('viewer-text-wrap');
    const pre = document.createElement('pre');
    pre.className = 'viewer-text';
    pre.textContent = text;
    box.appendChild(pre);
    hideBusyState();
    els.dl.disabled = false;
  }

  /* ---------------- 初始化 ---------------- */

  async function init() {
    document.title = '文档预览';
    els.title.textContent = '加载中…';
    els.title.title = '加载中…';

    if (!docId) {
      els.progress.hidden = true;
      showState({
        iconHTML: ICON_WARN,
        title: '缺少文档参数',
        desc: '请从文档列表点击文档卡片进入预览页。',
        actions: [{ label: '返回列表', cls: 'btn btn-primary', href: '/index.html' }]
      });
      return;
    }

    showBusyState('正在获取文档信息');
    try {
      await loadMeta();
    } catch (err) {
      els.progress.hidden = true;
      els.progress.classList.remove('indeterminate');
      showState({
        iconHTML: ICON_WARN,
        title: '文档加载失败',
        desc: (err && err.message) || '文档不存在或已被删除',
        actions: [
          { label: '重试', cls: 'btn btn-primary', onClick: () => location.reload() },
          { label: '返回列表', cls: 'btn btn-primary', href: '/index.html' }
        ]
      });
      return;
    }

    if (ext === 'pdf') {
      loadPdf();
      return;
    }
    if (IMAGE_EXTS.includes(ext)) {
      loadImage().catch((err) => {
        els.progress.hidden = true;
        els.progress.classList.remove('indeterminate');
        showError('图片加载失败', (err && err.message) || '请稍后重试');
      });
      return;
    }
    if (TEXT_EXTS.includes(ext)) {
      loadText().catch((err) => {
        els.progress.hidden = true;
        els.progress.classList.remove('indeterminate');
        showError('文本加载失败', (err && err.message) || '请稍后重试');
      });
      return;
    }
    els.progress.hidden = true;
    els.progress.classList.remove('indeterminate');
    showUnsupported();
  }

  init();
})();
