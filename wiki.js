/* Wiki 层：把知识库文档组织成可编辑、可互链、有版本历史的页面（Markdown 存储） */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KB_DIR = path.join(__dirname, 'kb');
const WIKI_DIR = path.join(KB_DIR, 'wiki');
const PAGE_DIR = path.join(WIKI_DIR, 'pages');
const REV_DIR = path.join(WIKI_DIR, 'revisions');
for (const d of [WIKI_DIR, PAGE_DIR, REV_DIR]) if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });

const MAX_REVISIONS = 50;

function nowISO() { return new Date().toISOString(); }

/* 标题 → 稳定的 slug（中文保留，便于 URL 可读） */
function slugify(title) {
  const base = String(title || '').trim().toLowerCase()
    .replace(/[\s\u3000]+/g, '-')
    .replace(/[\\/:*?"<>|#%&{}$!'@+`=~^\[\]]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
  return base || 'page-' + crypto.randomBytes(3).toString('hex');
}

function pagePath(slug) { return path.join(PAGE_DIR, slug + '.json'); }

function readPage(slug) {
  try { return JSON.parse(fs.readFileSync(pagePath(slug), 'utf8')); }
  catch (e) { return null; }
}

function writePage(page) {
  page.updatedAt = nowISO();
  fs.writeFileSync(pagePath(page.slug), JSON.stringify(page, null, 2), 'utf8');
  return page;
}

function listPages() {
  let files = [];
  try { files = fs.readdirSync(PAGE_DIR).filter(f => f.endsWith('.json')); } catch (e) { return []; }
  const pages = [];
  for (const f of files) {
    try {
      const p = JSON.parse(fs.readFileSync(path.join(PAGE_DIR, f), 'utf8'));
      pages.push(p);
    } catch (e) { /* 跳过损坏文件 */ }
  }
  return pages.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

/* ---- 链接解析：[[页面名]] 与 [[页面名|显示文字]] ---- */
const WIKILINK_RE = /\[\[([^\[\]|]+?)(?:\|([^\[\]]*?))?\]\]/g;

function extractLinks(markdown) {
  const out = new Set();
  let m;
  WIKILINK_RE.lastIndex = 0;
  while ((m = WIKILINK_RE.exec(String(markdown || ''))) !== null) {
    const t = m[1].trim();
    if (t) out.add(t);
  }
  return [...out];
}

function buildBacklinks(pages) {
  const bySlug = new Map(pages.map(p => [p.slug, p]));
  const byTitle = new Map(pages.map(p => [p.title, p]));
  const back = new Map();
  for (const p of pages) {
    for (const target of extractLinks(p.markdown)) {
      const dest = byTitle.get(target) || bySlug.get(slugify(target));
      if (!dest || dest.slug === p.slug) continue;
      if (!back.has(dest.slug)) back.set(dest.slug, []);
      const arr = back.get(dest.slug);
      if (!arr.some(x => x.slug === p.slug)) arr.push({ slug: p.slug, title: p.title });
    }
  }
  return back;
}

function listRevisions(slug) {
  const dir = path.join(REV_DIR, slug);
  try {
    return fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort().reverse();
  } catch (e) { return []; }
}

function saveRevision(page, note) {
  const dir = path.join(REV_DIR, page.slug);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const stamp = nowISO().replace(/[:.]/g, '-');
  const rev = { ...page, savedAt: nowISO(), note: note || '' };
  fs.writeFileSync(path.join(dir, stamp + '.json'), JSON.stringify(rev, null, 2), 'utf8');
  /* 只保留最近 N 个版本 */
  const all = fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort();
  while (all.length > MAX_REVISIONS) {
    const drop = all.shift();
    try { fs.unlinkSync(path.join(dir, drop)); } catch (e) { /* ignore */ }
  }
}

function createPage({ title, markdown, tags, category, author, docId }) {
  const clean = String(title || '').trim();
  if (!clean) throw new Error('title required');
  let slug = slugify(clean);
  /* 同名则不重复建页 */
  if (readPage(slug)) throw new Error('页面已存在：' + clean);
  const page = {
    slug,
    title: clean,
    markdown: String(markdown || ''),
    tags: (tags || []).filter(Boolean),
    category: category || '未分类',
    docId: docId || null,
    author: author || '本地用户',
    createdAt: nowISO(),
    updatedAt: nowISO(),
    version: 1,
  };
  writePage(page);
  saveRevision(page, '创建页面');
  return page;
}

function updatePage(slug, { title, markdown, tags, category, author, note }) {
  const page = readPage(slug);
  if (!page) return null;
  if (typeof title === 'string' && title.trim() && title.trim() !== page.title) {
    const nu = title.trim();
    const nextSlug = slugify(nu);
    if (nextSlug !== slug && readPage(nextSlug)) throw new Error('改名冲突，已存在同名页面');
    page.title = nu;
    if (nextSlug !== slug) {
      /* 改名：迁移文件与版本目录 */
      const oldPath = pagePath(slug);
      page.slug = nextSlug;
      writePage(page);
      try { fs.unlinkSync(oldPath); } catch (e) { /* ignore */ }
      try { fs.renameSync(path.join(REV_DIR, slug), path.join(REV_DIR, nextSlug)); } catch (e) { /* ignore */ }
      return page;
    }
  }
  if (typeof markdown === 'string') page.markdown = markdown;
  if (Array.isArray(tags)) page.tags = tags.filter(Boolean);
  if (typeof category === 'string' && category) page.category = category;
  if (author) page.author = author;
  page.version = (page.version || 1) + 1;
  writePage(page);
  saveRevision(page, note || '编辑');
  return page;
}

function deletePage(slug) {
  const page = readPage(slug);
  if (!page) return false;
  try { fs.unlinkSync(pagePath(slug)); } catch (e) { /* ignore */ }
  try { fs.rmSync(path.join(REV_DIR, slug), { recursive: true, force: true }); } catch (e) { /* ignore */ }
  return true;
}

/* 文档 → wiki 页面：让已入库的 PDF/Word/Excel 也能以页面形式浏览与编辑 */
function importFromDocument(doc, bodyText) {
  const title = doc.title || path.basename(doc.name, doc.ext);
  let slug = slugify(title);
  let page = readPage(slug);
  const md = '> 来源文件：' + doc.name + '（' + doc.kindLabel + '）\n\n' + String(bodyText || '');
  if (page) {
    page.markdown = md;
    page.docId = doc.id;
    page.version = (page.version || 1) + 1;
    writePage(page);
    saveRevision(page, '从文件重新导入');
    return page;
  }
  return createPage({
    title,
    markdown: md,
    tags: doc.tags || [],
    category: doc.category || '未分类',
    author: '文件导入',
    docId: doc.id,
  });
}

module.exports = {
  WIKI_DIR, PAGE_DIR, REV_DIR,
  slugify, readPage, writePage, listPages, listRevisions,
  createPage, updatePage, deletePage, importFromDocument,
  extractLinks, buildBacklinks, saveRevision,
};

/* ================= Obsidian 库导入 ================= */

/* 解析 YAML frontmatter（只处理常用字段，不引入依赖） */
function parseFrontmatter(raw) {
  const text = String(raw || '');
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { body: text, meta: {} };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].trim();
    let val = kv[2].trim();
    if (!val) { meta[key] = []; continue; }
    /* 行内数组 [a, b] */
    if (/^\[.*\]$/.test(val)) {
      meta[key] = val.slice(1, -1).split(',').map(s => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
      continue;
    }
    meta[key] = val.replace(/^["']|["']$/g, '');
  }
  return { body: text.slice(m[0].length), meta };
}

/* Obsidian 语法 → 普通 Markdown（保留双链） */
function normalizeObsidian(body) {
  let s = String(body || '');
  /* 图片嵌入 ![[x.png]] → 纯文本占位，避免污染检索 */
  s = s.replace(/!\[\[([^\]]+)\]\]/g, (m, t) => `（嵌入文件：${t.trim()}）`);
  /* callout > [!note] 标题 → 引用块 */
  s = s.replace(/^>\s*\[!\w+\]\s*(.*)$/gm, (m, t) => '> **' + (t || '提示') + '**');
  /* 块引用 ^blockid */
  s = s.replace(/\s+\^[a-zA-Z0-9-]+$/gm, '');
  /* 高亮 ==text== → 加粗 */
  s = s.replace(/==([^=]+)==/g, '**$1**');
  /* 注释 %%...%% */
  s = s.replace(/%%[\s\S]*?%%/g, '');
  return s.trim();
}

/* 扫描库目录，返回待导入清单（不写盘） */
function scanVault(vaultPath, opts = {}) {
  const root = path.resolve(vaultPath);
  if (!fs.existsSync(root)) throw new Error('路径不存在：' + root);
  const st = fs.statSync(root);
  if (!st.isDirectory()) throw new Error('不是目录：' + root);

  const SKIP_DIR = new Set(['.obsidian', '.trash', '.git', 'node_modules', '.DS_Store']);
  const items = [];
  const errors = [];
  let scanned = 0;

  const walk = (dir, depth) => {
    if (depth > (opts.maxDepth || 8)) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIR.has(e.name) || e.name.startsWith('.')) continue;
        walk(p, depth + 1);
        continue;
      }
      if (!e.name.toLowerCase().endsWith('.md')) continue;
      scanned++;
      try {
        const raw = fs.readFileSync(p, 'utf8');
        const { body, meta } = parseFrontmatter(raw);
        const rel = path.relative(root, p);
        const folder = path.dirname(rel);
        const title = path.basename(e.name, '.md');
        const md = normalizeObsidian(body);
        if (!md.trim()) { errors.push({ file: rel, reason: '空文件' }); continue; }
        const tags = Array.isArray(meta.tags) ? meta.tags
          : (typeof meta.tags === 'string' ? meta.tags.split(/[,\s]+/) : []);
        items.push({
          file: rel,
          title,
          folder: folder === '.' ? '' : folder.split(path.sep).join('/'),
          category: opts.useFolderAsCategory !== false && folder !== '.'
            ? folder.split(path.sep).join(' / ')
            : (meta.category || '未分类'),
          tags: tags.filter(Boolean).concat(
            typeof meta.tags === 'string' && !meta.tags.includes(',') ? [] : []
          ),
          aliases: Array.isArray(meta.aliases) ? meta.aliases : (meta.aliases ? [meta.aliases] : []),
          chars: md.length,
          markdown: md,
          mtime: fs.statSync(p).mtime.toISOString(),
          exists: Boolean(readPage(slugify(title))),
        });
      } catch (e) {
        errors.push({ file: p, reason: String(e.message || e) });
      }
    }
  };

  walk(root, 0);
  items.sort((a, b) => String(a.folder).localeCompare(String(b.folder)) || a.title.localeCompare(b.title));
  return { root, scanned, items, errors, count: items.length };
}

/* 执行导入（create / update / skip） */
function importVault(vaultPath, opts = {}) {
  const scan = scanVault(vaultPath, opts);
  const mode = opts.mode || 'update';   // create | update | skip
  const result = { created: [], updated: [], skipped: [], failed: [] };

  for (const it of scan.items) {
    try {
      const existing = readPage(slugify(it.title));
      if (existing && mode === 'skip') { result.skipped.push(it.title); continue; }
      if (existing) {
        updatePage(existing.slug, {
          markdown: it.markdown,
          tags: it.tags,
          category: it.category,
          author: 'Obsidian 导入',
          note: '从 Obsidian 库同步：' + it.file,
        });
        result.updated.push(it.title);
      } else {
        createPage({
          title: it.title,
          markdown: it.markdown,
          tags: it.tags,
          category: it.category,
          author: 'Obsidian 导入',
        });
        result.created.push(it.title);
      }
    } catch (e) {
      result.failed.push({ title: it.title, reason: String(e.message || e) });
    }
  }
  return { ...result, scan: { root: scan.root, scanned: scan.scanned, errors: scan.errors } };
}

module.exports.scanVault = scanVault;
module.exports.importVault = importVault;
module.exports.parseFrontmatter = parseFrontmatter;
module.exports.normalizeObsidian = normalizeObsidian;