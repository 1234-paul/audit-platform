/* 工作流存储：可视化节点图（nodes/edges）的持久化 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIR = path.join(__dirname, 'workflows');
if (!fs.existsSync(DIR)) fs.mkdirSync(DIR, { recursive: true });

function nowISO() { return new Date().toISOString(); }
function fileOf(id) {
  if (!/^wf_[a-z0-9]{6,32}$/i.test(String(id))) throw new Error('非法 workflow id');
  return path.join(DIR, id + '.json');
}

function list() {
  let files = [];
  try { files = fs.readdirSync(DIR).filter(f => f.endsWith('.json')); } catch (e) { return []; }
  const out = [];
  for (const f of files) {
    try {
      const w = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
      out.push({
        id: w.id, name: w.name, icon: w.icon || '🔀',
        platform: w.platform || 'general',
        nodes: (w.graph?.nodes || []).length,
        edges: (w.graph?.edges || []).length,
        components: (w.graph?.nodes || []).filter(n => n.type === 'component').length,
        updatedAt: w.updatedAt || w.createdAt,
        createdAt: w.createdAt,
      });
    } catch (e) { /* skip */ }
  }
  return out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

function get(id) {
  try { return JSON.parse(fs.readFileSync(fileOf(id), 'utf8')); }
  catch (e) { return null; }
}

function create(data) {
  const name = String(data.name || '').trim() || '未命名工作流';
  if (!data.graph || !Array.isArray(data.graph.nodes)) throw new Error('缺少 graph.nodes');
  const id = 'wf_' + crypto.randomBytes(6).toString('hex');
  const w = {
    id, name,
    icon: data.icon || '🔀',
    platform: data.platform || 'general',
    description: String(data.description || ''),
    graph: data.graph,
    createdAt: nowISO(), updatedAt: nowISO(), version: 1,
  };
  fs.writeFileSync(fileOf(id), JSON.stringify(w, null, 2), 'utf8');
  return w;
}

function update(id, data) {
  const cur = get(id);
  if (!cur) return null;
  const next = {
    ...cur,
    name: data.name != null ? String(data.name).trim() || cur.name : cur.name,
    icon: data.icon || cur.icon,
    platform: data.platform || cur.platform,
    description: data.description != null ? String(data.description) : cur.description,
    graph: data.graph && Array.isArray(data.graph.nodes) ? data.graph : cur.graph,
    updatedAt: nowISO(),
    version: (cur.version || 1) + 1,
  };
  fs.writeFileSync(fileOf(id), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function remove(id) {
  const w = get(id);
  if (!w) return false;
  fs.unlinkSync(fileOf(id));
  return true;
}

function duplicate(id) {
  const w = get(id);
  if (!w) return null;
  return create({
    name: w.name + ' 副本',
    icon: w.icon,
    platform: w.platform,
    description: w.description,
    graph: JSON.parse(JSON.stringify(w.graph)),
  });
}

module.exports = { list, get, create, update, remove, duplicate, DIR };