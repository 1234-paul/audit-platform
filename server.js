const http = require('http'), fs = require('fs'), path = require('path');
const root = path.resolve('C:/Users/HUAWEI/.openclaw/workspace/audit_platform');
const toolsFile = path.join(root, 'tools.json');

const MIME = { '.html': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.js': 'text/javascript; charset=utf-8' };

function sendJSON(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

http.createServer((req, res) => {
  // ---- API: 工具注册表读写 ----
  if (req.url === '/api/tools' && req.method === 'GET') {
    try { return sendJSON(res, 200, JSON.parse(fs.readFileSync(toolsFile, 'utf8'))); }
    catch (e) { return sendJSON(res, 500, { error: String(e.message) }); }
  }
  if (req.url === '/api/tools' && (req.method === 'PUT' || req.method === 'POST')) {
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

  // ---- 静态文件 ----
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  p = path.resolve(root, '.' + p);
  if (!p.startsWith(root) || !fs.existsSync(p) || !fs.statSync(p).isFile()) {
    res.writeHead(404); return res.end('not found');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
}).listen(8777, () => console.log('up on 8777'));
