/* 组件运行时：把 architecture.json 的组件做成可执行单元
   每个组件实现 run(ctx) → { status, output, needs, evidence }
   ctx: { query, platform, files, kbHits, data, trace }
   设计原则：有数据则计算，无数据则产出作业指引与所需字段，绝不编造数据 */
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
let kb = null;
try { kb = require('./kb'); } catch (e) { /* 允许缺失 */ }

function arch() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'architecture.json'), 'utf8')); }
  catch (e) { return { components: [], scenarios: [] }; }
}

/* ---------- 组件实现表 ---------- */
const IMPL = {};

/* 数据接入：接收已上传文件，产出数据集清单 */
IMPL['c.collect'] = async (ctx) => {
  const files = (ctx.files || []).map(f => ({
    name: f.name, kind: f.kind || '未知', size: f.size || 0,
    parsed: Boolean(f.text && String(f.text).trim()),
  }));
  return {
    status: files.length ? 'done' : 'ready',
    output: files.length
      ? `已接入 ${files.length} 份材料：${files.map(f => f.name).join('、')}`
      : '等待数据：可上传账套、合同台账、银行流水、业务系统导出表',
    needs: files.length ? [] : ['合同/账套文件', '或直接粘贴表格数据'],
    data: { files },
  };
};

/* 文档解析 */
IMPL['c.parse'] = async (ctx) => {
  const parsed = (ctx.files || []).filter(f => f.text && String(f.text).trim());
  const failed = (ctx.files || []).filter(f => !(f.text && String(f.text).trim()));
  return {
    status: parsed.length ? 'done' : (ctx.files && ctx.files.length ? 'warn' : 'ready'),
    output: parsed.length
      ? `${parsed.length} 份完成文本提取，共 ${parsed.reduce((n, f) => n + String(f.text).length, 0)} 字`
      : '暂无可解析文档',
    needs: failed.length ? failed.map(f => `需转换：${f.name}`) : [],
    data: { parsedCount: parsed.length, failedCount: failed.length },
  };
};

/* 数据治理：给出字段标准化要求 */
IMPL['c.clean'] = async (ctx) => ({
  status: 'ready',
  output: '标准化审计中间表：统一供应商名称（去后缀）、合同金额（数值型）、日期（YYYY-MM-DD）',
  needs: ['供应商名称', '合同编号', '合同金额', '签订日期', '采购方式'],
  data: { schema: ['供应商名称', '合同编号', '合同金额', '签订日期', '采购方式'] },
});

/* 数据查询：按场景输出可执行筛查规则 */
IMPL['c.query'] = async (ctx) => {
  const rules = ctx.scenario?.rules || [];
  const p = ctx.params || {};
  return {
    status: 'ready',
    output: rules.length
      ? `已准备 ${rules.length} 条筛查规则：${rules.map(r => r.name).join('、')}`
      : `筛查参数：门槛 ${Number(p.threshold || 4000000).toLocaleString()} 元 · 窗口 ${p.windowDays || 90} 天 · 最少 ${p.minCount || 2} 笔 · 分组 ${p.groupBy || '采购人,供应商'}`,
    needs: [],
    data: { rules, params: p },
  };
};

/* 统计分析 */
IMPL['c.stat'] = async (ctx) => ({
  status: 'ready',
  output: '统计口径：金额分布、时间聚集度、阈值触及率、同主体频次',
  needs: [],
  data: { metrics: ['金额分布', '时间聚集度', '阈值触及率', '同主体频次'] },
});

/* 关联分析 */
IMPL['c.graph'] = async (ctx) => ({
  status: 'ready',
  output: '关联维度：供应商↔股东↔法定代表人↔地址↔联系方式，识别隐性关联',
  needs: ['供应商名称', '统一社会信用代码'],
  data: { dims: ['股东', '法定代表人', '地址', '联系方式'] },
});

/* 规则引擎：把用户输入映射到场景 */
IMPL['c.rule'] = async (ctx) => ({
  status: 'done',
  output: `命中场景：${ctx.scenario?.name || '未指定'}`,
  needs: [],
  data: { matched: ctx.scenario?.id || null },
});

/* 知识检索：真实调用 kb */
IMPL['c.kb'] = async (ctx) => {
  const q = ctx.query || '';
  if (!kb || !q.trim()) {
    return { status: 'ready', output: '未检索（无查询词）', needs: [], data: { hits: [] } };
  }
  const p = ctx.params || {};
  let allowed = ctx.allowedCategories || null;
  if (p.categories && String(p.categories).trim()) {
    allowed = String(p.categories).split(/[,，\s]+/).filter(Boolean);
  }
  const wantK = Math.max(1, Math.min(20, Number(p.topK) || 5));
  const ctxOr = kb.buildContext(q, { topK: Math.max(12, wantK * 3), maxChars: 20000 });
  let hits = (ctxOr.hits || []);
  if (allowed) hits = hits.filter(h => allowed.includes(h.category || '未分类'));
  hits = hits.slice(0, wantK);
  return {
    status: hits.length ? 'done' : 'warn',
    output: hits.length
      ? `检索到 ${hits.length} 条依据：${hits.map(h => h.title).join('、')}`
      : '知识库中未找到直接依据',
    needs: hits.length ? [] : ['可向知识库补充该领域法规/模型'],
    data: { hits },
    evidence: hits.map(h => ({ title: h.title, chunk: h.chunk, category: h.category })),
  };
};

/* 大模型推理：由调用方注入（避免循环依赖） */
IMPL['c.llm'] = async (ctx) => {
  if (typeof ctx.callLLM !== 'function') {
    return { status: 'ready', output: '推理组件待接入', needs: [], data: {} };
  }
  const r = await ctx.callLLM(ctx);
  return { status: r.ok ? 'done' : 'fail', output: r.text || r.error || '', needs: [], data: { model: r.model } };
};

/* 文书生成 */
IMPL['c.doc'] = async (ctx) => {
  const outs = ctx.scenario?.outputs || [];
  return {
    status: 'ready',
    output: outs.length ? `可生成：${outs.join('、')}` : '可生成审计报告章节',
    needs: [],
    data: { outputs: outs },
  };
};

/* 工作台（跨切面，不单独执行） */
IMPL['c.work'] = async () => ({ status: 'skip', output: '工作台已就绪', needs: [], data: {} });
IMPL['c.scope'] = async () => ({ status: 'skip', output: '平台范围已限定', needs: [], data: {} });
IMPL['c.wiki'] = async () => ({ status: 'skip', output: '知识组织已就绪', needs: [], data: {} });

/* ---------- 编排执行 ---------- */
async function runScenario({ scenario, platform, query, files, allowedCategories, callLLM, onStep, params }) {
  const ctx = {
    scenario, platform, query,
    files: files || [],
    allowedCategories: allowedCategories || null,
    params: params || {},
    callLLM,
    trace: [],
  };

  const steps = [];
  const chain = (scenario && scenario.components) || [];

  for (const cid of chain) {
    const fn = IMPL[cid];
    const t0 = Date.now();
    let rec;
    if (!fn) {
      rec = { status: 'error', output: `组件未实现：${cid}`, needs: [], data: {} };
    } else {
      try { rec = await fn(ctx); }
      catch (e) { rec = { status: 'fail', output: String(e.message || e), needs: [], data: {} }; }
    }
    const step = {
      id: cid,
      ms: Date.now() - t0,
      ...rec,
    };
    steps.push(step);
    if (onStep) onStep(step);
  }

  return { steps, context: ctx };
}

/* 执行单个组件（供工作流引擎逐步调用） */
async function runComponent(cid, ctx) {
  const fn = IMPL[cid];
  if (!fn) return { status: 'error', output: '组件未实现：' + cid, needs: [], data: {} };
  const t0 = Date.now();
  let rec;
  try { rec = await fn(ctx); }
  catch (e) { rec = { status: 'fail', output: String(e.message || e), needs: [], data: {} }; }
  return { id: cid, ms: Date.now() - t0, ...rec };
}

module.exports = { runScenario, runComponent, IMPL, arch };