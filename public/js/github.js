/**
 * GitHub 仓库读写层（纯浏览器，零后端）
 * 使用 Git Data API 将「文件 + JSON 清单」打包为一次原子提交，
 * 一次 push 只触发一次 Cloudflare Pages 重新构建。
 */
(function () {
  const U = window.DocHubUtils;
  const API = 'https://api.github.com';

  class GitHubStore {
    constructor(config, token) {
      this.cfg = config;
      this.token = token || '';
    }

    async _request(method, endpoint, body) {
      const url = API + endpoint;
      const headers = {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28'
      };
      if (this.token) headers.Authorization = 'Bearer ' + this.token;
      if (body !== undefined) headers['Content-Type'] = 'application/json';

      let resp;
      try {
        resp = await fetch(url, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined
        });
      } catch (err) {
        throw new Error('无法连接 GitHub，请检查网络（国内网络可能需要代理）');
      }

      const text = await resp.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch (_) { /* ignore */ }

      if (!resp.ok) {
        const msg = (data && data.message) || `HTTP ${resp.status}`;
        if (resp.status === 401) throw new Error('GitHub Token 无效或已过期，请重新登录');
        if (resp.status === 403) {
          if (/rate limit/i.test(msg)) throw new Error('GitHub API 调用频率超限，请稍后再试');
          throw new Error('没有仓库写入权限，请检查 Token 的 Contents 读写权限及仓库授权范围（' + msg + '）');
        }
        if (resp.status === 404) {
          throw new Error('仓库或分支不存在，请检查 config.js 中的 owner / repo / branch（' + msg + '）');
        }
        if (resp.status === 409) throw new Error('仓库存在并发冲突，请稍后重试');
        if (resp.status === 422) throw new Error('GitHub 拒绝提交：' + msg);
        throw new Error('GitHub 请求失败（' + resp.status + '）：' + msg);
      }
      return data;
    }

    _repo(path) {
      return `/repos/${encodeURIComponent(this.cfg.owner)}/${encodeURIComponent(this.cfg.repo)}${path}`;
    }

    /** 校验 Token 并获取当前登录用户 */
    async verifyToken() {
      const user = await this._request('GET', '/user');
      return user && user.login;
    }

    /** 读取仓库内文本文件（始终获取最新版本，不受 CDN 缓存影响） */
    async readFile(repoPath) {
      const p = String(repoPath).replace(/^\/+/, '');
      const data = await this._request('GET', this._repo(`/contents/${p.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(this.cfg.branch)}`));
      if (!data || data.type !== 'file') throw new Error('仓库文件不存在：' + p);
      return { text: U.utf8FromBase64(data.content), sha: data.sha };
    }

    /** 读取仓库内 JSON 清单 */
    async readJSON(repoPath) {
      const res = await this.readFile(repoPath);
      return { data: JSON.parse(res.text), sha: res.sha };
    }

    async getRef() {
      const ref = await this._request('GET', this._repo(`/git/ref/heads/${encodeURIComponent(this.cfg.branch)}`));
      return ref.object.sha;
    }

    async getCommitTree(commitSha) {
      const commit = await this._request('GET', this._repo(`/git/commits/${commitSha}`));
      return commit.tree.sha;
    }

    async createBlob(base64Content) {
      const res = await this._request('POST', this._repo('/git/blobs'), {
        content: base64Content,
        encoding: 'base64'
      });
      return res.sha;
    }

    async createTree(baseTreeSha, entries) {
      const res = await this._request('POST', this._repo('/git/trees'), {
        base_tree: baseTreeSha,
        tree: entries
      });
      return res.sha;
    }

    async createCommit(message, treeSha, parentSha) {
      const res = await this._request('POST', this._repo('/git/commits'), {
        message,
        tree: treeSha,
        parents: [parentSha]
      });
      return res.sha;
    }

    async updateRef(commitSha) {
      return this._request('PATCH', this._repo(`/git/refs/heads/${encodeURIComponent(this.cfg.branch)}`), {
        sha: commitSha,
        force: false
      });
    }

    /**
     * 原子提交多个变更
     * @param {Object} opts
     * @param {string} opts.message 提交信息
     * @param {Array<{path:string, base64:string|null}>} opts.changes base64 为 null 表示删除文件
     * @param {function} [opts.onProgress] 进度回调 (stepText, percent)
     * @returns {Promise<{sha:string, html_url:string}>}
     */
    async commitChanges(opts) {
      const { message, changes, onProgress } = opts;
      if (!changes || !changes.length) throw new Error('没有需要提交的变更');
      const report = (t, p) => { if (onProgress) onProgress(t, p); };

      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          report('读取分支状态…', 5);
          const parentSha = await this.getRef();
          const baseTreeSha = await this.getCommitTree(parentSha);

          const treeEntries = [];
          for (let i = 0; i < changes.length; i++) {
            const ch = changes[i];
            const cleanPath = String(ch.path).replace(/^\/+/, '');
            const pct = 10 + Math.round(((i + 1) / changes.length) * 65);
            if (ch.base64 === null) {
              report(`标记删除 ${cleanPath}…`, pct);
              treeEntries.push({ path: cleanPath, mode: '100644', type: 'blob', sha: null });
            } else {
              report(`上传文件 ${cleanPath}…`, pct);
              const blobSha = await this.createBlob(ch.base64);
              treeEntries.push({ path: cleanPath, mode: '100644', type: 'blob', sha: blobSha });
            }
          }

          report('生成 Git 树与提交…', 85);
          const treeSha = await this.createTree(baseTreeSha, treeEntries);
          const commitSha = await this.createCommit(message, treeSha, parentSha);
          report('推送到 GitHub 并触发自动部署…', 95);
          await this.updateRef(commitSha);
          report('完成', 100);
          return { sha: commitSha, html_url: `https://github.com/${this.cfg.owner}/${this.cfg.repo}/commit/${commitSha}` };
        } catch (err) {
          if (attempt === 2 || !/409|并发|conflict/i.test(err.message)) throw err;
          await new Promise(r => setTimeout(r, 700));
        }
      }
    }
  }

  window.DocHubGitHub = GitHubStore;
})();
