#!/usr/bin/env node
/**
 * 构建脚本：只把 H5/后台静态资源与 JSON 清单输出到 dist/
 * 重要：docs/ 下的文档文件（最大 50MB）不复制到 dist，
 * 以规避 Cloudflare Pages 单文件 25 MiB 上限；下载走 raw.githubusercontent.com。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const name of fs.readdirSync(src)) {
      copyRecursive(path.join(src, name), path.join(dest, name));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

function main() {
  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });

  copyRecursive(path.join(ROOT, 'public'), DIST);
  copyRecursive(path.join(ROOT, 'data'), path.join(DIST, 'data'));

  let count = 0;
  let bytes = 0;
  function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      const stat = fs.statSync(p);
      if (stat.isDirectory()) walk(p);
      else { count++; bytes += stat.size; }
    }
  }
  walk(DIST);
  console.log(`[build] dist ready: ${count} files, ${(bytes / 1024).toFixed(1)} KB`);
  console.log('[build] docs/ excluded from Pages output (served from GitHub raw)');
}

main();
