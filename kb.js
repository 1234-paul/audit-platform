/* 知识库模块：文档解析 → 切片 → 倒排索引 → 关键词检索（纯本地，无外部依赖） */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KB_DIR = path.join(__dirname, 'kb');
const DOC_DIR = path.join(KB_DIR, 'docs');
const INDEX_FILE = path.join(KB_DIR, 'index.json');
for (const d of [KB_DIR, DOC_DIR]) if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });

const TEXT_EXT = new Set(['.txt', '.md', '.csv', '.tsv', '.json', '.log', '.xml', '.html', '.htm', '.yml', '.yaml']);
const SHEET_EXT = new Set(['.xlsx', '.xls']);
const BINARY_EXT = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.bmp', '.gif', '.tif', '.tiff', '.zip', '.rar', '.7z', '.doc', '.docx', '.ofd']);

/* ---------------- 索引 ---------------- */
function loadIndex() {
  try { return JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8')); }
  catch (e) { return { docs: [], chunks: {} }; }
}
function saveIndex(idx) { fs.writeFileSync(INDEX_FILE, JSON.stringify(idx), 'utf8'); }

/* 中文按 2-gram + 英文/数字按词切分，兼顾审计术语 */
const STOP = new Set(['的', '了', '是', '在', '和', '与', '或', '及', '等', '我', '你', '他', '有', '就', '都', '而', '被', '把', '上', '下', '中', '对', '为', '以', '之', '其', '这', '那', '一个', '我们', '什么', '怎么', '如何']);
function tokenize(text) {
  const s = String(text || '').toLowerCase();
  const out = [];
  const ascii = s.match(/[a-z0-9_]{2,}/g) || [];
  out.push(...ascii);
  const cjk = s.replace(/[^\u4e00-\u9fa5]+/g, ' ');
  for (const run of cjk.split(/\s+/)) {
    if (!run) continue;
    if (run.length === 1) { out.push(run); continue; }
    for (let i = 0; i < run.length - 1; i++) out.push(run.slice(i, i + 2));
    /* 三字词对法规/术语更精准 */
    for (let i = 0; i < run.length - 2; i++) out.push(run.slice(i, i + 3));
  }
  return out.filter(t => t && !STOP.has(t));
}

/* 切片：按段落聚合到 ~700 字，重叠 80 字 */
function chunkText(text, size = 700, overlap = 80) {
  const clean = text.replace(/\r\n/g, '\n').replace(/\u0000/g, '')
    .replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) return [];
  const paras = clean.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  const chunks = [];
  let buf = '';
  for (const p of paras) {
    if (p.length > size * 2) {
      if (buf) { chunks.push(buf); buf = ''; }
      for (let i = 0; i < p.length; i += size - overlap) {
        chunks.push(p.slice(i, i + size - overlap + overlap));
      }
      continue;
    }
    if ((buf + '\n\n' + p).length > size && buf) { chunks.push(buf); buf = buf.slice(-overlap) + '\n\n' + p; }
    else buf = buf ? buf + '\n\n' + p : p;
  }
  if (buf) chunks.push(buf);
  return chunks.map(c => c.trim()).filter(c => c.length > 40);
}

/* ---------------- 写入 / 删除 ---------------- */
function addDocument(name, buf, opts = {}) {
  const safe = String(name || 'file').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'file';
  const ext = path.extname(safe).toLowerCase();
  const id = crypto.randomBytes(8).toString('hex');
  const idx = loadIndex();

  let text = '';
  let state = 'ok';
  let note = '';
  if (TEXT_EXT.has(ext)) {
    text = buf.toString('utf8');
  } else if (SHEET_EXT.has(ext)) {
    state = 'need-convert';
    note = 'Excel 表格未内置解析器，请另存为 CSV 后重新上传';
  } else if (BINARY_EXT.has(ext)) {
    state = 'archived';
    note = ext === '.pdf' ? 'PDF 未内置文本提取，请转为 TXT 后上传以进入检索'
      : '该格式无法直接提取文本，仅存档';
  } else {
    text = buf.toString('utf8').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
    if (!text.trim()) { state = 'archived'; note = '未能识别为文本内容'; }
  }

  const chunks = state === 'ok' ? chunkText(text) : [];
  if (state === 'ok' && !chunks.length) { state = 'archived'; note = '内容过短或无可索引文本'; }

  /* 存原文 */
  fs.writeFileSync(path.join(DOC_DIR, id + '__' + safe), buf);
  const record = {
    id, name: safe, ext, size: buf.length, state, note,
    title: opts.title || path.basename(safe, ext),
    tags: (opts.tags || []).filter(Boolean),
    category: opts.category || '未分类',
    chars: text.length,
    chunkCount: chunks.length,
    at: Date.now(),
  };
  idx.docs.push(record);

  /* 切片 + 词频 */
  idx.chunks[id] = chunks.map((c, i) => {
    const tf = {};
    for (const t of tokenize(c)) tf[t] = (tf[t] || 0) + 1;
    return { i, text: c, tf };
  });
  saveIndex(idx);
  return record;
}

function deleteDocument(id) {
  const idx = loadIndex();
  const doc = idx.docs.find(d => d.id === id);
  if (!doc) return false;
  idx.docs = idx.docs.filter(d => d.id !== id);
  delete idx.chunks[id];
  saveIndex(idx);
  try {
    const f = fs.readdirSync(DOC_DIR).find(n => n.startsWith(id + '__'));
    if (f) fs.unlinkSync(path.join(DOC_DIR, f));
  } catch (e) { /* ignore */ }
  return true;
}

/* ---------------- 检索（TF-IDF 简化 + 覆盖度加权） ---------------- */
function search(query, opt = {}) {
  const topK = Math.min(Math.max(opt.topK || 5, 1), 12);
  const docFilter = opt.docIds && opt.docIds.length ? new Set(opt.docIds) : null;
  const idx = loadIndex();
  const qTokens = tokenize(query);
  if (!qTokens.length || !idx.docs.length) return { hits: [], tokens: qTokens };

  const qSet = new Set(qTokens);
  const N = Math.max(idx.docs.length, 1);
  /* 文档频率 */
  const df = {};
  const allChunks = [];
  for (const doc of idx.docs) {
    if (docFilter && !docFilter.has(doc.id)) continue;
    const seen = new Set();
    for (const ch of (idx.chunks[doc.id] || [])) {
      allChunks.push({ doc, ch });
      for (const t of Object.keys(ch.tf)) if (qSet.has(t)) seen.add(t);
    }
    for (const t of seen) df[t] = (df[t] || 0) + 1;
  }

  const hits = [];
  for (const { doc, ch } of allChunks) {
    let score = 0; let matched = 0;
    for (const t of qSet) {
      const f = ch.tf[t];
      if (!f) continue;
      matched++;
      const idf = Math.log(1 + N / (1 + (df[t] || 1)));
      /* 长词（3-gram / 英文词）权重更高 */
      const w = t.length >= 3 ? 1.6 : 1;
      score += (1 + Math.log(f)) * idf * w;
    }
    if (!score) continue;
    score *= 1 + 0.5 * (matched / qSet.size);
    hits.push({ docId: doc.id, docName: doc.name, title: doc.title, category: doc.category, tags: doc.tags,
      chunk: ch.i, text: ch.text, score: +score.toFixed(3), matched });
  }
  hits.sort((a, b) => b.score - a.score || b.matched - a.matched);
  return { hits: hits.slice(0, topK), tokens: qTokens.slice(0, 12), totalDocs: idx.docs.length };
}

/* 为对话生成知识库上下文（限制字符数以控制 token） */
function buildContext(query, opt = {}) {
  const maxChars = opt.maxChars || 6000;
  const res = search(query, { topK: opt.topK || 4 });
  if (!res.hits.length) return { text: '', hits: [], tokens: res.tokens };
  let out = '';
  const used = [];
  for (const h of res.hits) {
    const block = '\n--- 来源：《' + h.title + '》（' + h.docName + '，片段 ' + (h.chunk + 1) + '）---\n' + h.text;
    if (out.length + block.length > maxChars) break;
    out += block;
    used.push({ docId: h.docId, title: h.title, name: h.docName, chunk: h.chunk, score: h.score });
  }
  return { text: out, hits: used, tokens: res.tokens };
}

function stats() {
  const idx = loadIndex();
  return {
    docs: idx.docs.length,
    indexed: idx.docs.filter(d => d.state === 'ok').length,
    chunks: Object.values(idx.chunks).reduce((n, a) => n + a.length, 0),
    chars: idx.docs.reduce((n, d) => n + (d.chars || 0), 0),
    categories: [...new Set(idx.docs.map(d => d.category))],
  };
}

module.exports = { addDocument, deleteDocument, search, buildContext, stats, loadIndex, KB_DIR, DOC_DIR, chunkText, tokenize };