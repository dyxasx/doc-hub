#!/usr/bin/env node
/**
 * 构建脚本：把 public/ 复制到 dist/ 作为 Cloudflare Pages 的静态输出目录。
 * - functions/ 保留在仓库根目录，由 Cloudflare Pages 自动识别为 Pages Functions（/api/*）
 * - data/store.json 与 data/files/* 不进入 dist：它们是 GitHub 仓库中的数据源，
 *   由 /api 通过 GitHub API 读写（规避 Pages 单文件 25 MiB 限制，也避免构建产物过大）
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'public');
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
  copyRecursive(SRC, DIST);

  let count = 0;
  let bytes = 0;
  (function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      const stat = fs.statSync(p);
      if (stat.isDirectory()) walk(p);
      else { count++; bytes += stat.size; }
    }
  })(DIST);

  console.log(`[build] dist ready: ${count} files, ${(bytes / 1024).toFixed(1)} KB`);
  console.log('[build] functions/ deployed from repo root; data/ read & written via GitHub API');
}

main();
