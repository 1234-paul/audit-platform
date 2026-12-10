/* 知识库模块：文档解析 → 切片 → 倒排索引 → 关键词检索（纯本地运行时，无外部 API） */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/* ---------------- 可选解析器（缺失时优雅降级） ---------------- */
let XLSX = null, WordExtractor = null, pdfParse = null;
try { XLSX = require('xlsx'); } catch (e) { /* 未安装 */ }
try { WordExtractor = require('word-extractor'); } catch (e) { /* 未安装 */ }
try { pdfParse = require('pdf-parse'); } catch (e) { /* 未安装 */ }

/* ---------- Excel：所有工作表按行转成「表名 | 单元格 | 单元格」文本 ---------- */
function extractXlsx(buf) {
  if (!XLSX) return { error: '缺少 xlsx 依赖，请运行 npm install' };
  let wb;
  try { wb = XLSX.read(buf, { type: 'buffer', cellDates: true }); }
  catch (e) { return { error: 'Excel 解析失败：' + e.message }; }
  const parts = [];
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws) continue;
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
    if (!rows.length) continue;
    const lines = rows
      .map(r => (r || []).map(c => String(c == null ? '' : c).trim()).filter(Boolean))
      .filter(r => r.length)
      .map(r => r.join(' | '));
    if (lines.length) parts.push('【工作表：' + name + '】\n' + lines.join('\n'));
  }
  return { text: parts.join('\n\n') };
}

/* ---------- Word：.docx 与老式 .doc 都能读 ---------- */
async function extractWord(buf, ext) {
  if (!WordExtractor) return { error: '缺少 word-extractor 依赖，请运行 npm install' };
  const tmp = path.join(KB_DIR, '.tmp-' + crypto.randomBytes(6).toString('hex') + (ext || '.docx'));
  try {
    fs.writeFileSync(tmp, buf);
    const extractor = new WordExtractor();
    const doc = await extractor.extract(tmp);
    const body = doc.getBody() || '';
    const parts = [body];
    // 表格与页眉页脚也尽量收进来
    for (const [label, fn] of [['页眉', 'getHeaders'], ['页脚', 'getFooters'], ['脚注', 'getFootnotes']]) {
      try {
        const v = typeof doc[fn] === 'function' ? doc[fn](true) : '';
        if (v && String(v).trim()) parts.push('【' + label + '】\n' + String(v).trim());
      } catch (e) { /* 忽略 */ }
    }
    return { text: parts.filter(Boolean).join('\n\n') };
  } catch (e) {
    return { error: 'Word 解析失败：' + e.message };
  } finally {
    try { fs.unlinkSync(tmp); } catch (e) { /* 忽略 */ }
  }
}

/* ---------- PDF：逐页文本 ---------- */
async function extractPdf(buf) {
  if (!pdfParse) return { error: '缺少 pdf-parse 依赖，请运行 npm install' };
  try {
    const data = await pdfParse(buf);
    const text = String(data.text || '').replace(/\r\n/g, '\n');
    const pages = data.numpages;
    if (!text.trim()) {
      /* 区分「空白页」与「扫描件」：无字体对象而有图片，基本是扫描件 */
      const head = buf.slice(0, Math.min(buf.length, 4 * 1048576)).toString('latin1');
      const fontCount = (head.match(/\/Font/g) || []).length;
      const imageCount = (head.match(/\/Image/g) || []).length;
      if (!fontCount && imageCount) {
        return { error: '这是扫描版 PDF（' + pages + ' 页，图片无文字层），文本解析无法提取，需先 OCR 成可检索文本' };
      }
      return { error: 'PDF 无可提取文本（共 ' + pages + ' 页）' };
    }
    return { text, pages };
  } catch (e) {
    return { error: 'PDF 解析失败：' + e.message };
  }
}

const KB_DIR = path.join(__dirname, 'kb');
const DOC_DIR = path.join(KB_DIR, 'docs');
const INDEX_FILE = path.join(KB_DIR, 'index.json');
for (const d of [KB_DIR, DOC_DIR]) if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });

const TEXT_EXT = new Set(['.txt', '.md', '.csv', '.tsv', '.json', '.log', '.xml', '.html', '.htm', '.yml', '.yaml']);
const SHEET_EXT = new Set(['.xlsx', '.xls']);
const WORD_EXT = new Set(['.doc', '.docx']);
const PDF_EXT = new Set(['.pdf']);
const BINARY_EXT = new Set(['.png', '.jpg', '.jpeg', '.bmp', '.gif', '.tif', '.tiff', '.zip', '.rar', '.7z', '.ofd']);

/* ---------------- 知识库层级（个人 / 公共 / 行业） ---------------- */
const SCOPES = ['personal', 'public', 'industry'];
const SCOPE_LABEL = { personal: '个人', public: '公共', industry: '行业' };
function normScope(s) { return SCOPES.includes(s) ? s : 'public'; }
/* 检索范围：个人 + 公共 + 当前行业 */
function scopeFilter(opt) {
  const want = Array.isArray(opt.scopes) && opt.scopes.length ? new Set(opt.scopes.map(normScope)) : null;
  const industry = opt.industry || null;
  if (!want && !industry) return null;
  return doc => {
    const sc = normScope(doc.scope);
    if (sc === 'industry') {
      if (industry) return doc.industry === industry;
      return want ? want.has('industry') : true;
    }
    return want ? want.has(sc) : true;
  };
}

/* ---------------- 索引 ---------------- */
function loadIndex() {
  let idx;
  try { idx = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8')); }
  catch (e) { return { docs: [], chunks: {}, version: 2 }; }
  if (!Array.isArray(idx.docs)) idx.docs = [];
  if (!idx.chunks) idx.chunks = {};
  /* 旧数据迁移：无 scope 的历史文档归入「公共」，保持原有可见性不变 */
  let dirty = false;
  for (const d of idx.docs) {
    if (!d.scope) { d.scope = 'public'; dirty = true; }
    if (d.scope === 'industry' && !d.industry) { d.industry = 'general'; dirty = true; }
  }
  if (dirty) { try { saveIndex(idx); } catch (e) { /* ignore */ } }
  return idx;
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
function chunkText(text, size = 700, overlap = 80, minLen = 40) {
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
  return chunks.map(c => c.trim()).filter(c => c.length > minLen);
}

/* ---------------- 写入 / 删除 ---------------- */
async function addDocument(name, buf, opts = {}) {
  const safe = String(name || 'file').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'file';
  const ext = path.extname(safe).toLowerCase();
  const id = crypto.randomBytes(8).toString('hex');
  const idx = loadIndex();

  let text = '';
  let state = 'ok';
  let note = '';
  let pages;

  if (TEXT_EXT.has(ext)) {
    text = buf.toString('utf8');
  } else if (SHEET_EXT.has(ext)) {
    const r = extractXlsx(buf);
    if (r.error) { state = 'archived'; note = r.error; }
    else text = r.text;
  } else if (WORD_EXT.has(ext)) {
    const r = await extractWord(buf, ext);
    if (r.error) { state = 'archived'; note = r.error; }
    else text = r.text;
  } else if (PDF_EXT.has(ext)) {
    const r = await extractPdf(buf);
    if (r.error) { state = 'archived'; note = r.error; }
    else { text = r.text; pages = r.pages; }
  } else if (BINARY_EXT.has(ext)) {
    state = 'archived';
    note = '该格式无法直接提取文本，仅存档';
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
    scope: normScope(opts.scope),
    chars: text.length,
    chunkCount: chunks.length,
    at: Date.now(),
  };
  if (record.scope === 'industry') record.industry = opts.industry || 'general';
  if (pages) record.pages = pages;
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

/* 重设某文档的可索引正文（wiki 编辑后重建切片），保留原文件与 id */
function updateDocumentText(id, text, opts = {}) {
  const idx = loadIndex();
  const doc = idx.docs.find(d => d.id === id);
  if (!doc) return null;
  const clean = String(text || '');
  const chunks = chunkText(clean, 700, 80, opts.minChunkLen ?? 40);
  if ('title' in opts) doc.title = opts.title;
  if ('category' in opts) doc.category = opts.category;
  if ('tags' in opts) doc.tags = (opts.tags || []).filter(Boolean);
  doc.chars = clean.length;
  doc.chunkCount = chunks.length;
  doc.state = chunks.length ? 'ok' : 'archived';
  if (!chunks.length) doc.note = '内容过短，未建立索引';
  else delete doc.note;
  doc.at = Date.now();
  idx.chunks[id] = chunks.map((c, i) => {
    const tf = {};
    for (const t of tokenize(c)) tf[t] = (tf[t] || 0) + 1;
    return { i, text: c, tf };
  });
  saveIndex(idx);
  return doc;
}

/* ---------------- 检索（TF-IDF 简化 + 覆盖度加权） ---------------- */
function search(query, opt = {}) {
  const topK = Math.min(Math.max(opt.topK || 5, 1), 12);
  const docFilter = opt.docIds && opt.docIds.length ? new Set(opt.docIds) : null;
  const scopeOk = scopeFilter(opt);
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
    if (scopeOk && !scopeOk(doc)) continue;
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
      scope: normScope(doc.scope), industry: doc.industry || null,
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
    used.push({
      docId: h.docId, title: h.title, name: h.docName, docName: h.docName,
      chunk: h.chunk, score: h.score, category: h.category, tags: h.tags,
      scope: h.scope, industry: h.industry,
    });
  }
  return { text: out, hits: used, tokens: res.tokens };
}

function stats(opt = {}) {
  const idx = loadIndex();
  const scopeOk = scopeFilter(opt);
  const docs = scopeOk ? idx.docs.filter(scopeOk) : idx.docs;
  const ids = new Set(docs.map(d => d.id));
  return {
    docs: docs.length,
    indexed: docs.filter(d => d.state === 'ok').length,
    chunks: Object.entries(idx.chunks).reduce((n, [id, a]) => n + (ids.has(id) ? a.length : 0), 0),
    chars: docs.reduce((n, d) => n + (d.chars || 0), 0),
    categories: [...new Set(docs.map(d => d.category))],
    scopes: docs.reduce((m, d) => { const s = normScope(d.scope); m[s] = (m[s] || 0) + 1; return m; }, {}),
  };
}

/* 按层级分别统计（个人 / 公共 / 行业），供页面顶部展示 */
function statsByScope(opt = {}) {
  return {
    personal: stats({ ...opt, scopes: ['personal'] }),
    public: stats({ ...opt, scopes: ['public'] }),
    industry: stats({ ...opt, scopes: ['industry'] }),
    total: stats({ ...opt, scopes: null }),
  };
}

/* 统一入口：根据扩展名提取纯文本（供知识库与对话附件复用） */
async function extractText(name, buf) {
  const ext = path.extname(String(name || '')).toLowerCase();
  if (TEXT_EXT.has(ext)) return { text: buf.toString('utf8') };
  if (SHEET_EXT.has(ext)) return extractXlsx(buf);
  if (WORD_EXT.has(ext)) return await extractWord(buf, ext);
  if (PDF_EXT.has(ext)) return await extractPdf(buf);
  if (BINARY_EXT.has(ext)) return { error: '该格式无法直接提取文本' };
  return { text: buf.toString('utf8').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '') };
}

/* 将 wiki 页面写入检索索引：没有对应文档时自动创建（id 取 wiki-<slug>） */
function indexWikiPage(page) {
  if (!page || !page.slug) return null;
  const idx = loadIndex();
  const id = page.docId || ('wiki-' + page.slug);
  const text = String(page.markdown || '');
  const chunks = chunkText(text, 700, 80, 20);

  let doc = idx.docs.find(d => d.id === id);
  if (!doc) {
    doc = { id, name: (page.title || page.slug) + '.md', ext: '.md', size: text.length, kind: 'wiki', scope: 'public' };
    idx.docs.push(doc);
  }
  if (!doc.scope) doc.scope = 'public';
  doc.name = (page.title || page.slug) + '.md';
  doc.title = page.title || page.slug;
  doc.category = page.category || '未分类';
  doc.tags = page.tags || [];
  doc.wikiSlug = page.slug;
  doc.chars = text.length;
  doc.chunkCount = chunks.length;
  doc.state = chunks.length ? 'ok' : 'archived';
  doc.at = Date.now();
  if (!chunks.length) doc.note = '内容过短，未建立索引';
  else delete doc.note;

  idx.chunks[id] = chunks.map((c, i) => {
    const tf = {};
    for (const t of tokenize(c)) tf[t] = (tf[t] || 0) + 1;
    return { i, text: c, tf };
  });
  saveIndex(idx);
  return doc;
}

/* 删除 wiki 页面对应的索引条目 */
function unindexWikiPage(slug) {
  const idx = loadIndex();
  const id = 'wiki-' + slug;
  const before = idx.docs.length;
  idx.docs = idx.docs.filter(d => d.id !== id);
  delete idx.chunks[id];
  if (idx.docs.length !== before) saveIndex(idx);
}

module.exports = { addDocument, updateDocumentText, indexWikiPage, unindexWikiPage, deleteDocument, search, buildContext, stats, statsByScope, loadIndex, extractText, KB_DIR, DOC_DIR, chunkText, tokenize, SCOPES, SCOPE_LABEL, normScope, scopeFilter };