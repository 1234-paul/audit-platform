/* 自定义智能体编排存储：用户自建的 Agent（组件链路 + 参数 + 提示词） */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIR = path.join(__dirname, 'custom-agents');
if (!fs.existsSync(DIR)) fs.mkdirSync(DIR, { recursive: true });

function nowISO() { return new Date().toISOString(); }

function fileOf(id) {
  if (!/^[a-z0-9_-]{4,64}$/i.test(String(id))) throw new Error('非法的 agent id');
  return path.join(DIR, id + '.json');
}

function list() {
  let files = [];
  try { files = fs.readdirSync(DIR).filter(f => f.endsWith('.json')); } catch (e) { return []; }
  const out = [];
  for (const f of files) {
    try {
      const a = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
      out.push({
        id: a.id, name: a.name, icon: a.icon || '🤖',
        platform: a.platform || 'general',
        goal: a.goal || '',
        steps: (a.steps || []).length,
        enabled: a.enabled !== false,
        builtin: Boolean(a.builtin),
        updatedAt: a.updatedAt || a.createdAt,
        createdAt: a.createdAt,
        chain: (a.steps || []).map(s => s.component),
      });
    } catch (e) { /* 跳过损坏文件 */ }
  }
  return out.sort((x, y) => String(y.updatedAt).localeCompare(String(x.updatedAt)));
}

function get(id) {
  try { return JSON.parse(fs.readFileSync(fileOf(id), 'utf8')); }
  catch (e) { return null; }
}

function validate(steps) {
  if (!Array.isArray(steps) || !steps.length) throw new Error('至少需要一个组件');
  if (steps.length > 12) throw new Error('组件数不能超过 12 个');
  const seen = new Set();
  for (const s of steps) {
    if (!s || !s.component) throw new Error('每个步骤必须有 component');
    if (!/^c\.[a-z]+$/i.test(s.component)) throw new Error('非法组件 id: ' + s.component);
    if (seen.has(s.component)) throw new Error('组件重复：' + s.component + '（同一链路内请勿重复）');
    seen.add(s.component);
    if (s.params && typeof s.params !== 'object') throw new Error('params 必须是对象');
  }
  return true;
}

function create(data) {
  const name = String(data.name || '').trim();
  if (!name) throw new Error('请填写智能体名称');
  if (name.length > 40) throw new Error('名称不能超过 40 字');
  validate(data.steps);

  const id = 'ag_' + crypto.randomBytes(6).toString('hex');
  const agent = {
    id, name,
    icon: data.icon || '🤖',
    platform: data.platform || 'general',
    goal: String(data.goal || '').trim(),
    systemPrompt: String(data.systemPrompt || '').trim(),
    steps: data.steps.map((s, i) => ({
      order: i,
      component: s.component,
      params: s.params || {},
      note: String(s.note || '').trim(),
    })),
    enabled: data.enabled !== false,
    builtin: false,
    createdAt: nowISO(),
    updatedAt: nowISO(),
    version: 1,
  };
  fs.writeFileSync(fileOf(id), JSON.stringify(agent, null, 2), 'utf8');
  return agent;
}

function update(id, data) {
  const cur = get(id);
  if (!cur) return null;
  if (data.steps) validate(data.steps);
  const next = {
    ...cur,
    name: data.name != null ? String(data.name).trim() || cur.name : cur.name,
    icon: data.icon || cur.icon,
    platform: data.platform || cur.platform,
    goal: data.goal != null ? String(data.goal).trim() : cur.goal,
    systemPrompt: data.systemPrompt != null ? String(data.systemPrompt).trim() : cur.systemPrompt,
    steps: data.steps
      ? data.steps.map((s, i) => ({ order: i, component: s.component, params: s.params || {}, note: String(s.note || '').trim() }))
      : cur.steps,
    enabled: data.enabled != null ? Boolean(data.enabled) : cur.enabled,
    updatedAt: nowISO(),
    version: (cur.version || 1) + 1,
  };
  fs.writeFileSync(fileOf(id), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function remove(id) {
  const a = get(id);
  if (!a) return false;
  if (a.builtin) throw new Error('内置智能体不可删除，可复制后修改');
  fs.unlinkSync(fileOf(id));
  return true;
}

function duplicate(id) {
  const a = get(id);
  if (!a) return null;
  return create({
    name: a.name + ' 副本',
    icon: a.icon,
    platform: a.platform,
    goal: a.goal,
    systemPrompt: a.systemPrompt,
    steps: a.steps,
    enabled: true,
  });
}

module.exports = { list, get, create, update, remove, duplicate, validate, DIR };