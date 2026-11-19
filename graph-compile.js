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
  if (ends.length !== 1) errors.push(`必须有且仅有 1 个「输出」节点（当前 ${ends.length} 个）`);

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
    if (!seen.has(ends[0].id)) errors.push('「开始」到「输出」之间没有连通路径');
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

/* 执行期求值 condition */
function evalCondition(node, ctx) {
  const p = node.params || {};
  const mode = p.mode || 'contains';
  const q = String(ctx.query || '');
  const value = String(p.value || '').trim();
  if (mode === 'always') return p.result !== 'false';
  if (!value) return true;
  if (mode === 'contains') return q.includes(value);
  if (mode === 'notContains') return !q.includes(value);
  if (mode === 'regex') {
    try { return new RegExp(value, 'i').test(q); } catch (e) { return false; }
  }
  return true;
}

module.exports = { validateGraph, compileGraph, evalCondition, NODE_KINDS, portKey };