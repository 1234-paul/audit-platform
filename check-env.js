#!/usr/bin/env node
/* 一键检查：PyCharm 运行前的环境自检 */
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const ok = (m) => console.log('  \x1b[32m✓\x1b[0m ' + m);
const warn = (m) => console.log('  \x1b[33m!\x1b[0m ' + m);
const bad = (m) => console.log('  \x1b[31m✗\x1b[0m ' + m);

console.log('\n=== 审计智能平台 · 环境自检 ===\n');

/* 1. Node 版本 */
const major = Number(process.versions.node.split('.')[0]);
console.log('Node.js');
if (major >= 18) ok('版本 ' + process.versions.node);
else bad('版本 ' + process.versions.node + '（需要 ≥ 18）');
console.log('  路径 ' + process.execPath);

/* 2. 依赖 */
console.log('\n依赖');
const deps = ['xlsx', 'word-extractor', 'pdf-parse'];
let missing = 0;
for (const d of deps) {
  try { require.resolve(d); ok(d); }
  catch (e) { bad(d + '（运行 npm install）'); missing++; }
}

/* 3. 关键文件 */
console.log('\n项目文件');
const files = ['server.js', 'kb.js', 'wiki.js', 'workflows.js', 'graph-compile.js',
  'scenario-runner.js', 'platforms.json', 'architecture.json', 'component-params.json'];
for (const f of files) {
  if (fs.existsSync(path.join(ROOT, f))) ok(f);
  else bad(f + ' 缺失');
}
const pages = ['index.html', 'workflow.html', 'wiki.html', 'graph.html', 'kb.html', 'architecture.html'];
for (const p of pages) {
  if (fs.existsSync(path.join(ROOT, p))) ok(p);
  else bad(p + ' 缺失');
}

/* 4. 端口占用 */
console.log('\n端口 8777');
const net = require('net');
const srv = net.createServer();
srv.once('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    warn('已被占用 —— 可能已有一个实例在跑，直接访问 http://127.0.0.1:8777');
  } else bad(e.message);
  finish();
});
srv.once('listening', () => {
  srv.close(() => { ok('空闲，可以启动'); finish(); });
});
srv.listen(8777, '127.0.0.1');

function finish() {
  /* 5. 大模型密钥 */
  console.log('\n大模型密钥（可选）');
  const key = process.env.DASHSCOPE_TOKEN_PLAN_KEY || process.env.ANTHROPIC_AUTH_TOKEN;
  if (key) ok('已配置（长度 ' + key.length + '）');
  else warn('未配置 —— 对话功能会失败，知识库/编排等本地功能正常');
  console.log('  PyCharm 里在 Run Configuration → Environment variables 添加：');
  console.log('    DASHSCOPE_TOKEN_PLAN_KEY=sk-...');

  console.log('\n=== 自检完成 ===\n');
  if (missing) {
    console.log('先执行： npm install\n');
    process.exitCode = 1;
  }
}