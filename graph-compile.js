/* 图编译器：把可视化节点图（nodes/edges）编译成可执行的线性链路
   支持：start → component/llm/condition → … → end
   condition 按 label 走 true/false 分支（执行期求值） */

const NODE_KINDS = {
  start: { inputs: 0, outputs: 1 },
  component: { inputs: 1, outputs: 1 },
  llm: { inputs: 1, outputs: 1 },
  condition: { inputs: 1, outputs: 2 },
  output: { inputs: 1, outputs: 0 },
};

/* 变量引用解析：支持 {{node.field}} 与 {{field}} */
const VAR_RE = /\{\{\s*([\w.\u4e00-\u9fa5-]+)\s*\}\}/g;

function resolveVars(text, vars) {
  if (typeof text !== 'string') return text;
  return text.replace(VAR_RE, (m, key) => {
    const v = vars[key];
    if (v === undefined) {
      /* 尝试只用末段匹配（{{c.query.out}} 里 field 名也可能唯一） */
      const tail = key.split('.').pop();
      return vars[tail] !== undefined ? String(vars[tail]) : m;
    }
    return Array.isArray(v) || typeof v === 'object' ? JSON.stringify(v) : String(v);
  });
}

/* 提取文本中的变量名 */
function extractVarNames(text) {
  const out = new Set();
  if (typeof text !== 'string') return [];
  let m;
  VAR_RE.lastIndex = 0;
  while ((m = VAR_RE.exec(text)) !== null) out.add(m[1]);
  return [...out];
}

function portKey(nodeId, kind, idx) { return nodeId + ':' + kind + (idx || 0); }

function validateGraph(graph, allowedComponents) {
  const errors = [];
  if (!graph || !Array.isArray(graph.nodes) || !graph.nodes.length) {
    errors.push('画布为空：至少需要 1 个节点');
    return { ok: false, errors };
  }
  const ids = new Set();
  for (const n of graph.nodes) {
    if (!n.id) { errors.push('节点缺少 id'); continue; }
    if (ids.has(n.id)) errors.push('节点 id 重复：' + n.id);
    ids.add(n.id);
    if (!NODE_KINDS[n.type]) errors.push(`节点 ${n.id} 类型非法：${n.type}`);
    if (n.type === 'component') {
      if (!n.component) errors.push(`组件节点 ${n.id} 未选择组件`);
      else if (allowedComponents && !allowedComponents.includes(n.component)) {
        errors.push(`节点 ${n.id} 使用了未知组件 ${n.component}`);
      }
    }
    if (n.type === 'llm' && !n.params) n.params = {};
  }
  const starts = graph.nodes.filter(n => n.type === 'start');
  if (starts.length !== 1) errors.push(`必须有且仅有 1 个「开始」节点（当前 ${starts.length} 个）`);
  const ends = graph.nodes.filter(n => n.type === 'output');
  /* 与 Dify 一致：允许多个输出节点（不同分支各自收尾） */
  if (ends.length < 1) errors.push('至少需要 1 个「输出」节点');

  const edges = Array.isArray(graph.edges) ? graph.edges : [];
  for (const e of edges) {
    const [fid] = String(e.from || '').split(':');
    const [tid] = String(e.to || '').split(':');
    if (!ids.has(fid) || !ids.has(tid)) errors.push('连线指向不存在的节点：' + e.from + ' → ' + e.to);
  }

  /* 环检测（拓扑排序） */
  if (!errors.length) {
    const indeg = new Map(graph.nodes.map(n => [n.id, 0]));
    const adj = new Map(graph.nodes.map(n => [n.id, []]));
    for (const e of edges) {
      const [fid] = String(e.from).split(':');
      const [tid] = String(e.to).split(':');
      if (!adj.has(fid) || !indeg.has(tid)) continue;
      adj.get(fid).push(tid);
      indeg.set(tid, indeg.get(tid) + 1);
    }
    const q = [...indeg.entries()].filter(([, d]) => d === 0).map(([id]) => id);
    let seen = 0;
    while (q.length) {
      const cur = q.shift(); seen++;
      for (const nx of adj.get(cur) || []) {
        indeg.set(nx, indeg.get(nx) - 1);
        if (indeg.get(nx) === 0) q.push(nx);
      }
    }
    if (seen !== graph.nodes.length) errors.push('图中存在环路，无法执行');
  }

  /* 连通性：从 start 走不到 output */
  if (!errors.length) {
    const st = starts[0];
    const adj = new Map(graph.nodes.map(n => [n.id, []]));
    for (const e of edges) {
      const [fid] = String(e.from).split(':');
      const [tid] = String(e.to).split(':');
      if (adj.has(fid)) adj.get(fid).push(tid);
    }
    const seen = new Set([st.id]);
    const stack = [st.id];
    while (stack.length) {
      const cur = stack.pop();
      for (const nx of adj.get(cur) || []) if (!seen.has(nx)) { seen.add(nx); stack.push(nx); }
    }
    const reachableEnd = ends.some(e => seen.has(e.id));
    if (!reachableEnd) errors.push('「开始」到任何「输出」节点都没有连通路径');
    const orphans = graph.nodes.filter(n => !seen.has(n.id));
    if (orphans.length && !errors.length) {
      errors.push('存在游离节点（未接入主链路）：' + orphans.map(n => n.id).join(', '));
    }
  }

  return { ok: errors.length === 0, errors };
}

/* 编译：线性化主路径。condition 节点记录分支出口，执行期再选 */
function compileGraph(graph) {
  const byId = new Map(graph.nodes.map(n => [n.id, n]));
  const out = new Map();   // nodeId -> [{port, to}]
  for (const e of graph.edges || []) {
    const [fid, fport] = String(e.from).split(':');
    const [tid] = String(e.to).split(':');
    if (!out.has(fid)) out.set(fid, []);
    out.get(fid).push({ port: fport || 'out0', to: tid });
  }

  const start = graph.nodes.find(n => n.type === 'start');
  const chain = [];
  const visited = new Set();
  let cur = start;

  while (cur && !visited.has(cur.id)) {
    visited.add(cur.id);
    if (cur.type !== 'start') chain.push({ node: cur });
    const edges = out.get(cur.id) || [];
    if (!edges.length) break;
    if (cur.type === 'condition') {
      /* 有两条出边：记录分支 */
      chain[chain.length - 1].branches = edges.map(e => ({ port: e.port, to: e.to }));
      break;   /* 分支体不预编译，执行期再走 */
    }
    const next = byId.get(edges[0].to);
    if (!next) break;
    cur = next;
  }
  return chain;
}

/* ---------- 条件求值（支持多条件 + AND/OR） ---------- */
function compareValue(actual, op, expected) {
  const a = actual === null || actual === undefined ? '' : actual;
  const e = expected === null || expected === undefined ? '' : expected;
  const as = typeof a === 'string' ? a : String(a);
  const es = typeof e === 'string' ? e : String(e);
  switch (op) {
    case 'contains': return as.includes(es);
    case 'notContains': return !as.includes(es);
    case 'startsWith': return as.startsWith(es);
    case 'endsWith': return as.endsWith(es);
    case 'is': return as === es;
    case 'isNot': return as !== es;
    case 'empty': return !as.trim();
    case 'notEmpty': return Boolean(as.trim());
    case 'gt': return Number(a) > Number(e);
    case 'lt': return Number(a) < Number(e);
    case 'gte': return Number(a) >= Number(e);
    case 'lte': return Number(a) <= Number(e);
    case 'regex':
      try { return new RegExp(es, 'i').test(as); } catch (err) { return false; }
    default: return false;
  }
}

/* 单条条件 */
function evalOne(cond, ctx) {
  if (!cond) return true;
  if (cond.mode === 'always') return cond.result !== 'false';
  const rawLeft = cond.left != null && cond.left !== '' ? cond.left : null;
  const scope = Object.assign({}, ctx.vars || {}, { 'sys.query': ctx.query });
  const left = rawLeft === null
    ? String(ctx.query || '')
    : (typeof rawLeft === 'string' ? resolveVars(rawLeft, scope) : String(rawLeft));
  const val = cond.value !== undefined ? cond.value : '';
  return compareValue(left, cond.op || cond.mode || 'contains', val);
}

/* 条件节点求值：{logic:'and'|'or', rules:[{left,op,value,enabled}]}
   兼容旧结构 {mode, value} */
function evalCondition(node, ctx) {
  const p = node.params || {};
  if (Array.isArray(p.rules) && p.rules.length) {
    const active = p.rules.filter(r => r && r.enabled !== false);
    if (!active.length) return true;
    const results = active.map(r => evalOne(r, ctx));
    return (p.logic === 'or') ? results.some(Boolean) : results.every(Boolean);
  }
  const mode = p.mode || 'contains';
  const q = String(ctx.query || '');
  const value = String(p.value || '').trim();
  if (mode === 'always') return p.result !== 'false';
  if (!value) return true;
  return compareValue(q, mode, value);
}

module.exports = { validateGraph, compileGraph, evalCondition, evalOne, compareValue,
  resolveVars, extractVarNames, NODE_KINDS, portKey };
