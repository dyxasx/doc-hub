/** 通用工具：格式、校验、编码、密码哈希、凭据加密 */
(function () {
  const U = {};

  U.$ = (sel, root) => (root || document).querySelector(sel);
  U.$$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  U.escapeHtml = function (str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  };

  U.formatSize = function (bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
  };

  U.formatDate = function (iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    const p = (v) => String(v).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };

  U.formatDateTime = function (iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    const p = (v) => String(v).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };

  U.extOf = function (name) {
    const m = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
    return m ? m[1] : '';
  };

  U.fileMeta = function (ext) {
    switch (String(ext || '').toLowerCase()) {
      case 'pdf': return { label: 'PDF', cls: 'type-pdf', desc: 'PDF 文档' };
      case 'docx': return { label: 'WORD', cls: 'type-docx', desc: 'Word 文档' };
      case 'xlsx': return { label: 'EXCEL', cls: 'type-xlsx', desc: 'Excel 表格' };
      default: return { label: 'FILE', cls: 'type-other', desc: '文档' };
    }
  };

  /** 上传前端校验：返回 { ok, error, ext } */
  U.validateFile = function (file, config) {
    if (!file) return { ok: false, error: '请先选择要上传的文件' };
    const ext = U.extOf(file.name);
    if (!ext) return { ok: false, error: '文件缺少扩展名，仅支持 .pdf / .docx / .xlsx' };
    if (!config.allowedExtensions.includes(ext)) {
      return { ok: false, error: `不支持 .${ext} 格式，仅允许 PDF、Word(.docx)、表格(.xlsx)` };
    }
    if (file.size <= 0) return { ok: false, error: '文件内容为空，请重新选择' };
    if (file.size > config.maxFileSize) {
      return { ok: false, error: `文件 ${U.formatSize(file.size)} 超过上限 ${U.formatSize(config.maxFileSize)}（超出 ${U.formatSize(file.size - config.maxFileSize)}），请压缩后重试` };
    }
    return { ok: true, ext };
  };

  /** 二进制安全 Base64（分块避免栈溢出） */
  U.base64FromArrayBuffer = function (buffer) {
    const bytes = new Uint8Array(buffer);
    const chunk = 0x8000;
    let bin = '';
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  };

  U.base64FromUTF8 = function (text) {
    return U.base64FromArrayBuffer(new TextEncoder().encode(text).buffer);
  };

  U.utf8FromBase64 = function (b64) {
    const bin = atob(String(b64 || '').replace(/\s/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  };

  U.fileToBase64 = function (file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(U.base64FromArrayBuffer(reader.result));
      reader.onerror = () => reject(new Error('读取文件失败'));
      reader.readAsArrayBuffer(file);
    });
  };

  U.sha256Hex = async function (text) {
    if (!window.crypto || !crypto.subtle) throw new Error('当前环境不支持 Web Crypto，请使用 HTTPS 或 localhost 访问');
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  };

  U.hashPassword = async function (password, salt) {
    return U.sha256Hex(salt + ':' + password);
  };

  /** 用管理员密码派生 AES-GCM 密钥，加密保存 GitHub Token */
  async function deriveAesKey(password, salt) {
    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: enc.encode(salt), iterations: 150000, hash: 'SHA-256' },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  U.encryptToken = async function (token, password, salt) {
    const key = await deriveAesKey(password, salt + ':token-encryption');
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(token));
    const merged = new Uint8Array(iv.length + cipher.byteLength);
    merged.set(iv, 0);
    merged.set(new Uint8Array(cipher), iv.length);
    return U.base64FromArrayBuffer(merged.buffer);
  };

  U.decryptToken = async function (payload, password, salt) {
    const raw = new Uint8Array(
      Uint8Array.from(atob(payload), c => c.charCodeAt(0)).buffer
    );
    const iv = raw.slice(0, 12);
    const cipher = raw.slice(12);
    const key = await deriveAesKey(password, salt + ':token-encryption');
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher);
    return new TextDecoder().decode(plain);
  };

  U.uid = function (prefix) {
    const rand = Math.random().toString(36).slice(2, 8);
    return (prefix || 'doc') + '_' + Date.now().toString(36) + rand;
  };

  U.safeFileName = function (name) {
    return String(name || 'document')
      .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || 'document';
  };

  U.toast = function (message, type) {
    let box = document.getElementById('toast-box');
    if (!box) {
      box = document.createElement('div');
      box.id = 'toast-box';
      box.className = 'toast-box';
      document.body.appendChild(box);
    }
    const el = document.createElement('div');
    el.className = 'toast ' + (type === 'error' ? 'toast-error' : type === 'success' ? 'toast-success' : 'toast-info');
    el.textContent = message;
    box.appendChild(el);
    setTimeout(() => { el.classList.add('toast-out'); setTimeout(() => el.remove(), 260); }, 3200);
  };

  window.DocHubUtils = U;
})();
