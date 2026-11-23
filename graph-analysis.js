'use strict';
/*
 * graph-analysis.js — 知识图谱结构分析（无第三方依赖）
 *
 * 输入：nodes [{id,title,category,tags,missing}]、edges [{source,target,kind}]
 * 输出：社区划分（Louvain 式：局部移动 + 贪心合并）、模块度、度/中介中心度、割点、桥接点
 */

/* ---------- 邻接表 ---------- */
function buildGraph(nodes, edges) {
  const ids = nodes.filter(n => !n.missing).map(n => n.id);
  const set = new Set(ids);
  const adj = new Map(ids.map(id => [id, new Map()]));
  for (const e of edges) {
    if (e.kind === 'missing') continue;
    if (e.source === e.target) continue;
    if (!set.has(e.source) || !set.has(e.target)) continue;
    const a = adj.get(e.source), b = adj.get(e.target);
    a.set(e.target, (a.get(e.target) || 0) + 1);
    b.set(e.source, (b.get(e.source) || 0) + 1);
  }
  return { ids, adj };
}

function degrees(ids, adj) {
  const k = new Map();
  let m = 0;
  for (const id of ids) {
    let d = 0;
    for (const w of adj.get(id).values()) d += w;
    k.set(id, d);
    m += d;
  }
  return { k, m: m / 2 }; /* m = 边权总和（每条边一次） */
}

/* ---------- 模块度 ---------- */
function modularity(ids, adj, comm, m) {
  if (!m) return 0;
  const inner = new Map(), tot = new Map();
  for (const id of ids) {
    const c = comm.get(id);
    const d = [...adj.get(id).values()].reduce((a, b) => a + b, 0);
    tot.set(c, (tot.get(c) || 0) + d);
    let w = 0;
    for (const [nb, wt] of adj.get(id)) if (comm.get(nb) === c) w += wt;
    inner.set(c, (inner.get(c) || 0) + w / 2);
  }
  let q = 0;
  for (const c of tot.keys()) {
    q += (inner.get(c) || 0) / m - Math.pow((tot.get(c) || 0) / (2 * m), 2);
  }
  return q;
}

/* ---------- 阶段一：局部移动 ---------- */
function localMoving(ids, adj, comm, m) {
  const k = new Map(ids.map(id => [id, [...adj.get(id).values()].reduce((a, b) => a + b, 0)]));
  const tot = new Map();
  for (const id of ids) tot.set(comm.get(id), (tot.get(comm.get(id)) || 0) + k.get(id));

  let moved = true, pass = 0;
  while (moved && pass < 30) {
    moved = false; pass++;
    for (const id of ids) {
      const own = comm.get(id);
      const links = new Map();
      for (const [nb, w] of adj.get(id)) {
        const c = comm.get(nb);
        links.set(c, (links.get(c) || 0) + w);
      }
      const ki = k.get(id);
      let bestC = own;
      /* 自身社区的得分按“移除后”计算（权重 = 与自身的内部连接） */
      let bestGain = (links.get(own) || 0) - (tot.get(own) - ki) * ki / (2 * m);
      for (const [c, w] of links) {
        if (c === own) continue;
        const gain = w - (tot.get(c) || 0) * ki / (2 * m);
        if (gain > bestGain + 1e-12) { bestGain = gain; bestC = c; }
      }
      if (bestC !== own) {
        comm.set(id, bestC);
        tot.set(own, (tot.get(own) || 0) - ki);
        tot.set(bestC, (tot.get(bestC) || 0) + ki);
        moved = true;
      }
    }
  }
  return comm;
}

/* ---------- 阶段二：贪心合并（ΔQ = w_AB/m - d_A*d_B/(2m²)） ---------- */
function greedyMerge(ids, adj, comm, m) {
  if (!m) return comm;
  for (let round = 0; round < ids.length; round++) {
    const tot = new Map(), between = new Map();
    for (const id of ids) {
      const c = comm.get(id);
      const d = [...adj.get(id).values()].reduce((a, b) => a + b, 0);
      tot.set(c, (tot.get(c) || 0) + d);
      for (const [nb, w] of adj.get(id)) {
        const nc = comm.get(nb);
        if (nc === c) continue;
        const key = c < nc ? c + '\u0000' + nc : nc + '\u0000' + c;
        between.set(key, (between.get(key) || 0) + w);
      }
    }
    let bestKey = null, bestDQ = 0;
    for (const [key, w] of between) {
      const [a, b] = key.split('\u0000');
      const dq = w / m - (tot.get(a) * tot.get(b)) / (2 * m * m);
      if (dq > bestDQ + 1e-12) { bestDQ = dq; bestKey = key; }
    }
    if (!bestKey) break;
    const [a, b] = bestKey.split('\u0000');
    const target = a < b ? a : b, from = a < b ? b : a;
    for (const id of ids) if (comm.get(id) === from) comm.set(id, target);
  }
  return comm;
}

function detectCommunities(ids, adj) {
  const { k: _k, m } = degrees(ids, adj);
  let comm = new Map(ids.map(id => [id, id]));
  let q = -Infinity;
  for (let round = 0; round < 4; round++) {
    localMoving(ids, adj, comm, m);
    greedyMerge(ids, adj, comm, m);
    const q2 = modularity(ids, adj, comm, m);
    if (q2 <= q + 1e-9) break;
    q = q2;
  }
  /* 重编号为 c0,c1,... 按规模排序 */
  const groups = new Map();
  for (const id of ids) {
    const c = comm.get(id);
    if (!groups.has(c)) groups.set(c, []);
    groups.get(c).push(id);
  }
  const ordered = [...groups.values()].sort((a, b) => b.length - a.length || String(a[0]).localeCompare(String(b[0])));
  const out = new Map();
  ordered.forEach((g, i) => g.forEach(id => out.set(id, 'c' + i)));
  return { comm: out, modularity: modularity(ids, adj, out, m), groups: ordered };
}

/* ---------- 中介中心度（Brandes，无权） ---------- */
function betweenness(ids, adj) {
  const CB = new Map(ids.map(id => [id, 0]));
  for (const s of ids) {
    const S = [], P = new Map(), sigma = new Map(), d = new Map();
    for (const v of ids) { P.set(v, []); sigma.set(v, 0); d.set(v, -1); }
    sigma.set(s, 1); d.set(s, 0);
    const Q = [s];
    while (Q.length) {
      const v = Q.shift();
      S.push(v);
      for (const [w] of adj.get(v)) {
        if (d.get(w) < 0) { d.set(w, d.get(v) + 1); Q.push(w); }
        if (d.get(w) === d.get(v) + 1) { sigma.set(w, sigma.get(w) + sigma.get(v)); P.get(w).push(v); }
      }
    }
    const delta = new Map(ids.map(id => [id, 0]));
    while (S.length) {
      const w = S.pop();
      for (const v of P.get(w)) {
        if (sigma.get(w)) delta.set(v, delta.get(v) + (sigma.get(v) / sigma.get(w)) * (1 + delta.get(w)));
      }
      if (w !== s) CB.set(w, CB.get(w) + delta.get(w));
    }
  }
  /* 无向图：每条最短路被数了两次 */
  for (const id of ids) CB.set(id, CB.get(id) / 2);
  return CB;
}

/* ---------- 割点（Tarjan） ---------- */
function articulationPoints(ids, adj) {
  const disc = new Map(), low = new Map(), ap = new Set();
  let timer = 0, root = null;
  const dfs = (u, parent) => {
    disc.set(u, timer); low.set(u, timer); timer++;
    let children = 0;
    for (const [v] of adj.get(u)) {
      if (!disc.has(v)) {
        children++;
        dfs(v, u);
        low.set(u, Math.min(low.get(u), low.get(v)));
        if (parent !== null && low.get(v) >= disc.get(u)) ap.add(u);
      } else if (v !== parent) {
        low.set(u, Math.min(low.get(u), disc.get(v)));
      }
    }
    if (parent === null && children > 1) ap.add(u);
  };
  for (const id of ids) if (!disc.has(id)) { root = id; dfs(id, null); }
  return ap;
}

/* ---------- 连通分量 ---------- */
function components(ids, adj) {
  const seen = new Set();
  const comps = [];
  for (const start of ids) {
    if (seen.has(start)) continue;
    const stack = [start], grp = [];
    seen.add(start);
    while (stack.length) {
      const v = stack.pop();
      grp.push(v);
      for (const [nb] of adj.get(v)) if (!seen.has(nb)) { seen.add(nb); stack.push(nb); }
    }
    comps.push(grp);
  }
  comps.sort((a, b) => b.length - a.length);
  return comps;
}

/* ---------- 主入口 ---------- */
function analyze(nodes, edges) {
  const { ids, adj } = buildGraph(nodes, edges);
  const byId = new Map(nodes.map(n => [n.id, n]));
  if (!ids.length) return { communities: [], nodeMetrics: {}, stats: { nodes: 0, edges: 0, modularity: 0 } };

  const { comm, modularity: Q, groups } = detectCommunities(ids, adj);
  const comps = components(ids, adj);
  const CB = betweenness(ids, adj);
  const AP = articulationPoints(ids, adj);
  const { k, m } = degrees(ids, adj);

  const degArr = ids.map(id => k.get(id)).sort((a, b) => a - b);
  const meanDeg = degArr.reduce((a, b) => a + b, 0) / (degArr.length || 1);
  const stdDeg = Math.sqrt(degArr.reduce((a, b) => a + (b - meanDeg) ** 2, 0) / (degArr.length || 1));
  const hubFloor = Math.max(3, meanDeg + stdDeg);

  const cbArr = ids.map(id => CB.get(id)).sort((a, b) => a - b);
  const cbP90 = cbArr[Math.max(0, Math.floor(cbArr.length * 0.9) - 1)] || 0;

  /* 邻域跨社区 = 桥接特征 */
  const nodeMetrics = {};
  for (const id of ids) {
    const c = comm.get(id);
    const nbrComms = new Set();
    for (const [nb] of adj.get(id)) nbrComms.add(comm.get(nb));
    const cb = CB.get(id);
    nodeMetrics[id] = {
      community: c,
      degree: k.get(id),
      betweenness: Math.round(cb * 1000) / 1000,
      hub: k.get(id) >= hubFloor,
      bridge: nbrComms.size >= 2 || AP.has(id),
      articulation: AP.has(id),
      crossCommunities: nbrComms.size,
    };
  }

  /* 社区元信息 */
  const nodeOf = grp => grp.map(id => byId.get(id)).filter(Boolean);
  const communities = groups.map((grp, i) => {
    const ns = nodeOf(grp);
    const tagCount = new Map(), catCount = new Map();
    for (const n of ns) {
      for (const t of (n.tags || [])) tagCount.set(t, (tagCount.get(t) || 0) + 1);
      const c = n.category || '未分类';
      catCount.set(c, (catCount.get(c) || 0) + 1);
    }
    const topTags = [...tagCount.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3);
    const topCats = [...catCount.entries()].sort((a, b) => b[1] - a[1]);
    /* 标签若被多数成员共享才作为簇名，否则退到主导分类 */
    const dominantTags = topTags.filter(t => t[1] >= Math.max(2, ns.length * 0.3));
    let label;
    if (dominantTags.length) label = dominantTags.slice(0, 2).map(t => t[0]).join(' · ');
    else if (topCats[0]) label = topCats[0][0];
    else label = '簇 ' + (i + 1);

    /* 内聚度：社区内实际边 / 最大可能边 */
    let internal = 0;
    const member = new Set(grp);
    for (const id of grp) for (const [nb] of adj.get(id)) if (member.has(nb)) internal += 1;
    internal /= 2;
    const possible = grp.length > 1 ? grp.length * (grp.length - 1) / 2 : 0;
    const isolated = grp.filter(id => k.get(id) === 0).length;

    return {
      id: 'c' + i,
      label,
      size: grp.length,
      members: grp,
      topTags: topTags.map(([name, count]) => ({ name, count })),
      categories: topCats.map(([name, count]) => ({ name, count })),
      internalEdges: internal,
      density: possible ? Math.round((internal / possible) * 1000) / 1000 : 0,
      isolated,
      allIsolated: isolated === grp.length,
    };
  });

  const orphans = ids.filter(id => k.get(id) === 0)
    .map(id => ({ id, title: byId.get(id)?.title || id }));

  /* 孤立页的“该连向谁”建议：按标签重叠度找最匹配的社区与成员 */
  const nonOrphan = new Set(ids.filter(id => k.get(id) > 0));
  for (const o of orphans) {
    const otags = new Set(byId.get(o.id)?.tags || []);
    let best = null;
    for (const id of nonOrphan) {
      const nt = byId.get(id)?.tags || [];
      const shared = nt.filter(t => otags.has(t));
      if (!shared.length) continue;
      const score = shared.reduce((s, t) => {
        const df = ids.filter(x => (byId.get(x)?.tags || []).includes(t)).length;
        return s + 1 / Math.max(1, df); /* 越少见的共享标签权重越高 */
      }, 0);
      if (!best || score > best.score) best = { id, score, shared };
    }
    if (best) {
      o.suggest = {
        id: best.id,
        title: byId.get(best.id)?.title || best.id,
        community: comm.get(best.id),
        shared: best.shared,
        score: Math.round(best.score * 100) / 100,
        kind: 'tag',
      };
    } else {
      /* 无共享标签：退到全图最大枢纽，先把孤立页接进主网 */
      const top = [...nonOrphan].sort((a, b) => k.get(b) - k.get(a))[0];
      if (top) {
        o.suggest = {
          id: top,
          title: byId.get(top)?.title || top,
          community: comm.get(top),
          shared: [],
          score: 0,
          kind: 'hub',
        };
      }
    }
  }

  const hubs = ids.filter(id => nodeMetrics[id].hub).sort((a, b) => k.get(b) - k.get(a)).slice(0, 5)
    .map(id => ({ id, title: byId.get(id)?.title || id, degree: k.get(id) }));
  const bridges = ids.filter(id => nodeMetrics[id].bridge).sort((a, b) => CB.get(b) - CB.get(a))
    .map(id => ({
      id, title: byId.get(id)?.title || id,
      betweenness: nodeMetrics[id].betweenness,
      communities: nodeMetrics[id].crossCommunities,
      articulation: nodeMetrics[id].articulation,
    }));

  return {
    communities,
    nodeMetrics,
    hubs,
    bridges,
    orphans,
    components: comps.map((g, i) => ({ id: 'g' + i, size: g.length, members: g })),
    stats: {
      nodes: ids.length,
      edges: m,
      modularity: Math.round(Q * 1000) / 1000,
      communities: communities.length,
      largest: communities[0] ? communities[0].size : 0,
      hubs: hubs.length,
      bridges: bridges.length,
      orphans: orphans.length,
      components: comps.length,
      largestComponent: comps[0] ? comps[0].length : 0,
      articulations: AP.size,
      meanDegree: Math.round(meanDeg * 100) / 100,
      hubThreshold: Math.round(hubFloor * 100) / 100,
      betweennessP90: Math.round(cbP90 * 1000) / 1000,
    },
  };
}

module.exports = { analyze, buildGraph, betweenness, articulationPoints, detectCommunities, modularity, components };