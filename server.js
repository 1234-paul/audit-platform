const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const kb = require('./kb');
const wiki = require('./wiki');
const platformsFile = require('path').join(__dirname, 'platforms.json');

function loadPlatforms() {
  try {
    const raw = JSON.parse(fs.readFileSync(platformsFile, 'utf8'));
    return Array.isArray(raw.platforms) ? raw.platforms : [];
  } catch (e) { return []; }
}
function getPlatform(id) {
  const list = loadPlatforms();
  return list.find(p => p.id === id) || list.find(p => p.id === 'general') || null;
}

const agentsFile = require('path').join(__dirname, 'platform-agents.json');
const archFile = require('path').join(__dirname, 'architecture.json');
function loadArchitecture() {
  try { return JSON.parse(fs.readFileSync(archFile, 'utf8')); }
  catch (e) { return null; }
}
const scenarioRunner = require('./scenario-runner');
const workflows = require('./workflows');
const graphCompile = require('./graph-compile');
const graphAnalysis = require('./graph-analysis');
const compParamsFile = require('path').join(__dirname, 'component-params.json');
function loadComponentParams() {
  try { return JSON.parse(fs.readFileSync(compParamsFile, 'utf8')).params || {}; }
  catch (e) { return {}; }
}

function componentLabel(id) {
  const a = loadArchitecture();
  const c = a && (a.components || []).find(x => x.id === id);
  return c ? (c.icon + ' ' + c.name) : id;
}
function loadPlatformAgents() {
  try {
    const raw = JSON.parse(fs.readFileSync(agentsFile, 'utf8'));
    return raw.sets || {};
  } catch (e) { return {}; }
}
/* 某平台的专属 Agent 工具集 */
function agentsFor(platformId) {
  const sets = loadPlatformAgents();
  return Array.isArray(sets[platformId]) ? sets[platformId] : [];
}
/* 平台是否允许该分类（"*" 或缺失=不限） */
function platformAllows(platform, cat) {
  if (!platform) return true;
  const allow = platform.kbCategories;
  if (!allow || allow === '*' || (Array.isArray(allow) && allow.includes('*'))) return true;
  if (!Array.isArray(allow)) return true;
  return allow.includes(cat);
}
const root = process.platform === 'win32'
  ? path.resolve('C:/Users/HUAWEI/.openclaw/workspace/audit_platform')
  : __dirname;
const PORT = Number(process.env.PORT) || 8777;
const toolsFile = path.join(root, 'tools.json');
const uploadsDir = path.join(root, 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

const TEXT_EXT = new Set(['.txt','.csv','.tsv','.json','.log','.md','.xml']);
const SHEET_EXT = new Set(['.xlsx','.xls']);
const DOC_EXT = new Set(['.doc','.docx']);
const PDF_EXT = new Set(['.pdf']);
const HOLD_EXT = new Set(['.png','.jpg','.jpeg','.bmp','.gif','.tif','.tiff','.zip','.rar','.7z','.ofd']);

function uploadKind(ext) {
  if (TEXT_EXT.has(ext)) return '文本已解析';
  if (SHEET_EXT.has(ext) || DOC_EXT.has(ext) || PDF_EXT.has(ext)) return '文本已解析';
  return '已存档待解析';
}
function saveUpload(name, buf) {
  const id = crypto.randomBytes(8).toString('hex');
  const safe = String(name || 'file').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'file';
  const ext = path.extname(safe).toLowerCase();
  const dataPath = path.join(uploadsDir, id + '__' + safe);
  fs.writeFileSync(dataPath, buf);
  const kind = uploadKind(ext);
  const meta = { id, name: safe, ext, kind, size: buf.length, text: '', at: Date.now() };
  fs.writeFileSync(path.join(uploadsDir, id + '.meta.json'), JSON.stringify(meta), 'utf8');
  return { meta, buf };
}
async function extractForChat(meta, buf) {
  try {
    const r = await kb.extractText(meta.name, buf);
    if (r && r.text) meta.text = r.text.slice(0, 60000);
    else if (r && r.error) { meta.kind = '已存档待解析'; meta.note = r.error; }
  } catch (e) {
    meta.kind = '已存档待解析';
    meta.note = String(e.message || e);
  }
  fs.writeFileSync(path.join(uploadsDir, meta.id + '.meta.json'), JSON.stringify(meta), 'utf8');
  return meta;
}
function loadUpload(id) {
  if (!/^[a-f0-9]{16}$/.test(String(id))) return null;
  try { return JSON.parse(fs.readFileSync(path.join(uploadsDir, id + '.meta.json'), 'utf8')); }
  catch (e) { return null; }
}

const MIME = { '.html': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };

function sendJSON(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

// ---- LLM 接入：Anthropic 兼容网关（与 Claude Code 同一通道，密钥只从环境变量读取）----
const LLM_BASE = process.env.AUDIT_LLM_BASE_URL || '';
const LLM_KEY  = process.env.DASHSCOPE_TOKEN_PLAN_KEY || process.env.ANTHROPIC_AUTH_TOKEN || '';
const LLM_MODELS = { fast: 'qwen3.8-flash', max: 'qwen3.8-max' };
const SYSTEM_PROMPT = '你是「审计智能平台」的审计智能助手，服务政府/企业审计人员。用用户的语言（默认中文）回答，' +
  '聚焦大数据审计思路：数据获取与关联比对、疑点筛查模型（Benford、拆单规避招标、重复申报等）、审计程序与法规依据、报告撰写。' +
  '回答结构清晰，可用 Markdown 列表与表格；不确定时明确说明，不要编造政策条文号。';

async function readBody(req, limit = 1e6) {
  let body = '';
  for await (const d of req) { body += d; if (body.length > limit) throw new Error('body too large'); }
  return body;
}

async function handleChat(req, res) {
  if (!LLM_KEY) return sendJSON(res, 500, { error: 'LLM key not configured in environment' });
  let payload;
  try { payload = JSON.parse(await readBody(req)); }
  catch (e) { return sendJSON(res, 400, { error: 'invalid JSON: ' + e.message }); }

  const messages = Array.isArray(payload.messages) ? payload.messages.slice(-20) : [];
  if (!messages.length) return sendJSON(res, 400, { error: 'messages required' });
  const model = LLM_MODELS[payload.model] || LLM_MODELS.fast;

  /* 平台上下文：通用底座 + 垂直领域专属提示词 */
  const pf = payload.platform ? getPlatform(payload.platform) : null;
  let system = SYSTEM_PROMPT;
  if (pf) {
    system = '你是「' + pf.name + '」的审计智能助手（' + (pf.tagline || '') + '）。'
      + '用用户的语言（默认中文）回答，聚焦大数据审计思路：数据获取与关联比对、疑点筛查模型、审计程序与法规依据、报告撰写。'
      + '回答结构清晰，可用 Markdown 列表与表格；不确定时明确说明，不要编造政策条文号。'
      + '\n\n' + (pf.systemAddon || '');
  }
  if (payload.tool && payload.tool.name) {
    system += '\n\n用户当前调用的 Agent 工具：' + payload.tool.name + '。'
      + (payload.tool.description ? '说明：' + payload.tool.description + '。' : '')
      + (payload.tool.reply ? '该工具的既有分析模板如下，请在此基础上结合用户输入展开、不要原样照抄：\n' + String(payload.tool.reply).slice(0, 2000) : '');
  }

  /* ---- 场景编排执行（三层架构的 L2 落地）---- */
  let scenarioRun = null;
  let effScenario = null;
  if (payload.scenarioId) {
    const archData = loadArchitecture();
    const sc = archData && (archData.scenarios || []).find(s => s.id === payload.scenarioId);
    if (sc) effScenario = sc;
  }

  if (effScenario) {
    const sc = effScenario;
    {
      const lastUser = [...messages].reverse().find(m => m.role === 'user');
      const q = lastUser ? String(lastUser.content || '') : '';
      const allowed = pf ? (pf.kbCategories && pf.kbCategories !== '*' ? pf.kbCategories : null) : null;

      /* 附件读取：交给组件层使用 */
      const atts = Array.isArray(payload.files) ? payload.files.slice(0, 5) : [];
      const fileMeta = [];
      for (const f of atts) {
        const m = loadUpload(f && f.id);
        if (m) fileMeta.push({ name: m.name, kind: m.kind, size: m.size, text: m.text });
      }

      const runRes = await scenarioRunner.runScenario({
        scenario: sc,
        platform: pf,
        query: q,
        files: fileMeta,
        allowedCategories: allowed,
        params: sc.customParams || {},
        callLLM: null,   /* 由下方统一调用，避免重复请求 */
      });
      scenarioRun = {
        id: sc.id, name: sc.name, goal: sc.goal,
        steps: runRes.steps.map(s => ({
          id: s.id, status: s.status, output: s.output, ms: s.ms,
          needs: s.needs || [],
        })),
        evidence: runRes.steps.flatMap(s => s.evidence || []),
        pending: runRes.steps.flatMap(s => s.needs || []),
      };

      /* 把场景上下文注入提示词，让模型基于真实执行结果作答 */
      system += '\n\n【当前执行的审计场景：' + sc.name + '】\n目标：' + (sc.goal || '') + '\n'
        + '组件执行链路（按顺序，已实际运行）：\n'
        + runRes.steps.map((s, i) => `${i + 1}. ${componentLabel(s.id)} → ${s.status}：${s.output}`).join('\n')
        + (sc.knowledge && sc.knowledge.length ? '\n知识范围限定：' + sc.knowledge.join('、') : '')
        + (sc.outputs && sc.outputs.length ? '\n应交付成果：' + sc.outputs.join('、') : '')
        + (scenarioRun.pending.length ? '\n【尚缺材料】' + scenarioRun.pending.join('；') : '')
        + '\n\n要求：基于上述组件实际产出的结果作答，说明每个组件做了什么、得出什么；'
        + '若组件提示缺少材料，明确告诉用户需要补充哪些字段或文件；不要编造未提供的具体数值。';
      /* 自定义 Agent 的专属提示词 */
      if (sc.systemPrompt) {
        system += '\n\n【该智能体的角色设定】\n' + String(sc.systemPrompt).slice(0, 2000);
      }
    }
  }
  // ---- 附件上下文 ----
  const atts = Array.isArray(payload.files) ? payload.files.slice(0, 5) : [];
  for (const f of atts) {
    const m = loadUpload(f && f.id);
    if (!m) continue;
    if (m.text) {
      system += '\n\n【用户上传文件「' + m.name + '」内容' + (m.size > 60000 ? '（截断至前 60000 字符）' : '') + '】\n' + m.text;
    } else {
      system += '\n\n【用户上传文件「' + m.name + '」，' + m.kind + '（' + Math.round(m.size/1024) + 'KB）。当前模型为纯文本，无法直接读取该格式内容；请告知用户文件已接收存档，并建议转为 CSV/TXT 文本以获得完整分析。】';
    }
  }

  // ---- 知识库检索（RAG）----
  let kbHits = [];
  if (payload.useKB !== false) {
    const lastUser = [...messages].reverse().find(m => m.role === 'user');
    const q = lastUser ? String(lastUser.content || '') : '';
    if (q.trim()) {
      try {
        /* 层级限定：默认召回「个人 + 公共 + 当前行业」，可由前端关闭某一层 */
        const industry = pf && pf.id !== 'general' ? pf.id : (payload.industry || null);
        let scopes = Array.isArray(payload.kbScopes) && payload.kbScopes.length
          ? payload.kbScopes
          : ['personal', 'public', 'industry'];
        /* 无行业上下文时（通用平台）不召回行业库，避免跨行业知识串场；行业库仍可在知识库页单独管理 */
        if (!industry) scopes = scopes.filter(s => s !== 'industry');
        /* 平台限定：取更多候选后按分类过滤，保证垂直平台只召回本领域知识 */
        const need = pf ? Math.min(12, (payload.kbTopK || 4) * 3) : (payload.kbTopK || 4);
        const ctx = kb.buildContext(q, { topK: need, maxChars: pf ? 12000 : 6000, scopes, industry });
        let hits = ctx.hits || [];
        if (pf) hits = hits.filter(h => platformAllows(pf, h.category || '未分类'));
        const limit = payload.kbTopK || 4;
        if (hits.length > limit) hits = hits.slice(0, limit);

        let text = '';
        for (const h of hits) {
          const scopeTag = (kb.SCOPE_LABEL[h.scope] || '公共') + (h.scope === 'industry' && h.industry ? '·' + h.industry : '');
          const block = '\n--- 来源：《' + h.title + '》［' + scopeTag + '库］（' + (h.name || h.docName || '') + '，片段 ' + (h.chunk + 1) + '）---\n'
            + String(h.text || '').slice(0, 2000);
          if (text.length + block.length > (pf ? 8000 : 6000)) break;
          text += block;
        }
        if (text) {
          system += '\n\n【知识库检索结果（来自' + (pf ? pf.name : '本单位审计知识库') + '，优先依据以下内容作答，并在引用处标注来源文件名）】' + text;
          kbHits = hits.map(h => ({ docId: h.docId, title: h.title, name: h.name || h.docName, chunk: h.chunk, score: h.score, category: h.category, scope: h.scope, industry: h.industry || null }));
        }
      } catch (e) { console.warn('kb context failed:', e.message); }
    }
  }

  try {
    const r = await fetch(LLM_BASE.replace(/\/$/, '') + '/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': LLM_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model, max_tokens: 8192, system,
        messages: messages.map(m => ({ role: m.role === 'user' ? 'user' : 'assistant', content: String(m.content || '').slice(0, 8000) }))
      }),
      signal: AbortSignal.timeout(300000)
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return sendJSON(res, r.status, { error: (data && data.error && data.error.message) || ('upstream HTTP ' + r.status) });
    const text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n') || '（模型未返回文本内容）';
    return sendJSON(res, 200, {
      ok: true, model, text, usage: data.usage || null, kb: kbHits,
      ...(scenarioRun ? { scenario: scenarioRun } : {}),
    });
  } catch (e) {
    const msg = e.name === 'TimeoutError' ? '上游模型超时（300s）' : String(e.message || e);
    return sendJSON(res, 502, { error: 'LLM upstream failed: ' + msg });
  }
}

// ---- 简易认证 ----
const AUTH_USER = process.env.AUTH_USER || '1';
const AUTH_PASS = process.env.AUTH_PASS || '1';
const AUTH_SECRET = process.env.AUTH_SECRET || 'audit-platform-secret-key-2026';

function authToken(user, pass) {
  return crypto.createHash('sha256').update(user + ':' + pass + ':' + AUTH_SECRET).digest('hex');
}

function parseCookies(req) {
  const obj = {};
  (req.headers.cookie || '').split(';').forEach(s => {
    const [k, v] = s.trim().split('=');
    if (k) obj[k] = decodeURIComponent(v || '');
  });
  return obj;
}

function isAuthenticated(req) {
  const cookies = parseCookies(req);
  return cookies['auth'] === authToken(AUTH_USER, AUTH_PASS);
}

const LOGIN_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>审计智能平台 - 登录</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{min-height:100vh;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,#1e3a5f 0%,#2d5a87 50%,#1a4a6e 100%);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
.login-box{background:rgba(255,255,255,0.95);backdrop-filter:blur(20px);border-radius:20px;padding:48px 40px;width:400px;box-shadow:0 25px 60px rgba(0,0,0,0.3)}
.logo{text-align:center;margin-bottom:32px}
.logo svg{width:56px;height:56px;fill:#1e3a5f}
.logo h1{font-size:22px;color:#1e3a5f;margin-top:12px;font-weight:700}
.logo p{font-size:13px;color:#6b7280;margin-top:4px}
.field{margin-bottom:20px}
.field label{display:block;font-size:13px;font-weight:600;color:#374151;margin-bottom:6px}
.field input{width:100%;padding:12px 16px;border:2px solid #e5e7eb;border-radius:10px;font-size:15px;transition:all .2s;outline:none;background:#f9fafb}
.field input:focus{border-color:#2d5a87;background:#fff;box-shadow:0 0 0 3px rgba(45,90,135,0.1)}
.btn{width:100%;padding:14px;background:linear-gradient(135deg,#1e3a5f,#2d5a87);color:#fff;border:none;border-radius:10px;font-size:16px;font-weight:600;cursor:pointer;transition:all .2s;margin-top:8px}
.btn:hover{transform:translateY(-1px);box-shadow:0 8px 24px rgba(30,58,95,0.4)}
.btn:active{transform:translateY(0)}
.error{color:#dc2626;font-size:13px;text-align:center;margin-top:12px;min-height:20px}
</style>
</head>
<body>
<div class="login-box">
  <div class="logo">
    <svg viewBox="0 0 24 24"><path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/></svg>
    <h1>审计智能平台</h1>
    <p>Audit Intelligence Platform</p>
  </div>
  <form method="POST" action="/login">
    <div class="field">
      <label>用户名</label>
      <input type="text" name="username" autocomplete="username" required autofocus placeholder="请输入用户名">
    </div>
    <div class="field">
      <label>密码</label>
      <input type="password" name="password" autocomplete="current-password" required placeholder="请输入密码">
    </div>
    <button type="submit" class="btn">登 录</button>
    <div class="error" id="err"></div>
  </form>
</div>
<script>
const params = new URLSearchParams(location.search);
if(params.get('e')) document.getElementById('err').textContent = '用户名或密码错误';
</script>
</body>
</html>`;

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');

  // ---- 登录/登出 ----
  if (u.pathname === '/login' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(LOGIN_HTML);
  }
  if (u.pathname === '/login' && req.method === 'POST') {
    let body = '';
    req.on('data', d => { body += d; if (body.length > 1e4) req.destroy(); });
    req.on('end', () => {
      const params = new URLSearchParams(body);
      const username = params.get('username') || '';
      const password = params.get('password') || '';
      if (username === AUTH_USER && password === AUTH_PASS) {
        res.writeHead(302, {
          'Set-Cookie': 'auth=' + authToken(username, password) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200',
          'Location': '/'
        });
      } else {
        res.writeHead(302, { 'Location': '/login?e=1' });
      }
      return res.end();
    });
    return;
  }
  if (u.pathname === '/logout') {
    res.writeHead(302, {
      'Set-Cookie': 'auth=; Path=/; HttpOnly; Max-Age=0',
      'Location': '/login'
    });
    return res.end();
  }

  // ---- 认证检查 ----
  if (!isAuthenticated(req)) {
    res.writeHead(302, { 'Location': '/login' });
    return res.end();
  }

  // ---- 上传（对话附件）----
  if (u.pathname === '/api/upload' && req.method === 'POST') {
    let name = 'file';
    try { name = decodeURIComponent(u.searchParams.get('name') || 'file'); } catch (e) {}
    const chunks = []; let total = 0; let aborted = false;
    req.on('data', d => {
      if (aborted) return;
      total += d.length;
      if (total > 8 * 1048576) {
        aborted = true;
        chunks.length = 0;
        try { sendJSON(res, 413, { error: '附件超过 8MB 上限' }); } catch (e) { /* ignore */ }
        req.destroy();
        return;
      }
      chunks.push(d);
    });
    req.on('end', () => {
      if (aborted) return;
      (async () => {
        try {
          const { meta, buf } = saveUpload(name, Buffer.concat(chunks));
          await extractForChat(meta, buf);
          return sendJSON(res, 200, { ok: true, id: meta.id, name: meta.name, kind: meta.kind, size: meta.size,
            note: meta.kind === '文本已解析' ? '内容将随下一条消息进入模型上下文'
              : (meta.note || null) });
        } catch (e) { return sendJSON(res, 500, { error: String(e.message) }); }
      })();
    });
    return;
  }

  // ---- 工具注册表 ----
  // ---- 三层架构视图 ----
  // ---- 智能体编排：组件库（含参数契约）----
  // ---- 可视化工作流：校验 ----
  if (u.pathname === '/api/workflow/validate' && req.method === 'POST') {
    (async () => {
      try {
        const body = JSON.parse(await readBody(req, 2e6));
        const a = loadArchitecture() || { components: [] };
        const allowed = (a.components || []).map(c => c.id);
        const r = graphCompile.validateGraph(body, allowed);
        return sendJSON(res, 200, { ok: r.ok, errors: r.errors });
      } catch (e) { return sendJSON(res, 400, { ok: false, errors: [String(e.message || e)] }); }
    })();
    return;
  }

  // ---- 可视化工作流：运行 ----
  if (u.pathname === '/api/workflow/run' && req.method === 'POST') {
    (async () => {
      try {
        const body = JSON.parse(await readBody(req, 4e6));
        const graph = body.graph;
        const query = String(body.query || '');
        const a = loadArchitecture() || { components: [] };
        const allowed = (a.components || []).map(c => c.id);
        const v = graphCompile.validateGraph(graph, allowed);
        if (!v.ok) return sendJSON(res, 400, { error: v.errors.join('；'), errors: v.errors });

        const byId = new Map(graph.nodes.map(n => [n.id, n]));
        const outMap = new Map();
        for (const e of graph.edges || []) {
          const [fid, fport] = String(e.from).split(':');
          const [tid] = String(e.to).split(':');
          if (!outMap.has(fid)) outMap.set(fid, []);
          outMap.get(fid).push({ port: fport || 'out', to: tid });
        }

        const pf = body.platform ? getPlatform(body.platform) : null;
        const allowedCats = pf && pf.kbCategories && pf.kbCategories !== '*' ? pf.kbCategories : null;
        const ctx = {
          query, platform: pf, files: [], allowedCategories: allowedCats,
          params: {}, callLLM: null, trace: [],
          vars: { 'sys.query': query, 'sys.platform': pf ? pf.id : 'general' },
        };

        const steps = [];
        const path = [];
        let cur = graph.nodes.find(n => n.type === 'start');
        const guard = new Set();
        let llmPrompt = null;

        while (cur && !guard.has(cur.id)) {
          guard.add(cur.id);
          path.push(cur.type === 'component' ? cur.component : cur.type);

          if (cur.type === 'component') {
            /* 参数中的 {{变量}} 在执行前解析 */
            const rawParams = cur.params || {};
            const resolvedParams = {};
            for (const [k, v] of Object.entries(rawParams)) {
              resolvedParams[k] = typeof v === 'string'
                ? graphCompile.resolveVars(v, ctx.vars) : v;
            }
            ctx.params = resolvedParams;
            const r = await scenarioRunner.runComponent(cur.component, ctx);
            steps.push({
              id: cur.component,
              label: componentLabel(cur.component),
              status: r.status, output: r.output, ms: r.ms,
              needs: r.needs || [],
            });
            ctx._last = r;
            /* 写入变量表：节点 id、组件 id、通用 out */
            const keyBase = cur.id;
            ctx.vars[keyBase + '.out'] = r.output;
            ctx.vars[keyBase + '.status'] = r.status;
            ctx.vars[cur.component + '.out'] = r.output;
            ctx.vars[cur.component + '.status'] = r.status;
            if (r.data && typeof r.data === 'object') {
              for (const [dk, dv] of Object.entries(r.data)) {
                ctx.vars[keyBase + '.' + dk] = dv;
                ctx.vars[cur.component + '.' + dk] = dv;
              }
              if (r.data.hits) ctx.vars['kb.count'] = r.data.hits.length;
            }
            ctx.vars.out = r.output;
          } else if (cur.type === 'llm') {
            llmPrompt = cur.params || {};
            steps.push({
              id: cur.id, label: '🧠 大模型推理', status: 'done',
              output: '模型：' + (llmPrompt.model || 'fast'), ms: 0, needs: [],
            });
          } else if (cur.type === 'condition') {
            const ok = graphCompile.evalCondition(cur, { query, vars: ctx.vars });
            steps.push({
              id: cur.id, label: '◇ 条件分支', status: 'done',
              output: `判定 → ${ok ? '是' : '否'}`, ms: 0, needs: [],
            });
            ctx.vars[cur.id + '.result'] = ok;
            const outs = outMap.get(cur.id) || [];
            const want = ok ? 'true' : 'false';
            let pick = outs.find(o => o.port === want);
            if (!pick && outs.length === 1) pick = outs[0];
            if (!pick) { cur = null; break; }
            cur = byId.get(pick.to);
            continue;
          } else if (cur.type === 'output') {
            steps.push({ id: cur.id, label: '⏹ 输出', status: 'done', output: '流程结束', ms: 0, needs: [] });
            break;
          }

          const outs = outMap.get(cur.id) || [];
          cur = outs.length ? byId.get(outs[0].to) : null;
        }

        /* 组装提示词，调模型 */
        let text = '';
        if (LLM_KEY) {
          let system = SYSTEM_PROMPT;
          if (pf) system = '你是「' + pf.name + '」的审计智能助手。' + (pf.systemAddon || '');
          if (llmPrompt && llmPrompt.prompt) system += '\n\n' + llmPrompt.prompt;
          system += '\n\n【工作流执行结果（已按图实际运行）】\n'
            + steps.map((s, i) => `${i + 1}. ${s.label} → ${s.status}：${s.output}`).join('\n')
            + '\n\n要求：基于上述真实执行结果作答；缺材料时明确说明需要补充什么；不要编造具体数值。';

          const kbStep = steps.find(s => s.id === 'c.kb');
          try {
            const r2 = await fetch(LLM_BASE.replace(/\/$/, '') + '/v1/messages', {
              method: 'POST',
              headers: { 'x-api-key': LLM_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
              body: JSON.stringify({
                model: LLM_MODELS[(llmPrompt && llmPrompt.model) || 'fast'] || LLM_MODELS.fast,
                max_tokens: 8192, system,
                messages: [{ role: 'user', content: query || '请说明工作流执行情况' }],
              }),
              signal: AbortSignal.timeout(300000),
            });
            const dj = await r2.json().catch(() => ({}));
            if (r2.ok) text = (dj.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
            else text = '（模型调用失败：' + ((dj.error && dj.error.message) || r2.status) + '）';
          } catch (e) { text = '（模型调用异常：' + e.message + '）'; }
        } else {
          text = '未配置大模型密钥，仅返回组件执行结果。';
        }

        const pending = steps.flatMap(s => s.needs || []);
        return sendJSON(res, 200, {
          ok: true, steps, path, text,
          pending: [...new Set(pending)],
        });
      } catch (e) {
        return sendJSON(res, 500, { error: String(e.message || e) });
      }
    })();
    return;
  }

  // ---- 工作流 CRUD ----
  if (u.pathname === '/api/workflows' && req.method === 'GET') {
    const id = u.searchParams.get('id');
    if (id) {
      const w = workflows.get(id);
      return sendJSON(res, w ? 200 : 404, w ? { ok: true, workflow: w } : { error: 'not found' });
    }
    return sendJSON(res, 200, { ok: true, workflows: workflows.list() });
  }
  if (u.pathname === '/api/workflows' && (req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE')) {
    (async () => {
      try {
        if (req.method === 'DELETE') {
          const ok = workflows.remove(u.searchParams.get('id') || '');
          return sendJSON(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'not found' });
        }
        const body = JSON.parse(await readBody(req, 4e6));
        if (body.action === 'duplicate') {
          const w = workflows.duplicate(body.id);
          return sendJSON(res, w ? 200 : 404, w ? { ok: true, workflow: w } : { error: 'not found' });
        }
        if (req.method === 'PUT' || body.id) {
          const w = workflows.update(body.id, body);
          return sendJSON(res, w ? 200 : 404, w ? { ok: true, workflow: w } : { error: 'not found' });
        }
        const w = workflows.create(body);
        return sendJSON(res, 200, { ok: true, workflow: w });
      } catch (e) { return sendJSON(res, 400, { error: String(e.message || e) }); }
    })();
    return;
  }

  if (u.pathname === '/api/builder/components' && req.method === 'GET') {
    const a = loadArchitecture() || { components: [], scenarios: [] };
    const params = loadComponentParams();
    const impl = Object.keys(scenarioRunner.IMPL);
    const usage = new Map();
    for (const s of a.scenarios || []) {
      for (const cid of s.components || []) {
        if (!usage.has(cid)) usage.set(cid, []);
        usage.get(cid).push(s.name);
      }
    }
    return sendJSON(res, 200, {
      ok: true,
      components: (a.components || []).map(c => ({
        ...c,
        executable: impl.includes(c.id),
        params: params[c.id] || [],
        usedInScenarios: usage.get(c.id) || [],
      })),
      groups: [...new Set((a.components || []).map(c => c.group))],
    });
  }

  // ---- 自定义智能体 CRUD ----


  if (u.pathname === '/api/architecture' && req.method === 'GET') {
    const arch = loadArchitecture();
    if (!arch) return sendJSON(res, 500, { error: 'architecture.json 缺失或格式错误' });
    const platList = loadPlatforms();
    const compById = new Map((arch.components || []).map(c => [c.id, c]));
    const scenById = new Map((arch.scenarios || []).map(s => [s.id, s]));

    /* 每个组件被哪些场景使用 */
    const compUsage = new Map();
    for (const s of arch.scenarios || []) {
      for (const cid of s.components || []) {
        if (!compUsage.has(cid)) compUsage.set(cid, []);
        compUsage.get(cid).push({ id: s.id, name: s.name, app: s.app });
      }
    }

    const byApp = {};
    for (const p of platList) byApp[p.id] = { app: p, scenarios: [] };
    for (const s of arch.scenarios || []) {
      if (!byApp[s.app]) byApp[s.app] = { app: null, scenarios: [] };
      byApp[s.app].scenarios.push({
        ...s,
        componentDetail: (s.components || []).map(cid => compById.get(cid)).filter(Boolean),
      });
    }

    return sendJSON(res, 200, {
      ok: true,
      title: arch.title,
      layers: arch.layers,
      components: (arch.components || []).map(c => ({
        ...c, usedBy: compUsage.get(c.id) || [],
      })),
      scenarios: arch.scenarios,
      phases: arch.phases || [],
      apps: Object.entries(byApp).map(([id, v]) => ({
        id,
        name: v.app ? v.app.name : id,
        icon: v.app ? v.app.icon : '📦',
        accent: v.app ? v.app.accent2 : '#2d5aa0',
        tagline: v.app ? v.app.tagline : '',
        scenarioCount: v.scenarios.length,
        scenarios: v.scenarios,
      })),
      stats: {
        apps: platList.length,
        scenarios: (arch.scenarios || []).length,
        components: (arch.components || []).length,
        avgComponentsPerScenario: +(
          (arch.scenarios || []).reduce((n, s) => n + (s.components || []).length, 0)
          / Math.max(1, (arch.scenarios || []).length)
        ).toFixed(1),
      },
    });
  }

  if (u.pathname === '/api/platforms' && req.method === 'GET') {
    const list = loadPlatforms();
    return sendJSON(res, 200, {
      ok: true,
      platforms: list.map(p => ({
        id: p.id, name: p.name, short: p.short, icon: p.icon,
        accent: p.accent, accent2: p.accent2,
        tagline: p.tagline, description: p.description, focus: p.focus || [],
        toolCount: p.tools === '*' ? null : (p.tools || []).length,
        kbCategories: p.kbCategories,
      })),
    });
  }

  if (u.pathname === '/api/tools' && req.method === 'GET') {
    try {
      const base = JSON.parse(fs.readFileSync(toolsFile, 'utf8'));
      const pf = u.searchParams.get('platform');
      if (pf && pf !== 'general') {
        const own = agentsFor(pf);
        const categories = [{ id: 'domain', name: '本领域专属工具' }].concat(base.categories || []);
        return sendJSON(res, 200, {
          ...base,
          categories: [{ id: pf, name: '本领域专属' }].concat(base.categories || []),
          tools: own.map(t => ({ ...t, category: pf })).concat(base.tools || []),
          platform: pf,
          platformOnly: own.length,
        });
      }
      return sendJSON(res, 200, base);
    }
    catch (e) { return sendJSON(res, 500, { error: String(e.message) }); }
  }
  if (u.pathname === '/api/tools' && (req.method === 'PUT' || req.method === 'POST')) {
    let body = '';
    req.on('data', d => { body += d; if (body.length > 2e6) req.destroy(); });
    req.on('end', () => {
      try {
        const data = JSON.parse(body);
        if (!Array.isArray(data.tools) || !Array.isArray(data.categories))
          return sendJSON(res, 400, { error: 'schema: need {categories:[],tools:[]}' });
        for (const t of data.tools) {
          if (!t.id || !t.name || typeof t.reply !== 'string')
            return sendJSON(res, 400, { error: 'invalid tool entry', tool: t && t.id });
        }
        if (fs.existsSync(toolsFile)) fs.copyFileSync(toolsFile, toolsFile + '.bak');
        fs.writeFileSync(toolsFile, JSON.stringify(data, null, 2), 'utf8');
        return sendJSON(res, 200, { ok: true, count: data.tools.length });
      } catch (e) { return sendJSON(res, 400, { error: String(e.message) }); }
    });
    return;
  }

  // ---- 对话 ----
  if (u.pathname === '/api/chat' && req.method === 'POST') { handleChat(req, res); return; }

  // ---- 知识库 ----
  if (u.pathname === '/api/kb' && req.method === 'GET') {
    const idx = kb.loadIndex();
    const scopeQ = u.searchParams.get('scope') || '';
    const industryQ = u.searchParams.get('industry') || '';
    const pfId = u.searchParams.get('platform') || '';
    const pf = pfId ? getPlatform(pfId) : null;
    const industry = industryQ || (pf && pf.id !== 'general' ? pf.id : '');

    const scopeOk = scopeQ && scopeQ !== 'all'
      ? kb.scopeFilter({ scopes: [scopeQ], industry })
      : null;

    let docs = idx.docs.slice().sort((a, b) => b.at - a.at);
    if (scopeOk) docs = docs.filter(scopeOk);
    if (pf) docs = docs.filter(d => platformAllows(pf, d.category || '未分类'));

    return sendJSON(res, 200, {
      ok: true,
      scope: scopeQ || 'all',
      industry: industry || null,
      stats: {
        docs: docs.length,
        indexed: docs.filter(d => d.state === 'ok').length,
        chunks: docs.reduce((n, d) => n + (d.chunkCount || 0), 0),
        chars: docs.reduce((n, d) => n + (d.chars || 0), 0),
        categories: [...new Set(docs.map(d => d.category))],
      },
      byScope: kb.statsByScope({ industry }),
      platform: pf ? { id: pf.id, name: pf.name, kbCategories: pf.kbCategories } : null,
      scopes: kb.SCOPES,
      docs,
    });
  }
  if (u.pathname === '/api/kb/search' && req.method === 'GET') {
    const q = u.searchParams.get('q') || '';
    const topK = Number(u.searchParams.get('topK') || 8);
    const scopeQ = u.searchParams.get('scope') || '';
    const industryQ = u.searchParams.get('industry') || '';
    const pfId = u.searchParams.get('platform') || '';
    const industry = industryQ || (pfId && pfId !== 'general' ? pfId : '');
    if (!q.trim()) return sendJSON(res, 400, { error: 'q required' });
    const opt = { topK, industry };
    if (scopeQ && scopeQ !== 'all') opt.scopes = [scopeQ];
    else opt.scopes = ['personal', 'public', 'industry'];
    const r = kb.search(q, opt);
    return sendJSON(res, 200, { ok: true, query: q, tokens: r.tokens, hits: r.hits });
  }
  if (u.pathname === '/api/kb/upload' && req.method === 'POST') {
    const name = u.searchParams.get('name') || 'file';
    const category = u.searchParams.get('category') || '未分类';
    const tags = String(u.searchParams.get('tags') || '').split(/[,，\s]+/).filter(Boolean);
    const title = u.searchParams.get('title') || '';
    const scope = u.searchParams.get('scope') || 'public';
    const industry = u.searchParams.get('industry') || '';
    const chunks = []; let total = 0; let aborted = false;
    req.on('data', d => {
      if (aborted) return;
      total += d.length;
      if (total > 20 * 1048576) {
        aborted = true;
        chunks.length = 0;
        try { sendJSON(res, 413, { error: '文件超过 20MB 上限，请拆分后再上传' }); } catch (e) { /* ignore */ }
        req.destroy();
        return;
      }
      chunks.push(d);
    });
    req.on('end', () => {
      if (aborted) return;
      (async () => {
        try {
          if (!chunks.length) return sendJSON(res, 400, { error: 'empty body' });
          const rec = await kb.addDocument(decodeURIComponent(name), Buffer.concat(chunks), { category, tags, title, scope, industry });
          return sendJSON(res, 200, { ok: true, doc: rec });
        } catch (e) { return sendJSON(res, 500, { error: String(e.message) }); }
      })();
    });
    return;
  }
  if (u.pathname === '/api/kb' && req.method === 'DELETE') {
    const id = u.searchParams.get('id') || '';
    const ok = kb.deleteDocument(id);
    return sendJSON(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'not found' });
  }

  // ---- Wiki 页面 ----
  if (u.pathname === '/api/wiki' && req.method === 'GET') {
    const pfw = u.searchParams.get('platform') ? getPlatform(u.searchParams.get('platform')) : null;
    const pages = wiki.listPages().filter(p => !pfw || platformAllows(pfw, p.category || '未分类'));
    const back = wiki.buildBacklinks(pages);
    const q = (u.searchParams.get('q') || '').trim().toLowerCase();
    const cat = u.searchParams.get('category') || '';
    let list = pages.map(p => ({
      slug: p.slug, title: p.title, tags: p.tags, category: p.category,
      createdAt: p.createdAt, updatedAt: p.updatedAt, version: p.version,
      length: (p.markdown || '').length,
      excerpt: String(p.markdown || '').replace(/[#>*`\-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120),
      backlinks: (back.get(p.slug) || []).length,
      docId: p.docId || null,
    }));
    if (q) list = list.filter(p => (p.title + ' ' + (p.tags || []).join(' ') + ' ' + p.excerpt).toLowerCase().includes(q));
    if (cat) list = list.filter(p => p.category === cat);
    const categories = [...new Set(pages.map(p => p.category))];
    return sendJSON(res, 200, { ok: true, count: list.length, pages: list, categories });
  }

  if (u.pathname === '/api/wiki/page' && req.method === 'GET') {
    const slug = u.searchParams.get('slug') || '';
    const page = wiki.readPage(slug);
    if (!page) return sendJSON(res, 404, { error: 'page not found' });
    const pages = wiki.listPages();
    const back = wiki.buildBacklinks(pages);
    const byTitle = new Map(pages.map(p => [p.title, p]));
    const bySlug = new Map(pages.map(p => [p.slug, p]));
    /* 出链：区分已存在 / 未创建（红链） */
    const links = wiki.extractLinks(page.markdown).map(t => {
      const dest = byTitle.get(t) || bySlug.get(wiki.slugify(t));
      return { title: t, slug: dest ? dest.slug : null, exists: Boolean(dest) };
    });
    return sendJSON(res, 200, {
      ok: true, page,
      backlinks: back.get(page.slug) || [],
      links,
      revisions: wiki.listRevisions(page.slug).length,
      categories: [...new Set(pages.map(p => p.category))],
    });
  }

  if (u.pathname === '/api/wiki/page' && req.method === 'POST') {
    (async () => {
      try {
        const body = JSON.parse(await readBody(req, 4e6));
        const action = body.action || 'create';
        if (action === 'delete') {
          const ok = wiki.deletePage(body.slug || '');
          if (ok) { try { kb.unindexWikiPage(body.slug); } catch (e) { /* ignore */ } }
          return sendJSON(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'page not found' });
        }
        if (action === 'update') {
          const page = wiki.updatePage(body.slug || '', {
            title: body.title, markdown: body.markdown, tags: body.tags,
            category: body.category, author: body.author, note: body.note,
          });
          if (!page) return sendJSON(res, 404, { error: 'page not found' });
          /* 同步到检索索引（wiki 页面也能被对话 RAG 召回） */
          try { kb.indexWikiPage(page); } catch (e) { console.error('wiki index failed:', e.message); }
          return sendJSON(res, 200, { ok: true, page });
        }
        if (action === 'import') {
          const id = body.docId || '';
          const idx = kb.loadIndex();
          const doc = idx.docs.find(d => d.id === id);
          if (!doc) return sendJSON(res, 404, { error: 'document not found' });
          const chunks = (idx.chunks[id] || []).map(c => c.text).join('\n\n');
          const page = wiki.importFromDocument({ ...doc, kindLabel: doc.state === 'ok' ? '已解析' : (doc.note || '未解析') }, chunks);
          return sendJSON(res, 200, { ok: true, page });
        }
        const page = wiki.createPage({
          title: body.title, markdown: body.markdown, tags: body.tags,
          category: body.category, author: body.author, docId: body.docId,
        });
        try { kb.indexWikiPage(page); } catch (e) { console.error('wiki index failed:', e.message); }
        return sendJSON(res, 200, { ok: true, page });
      } catch (e) {
        const msg = String(e.message || e);
        return sendJSON(res, msg.includes('已存在') || msg.includes('冲突') ? 409 : 400, { error: msg });
      }
    })();
    return;
  }

  if (u.pathname === '/api/wiki/revisions' && req.method === 'GET') {
    const slug = u.searchParams.get('slug') || '';
    const page = wiki.readPage(slug);
    if (!page) return sendJSON(res, 404, { error: 'page not found' });
    const files = wiki.listRevisions(slug);
    const out = files.map(f => {
      try {
        const rev = JSON.parse(fs.readFileSync(path.join(wiki.REV_DIR, slug, f), 'utf8'));
        return { file: f, savedAt: rev.savedAt, version: rev.version, author: rev.author, note: rev.note, length: (rev.markdown || '').length };
      } catch (e) { return { file: f }; }
    });
    return sendJSON(res, 200, { ok: true, slug, current: page.version, revisions: out });
  }

  // ---- Wiki 关系图谱数据 ----
  if (u.pathname === '/api/wiki/graph' && req.method === 'GET') {
    const pfg = u.searchParams.get('platform') ? getPlatform(u.searchParams.get('platform')) : null;
    const pages = wiki.listPages().filter(p => !pfg || platformAllows(pfg, p.category || '未分类'));
    const back = wiki.buildBacklinks(pages);
    const byTitle = new Map(pages.map(p => [p.title, p]));
    const bySlug = new Map(pages.map(p => [p.slug, p]));
    const catCount = {};
    for (const p of pages) catCount[p.category || '未分类'] = (catCount[p.category || '未分类'] || 0) + 1;

    const nodes = pages.map(p => {
      const links = wiki.extractLinks(p.markdown);
      return {
        id: p.slug,
        title: p.title,
        category: p.category || '未分类',
        tags: p.tags || [],
        chars: (p.markdown || '').length,
        version: p.version || 1,
        backlinks: (back.get(p.slug) || []).length,
        outlinks: links.length,
        updatedAt: p.updatedAt,
        createdAt: p.createdAt,
      };
    });

    /* 渐进揭示顺序：按创建时间，同时间按标题 */
    const order = [...nodes]
      .sort((a, b) => {
        const ta = Date.parse(a.createdAt || 0) || 0;
        const tb = Date.parse(b.createdAt || 0) || 0;
        return ta - tb || String(a.title).localeCompare(String(b.title));
      })
      .map(n => n.id);
    nodes.forEach(n => { n.order = order.indexOf(n.id); });


    const edges = [];
    const seen = new Set();
    for (const p of pages) {
      for (const t of wiki.extractLinks(p.markdown)) {
        const dest = byTitle.get(t) || bySlug.get(wiki.slugify(t));
        if (!dest) {
          /* 红链也画出来，标记为悬空目标 */
          const id = 'missing:' + t;
          const key = p.slug + '->' + id;
          if (!seen.has(key)) {
            seen.add(key);
            edges.push({ source: p.slug, target: id, kind: 'missing' });
          }
          continue;
        }
        if (dest.slug === p.slug) continue;
        const key = p.slug + '->' + dest.slug;
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({ source: p.slug, target: dest.slug, kind: 'link' });
      }
    }

    /* 悬空目标补成节点（灰色虚线） */
    const missing = [...new Set(edges.filter(e => e.kind === 'missing').map(e => e.target))];
    for (const m of missing) {
      nodes.push({
        id: m,
        title: m.replace(/^missing:/, ''),
        category: '__missing__',
        tags: [],
        chars: 0,
        version: 0,
        backlinks: edges.filter(e => e.target === m).length,
        outlinks: 0,
        missing: true,
      });
    }

    /* 可选：结构分析（社区/中心度/桥接），?analyze=1 时计算，避免大图常态开销 */
    let analysis = null;
    if (u.searchParams.get('analyze') === '1') {
      try { analysis = graphAnalysis.analyze(nodes, edges); }
      catch (e) { console.error('graph analysis failed:', e.message); analysis = { error: e.message }; }
    }

    return sendJSON(res, 200, {
      ok: true,
      nodes,
      edges,
      categories: Object.entries(catCount).map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count),
      tagStats: (() => {
        const m = new Map();
        for (const n of nodes) for (const tg of (n.tags || [])) m.set(tg, (m.get(tg) || 0) + 1);
        return [...m.entries()].map(([name, count]) => ({ name, count }))
          .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
      })(),
      order,
      stats: {
        pages: pages.length,
        links: edges.filter(e => e.kind === 'link').length,
        missing: missing.length,
        isolated: nodes.filter(n => !n.missing && n.backlinks === 0 && n.outlinks === 0).length,
        tags: new Set(nodes.flatMap(n => n.tags || [])).size,
      },
      analysis,
    });
  }

  /* 补链：把 [[目标页]] 真正写进孤立页正文（孤立页找链建议的一键落地） */
  if (u.pathname === '/api/wiki/link' && req.method === 'POST') {
    (async () => {
      try {
        const body = JSON.parse(await readBody(req, 1e6));
        const slug = String(body.slug || '');
        const targetSlug = String(body.target || '');
        const page = wiki.readPage(slug);
        if (!page) return sendJSON(res, 404, { error: '页面不存在：' + slug });
        const dest = wiki.readPage(targetSlug);
        if (!dest) return sendJSON(res, 404, { error: '目标页不存在：' + targetSlug });
        if (dest.slug === page.slug) return sendJSON(res, 400, { error: '不能链接到自己' });

        const already = wiki.extractLinks(page.markdown)
          .some(t => t === dest.title || wiki.slugify(t) === dest.slug);
        if (already) return sendJSON(res, 409, { error: '已存在指向「' + dest.title + '」的链接' });

        const bullet = '- ' + (body.sentence ? String(body.sentence).trim() + ' ' : '') + '[[' + dest.title + ']]';
        let md = String(page.markdown || '');
        /* 优先复用页面已有的关系小节（关联 / 相关条目 / 参见），都没有才新建 */
        const m = md.match(/^#{2,3}\s*(关联|相关条目|参见|延伸阅读)\s*$/m);
        if (m) {
          const start = m.index + m[0].length;
          const rest = md.slice(start);
          const next = rest.search(/^#{2,3}\s/m);
          const head = rest.slice(0, next === -1 ? rest.length : next).replace(/\s+$/, '');
          const tail = next === -1 ? '' : rest.slice(next);
          md = md.slice(0, start) + head + '\n' + bullet + '\n\n' + tail;
        } else {
          md = md.replace(/\s+$/, '') + '\n\n## 关联\n\n' + bullet + '\n';
        }

        const updated = wiki.updatePage(page.slug, {
          markdown: md,
          author: body.author || '图谱补链',
          note: '补链：→ ' + dest.title,
        });
        try { kb.indexWikiPage(updated); } catch (e) { console.error('wiki index failed:', e.message); }

        /* 可选回链：目标页也加一条指回来 */
        let rev = null;
        if (body.bidirectional) {
          const back = wiki.readPage(dest.slug);
          const backHas = wiki.extractLinks(back.markdown)
            .some(t => t === page.title || wiki.slugify(t) === page.slug);
          if (!backHas) {
            const bMark = '- [[' + page.title + ']]';
            let bmd = String(back.markdown || '');
            const bm = bmd.match(/^#{2,3}\s*(关联|相关条目|参见|延伸阅读)\s*$/m);
            if (bm) {
              const s2 = bm.index + bm[0].length;
              const r2 = bmd.slice(s2);
              const n2 = r2.search(/^#{2,3}\s/m);
              const h2 = r2.slice(0, n2 === -1 ? r2.length : n2).replace(/\s+$/, '');
              const t2 = n2 === -1 ? '' : r2.slice(n2);
              bmd = bmd.slice(0, s2) + h2 + '\n' + bMark + '\n\n' + t2;
            } else {
              bmd = bmd.replace(/\s+$/, '') + '\n\n## 关联\n\n' + bMark + '\n';
            }
            rev = wiki.updatePage(back.slug, {
              markdown: bmd, author: '图谱补链', note: '回链：→ ' + page.title,
            });
            try { kb.indexWikiPage(rev); } catch (e) { /* ignore */ }
          }
        }

        return sendJSON(res, 200, {
          ok: true,
          page: { slug: updated.slug, title: updated.title, version: updated.version },
          target: { slug: dest.slug, title: dest.title },
          backlink: rev ? { slug: rev.slug, version: rev.version } : null,
        });
      } catch (e) {
        return sendJSON(res, 400, { error: String(e.message || e) });
      }
    })();
    return;
  }

  if (u.pathname === '/api/wiki/vault/scan' && req.method === 'GET') {
    const p = u.searchParams.get('path') || '';
    if (!p) return sendJSON(res, 400, { error: '缺少 path 参数' });
    try {
      const scan = wiki.scanVault(p, { useFolderAsCategory: u.searchParams.get('flat') !== '1' });
      return sendJSON(res, 200, {
        ok: true, root: scan.root, scanned: scan.scanned, count: scan.count,
        errors: scan.errors,
        items: scan.items.map(it => ({
          title: it.title, file: it.file, folder: it.folder, category: it.category,
          tags: it.tags, chars: it.chars, exists: it.exists,
          preview: String(it.markdown).replace(/\s+/g, ' ').slice(0, 150),
        })),
      });
    } catch (e) { return sendJSON(res, 400, { error: String(e.message || e) }); }
  }

  if (u.pathname === '/api/wiki/vault/import' && req.method === 'POST') {
    (async () => {
      try {
        const body = JSON.parse(await readBody(req, 1e6));
        if (!body.path) return sendJSON(res, 400, { error: '缺少 path 参数' });
        const r = wiki.importVault(body.path, {
          mode: body.mode || 'update',
          useFolderAsCategory: body.flat !== true,
        });
        /* 导入后重建检索索引 */
        let indexed = 0;
        for (const p of wiki.listPages()) {
          try { kb.indexWikiPage(p); indexed++; } catch (e) { /* ignore */ }
        }
        return sendJSON(res, 200, {
          ok: true,
          created: r.created, updated: r.updated, skipped: r.skipped, failed: r.failed,
          scan: r.scan, indexed,
        });
      } catch (e) { return sendJSON(res, 400, { error: String(e.message || e) }); }
    })();
    return;
  }

  if (u.pathname === '/api/wiki/revision' && req.method === 'GET') {
    const slug = u.searchParams.get('slug') || '';
    const file = u.searchParams.get('file') || '';
    if (!/[\w\-:.]+/.test(file)) return sendJSON(res, 400, { error: 'bad file' });
    try {
      const rev = JSON.parse(fs.readFileSync(path.join(wiki.REV_DIR, slug, file), 'utf8'));
      return sendJSON(res, 200, { ok: true, revision: rev });
    } catch (e) { return sendJSON(res, 404, { error: 'revision not found' }); }
  }

  // ---- 静态文件 ----
  let p = decodeURIComponent(u.pathname);
  if (p === '/') p = '/index.html';
  const fp = path.resolve(root, '.' + p);
  if (!fp.startsWith(root) || !fs.existsSync(fp) || !fs.statSync(fp).isFile()) {
    res.writeHead(404); return res.end('not found');
  }
  const headers = { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' };
  if (path.extname(fp) === '.html') {
    headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
    headers['Pragma'] = 'no-cache';
    headers['Expires'] = '0';
  }
  res.writeHead(200, headers);
  fs.createReadStream(fp).pipe(res);
}).listen(PORT, () => {
  console.log('');
  console.log('  审计智能平台已启动');
  console.log('  访问地址: http://127.0.0.1:' + PORT);
  console.log('  停止服务: Ctrl+C');
  console.log('');
}).on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error('');
    console.error('  [启动失败] 端口 ' + PORT + ' 已被占用');
    console.error('');
    console.error('  可能已有一个实例在运行。处理办法：');
    console.error('    1. 先试着打开 http://127.0.0.1:' + PORT);
    console.error('    2. 查出并结束占用进程: netstat -ano | findstr :' + PORT);
    console.error('       taskkill /PID <PID> /F');
    console.error('    3. 或换个端口: set PORT=8778 && node server.js');
    console.error('');
    process.exit(1);
  }
  console.error('[启动失败]', e.message);
  process.exit(1);
});