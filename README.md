# audit_platform

审计智能平台 · 单页应用 + 工具注册表

## 运行
```
npm install           # 首次：安装 xlsx / word-extractor / pdf-parse
node server.js        # 然后打开 http://127.0.0.1:8777/
```

## 结构
- `index.html` — 主界面（聊天 + 动态工具侧栏，读 `/api/tools`）
- `agent.html` — 单个 Agent 独立工作台（`/agent.html?id=<toolId>`）
- `tools.html` — 工具管理页（分类/搜索/启停/增删改，保存写回 tools.json）
- `kb.html` — **知识库管理页**（上传入库、切片索引、检索测试、删除）
- `wiki.html` — **Wiki 页**（Markdown 页面、双向链接、版本历史、分类目录）
- `wiki.js` — Wiki 存储层（页面/版本/链接解析，文件即数据库）
- `tools.json` — 工具注册表（22 工具 / 6 分类）
- `kb.js` — 知识库引擎（多格式文本提取 → 切片 → 倒排索引 → TF-IDF 检索）
- `server.js` — 静态服务 + API
- `assets/design.css` — **统一设计系统**（色阶、阴影、按钮/表单/卡片/聊天区质感，各页在自身样式之后加载覆盖）
- `assets/nav.js` — **统一导航**（各页顶栏共享同一套页签，当前页自动高亮；图谱/编排工作台用折叠菜单）

## 知识库（三层：个人 / 公共 / 行业，本地 RAG，无需外部向量服务）

文档带 `scope` 字段：

| scope | 名称 | 用途 | 召回规则 |
|---|---|---|---|
| `personal` | 个人知识库 | 个人笔记、草稿、临时材料 | 始终参与对话召回 |
| `public` | 公共知识库 | 法规制度、审计方案、报告模板等共享资料 | 始终参与对话召回 |
| `industry` | 行业知识库 | 金融/企业/社保等垂直领域知识，带 `industry` 标记 | 仅当当前平台/指定行业匹配时参与 |

默认对话检索范围 = 个人 + 公共 + 当前行业；通用平台无行业上下文时不召回行业库，避免跨行业串场。
旧索引自动迁移：无 `scope` 的历史文档归入 `public`。

| 接口 | 说明 |
|---|---|
| `GET /api/kb?scope=&industry=&platform=` | 文档列表 + 统计；`scope` 取 `personal/public/industry/all`，同时返回 `byScope` 三层计数 |
| `GET /api/kb/search?q=&topK=&scope=&industry=` | 关键词/句子检索，默认三层联合；返回命中片段、相关度与所属层级 |
| `POST /api/kb/upload?name=&category=&tags=&title=&scope=&industry=` | 上传入库（raw body，≤20MB），`scope` 缺省为 `public` |
| `DELETE /api/kb?id=` | 删除文档及原文件 |

- **支持直接解析入库**：
  - 纯文本：`.txt .md .csv .tsv .json .log .xml .html .yml .yaml`
  - Excel：`.xlsx .xls`（全部工作表，按行转为「表名 | 单元格 | …」文本）
  - Word：`.doc .docx`（正文 + 页眉页脚脚注）
  - PDF：`.pdf`（逐页提取文字层）
- **扫描版 PDF 无法解析**：图片型 PDF 没有文字层，会标记为「未索引」并提示需先 OCR
- 上传上限 20MB，超出返回 `413` 与明确提示
- 切片规则：≈700 字/片，重叠 80 字；中文按 2-gram+3-gram、英文按词切分
- **对话自动 RAG**：`POST /api/chat` 会用最后一条用户提问召回 topK 片段注入 system，响应体的 `kb` 字段返回引用来源，前端在气泡下方显示「📚 知识库引用」
- 关闭 RAG：请求体加 `useKB: false`

### 环境变量
- `DASHSCOPE_TOKEN_PLAN_KEY`（或 `ANTHROPIC_AUTH_TOKEN`）— 大模型密钥
- `AUDIT_LLM_BASE_URL` — 可选，默认 `https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic`

```powershell
$env:DASHSCOPE_TOKEN_PLAN_KEY="sk-..."
node server.js
```

> 2026-11-09 由会话残留记录重建（原目录丢失）。

## Wiki 模式

把知识库当维基来编：页面是 Markdown，用 `[[页面名]]` 互链。

| 接口 | 说明 |
|---|---|
| `GET /api/wiki?q=&category=` | 页面列表（含摘要、版本、反链数） |
| `GET /api/wiki/page?slug=` | 单页：正文 + 出链 + 反链 + 版本数 |
| `POST /api/wiki/page` | `action: create / update / delete / import` |
| `GET /api/wiki/revisions?slug=` | 历史版本列表 |
| `GET /api/wiki/revision?slug=&file=` | 单个历史版本内容（只读预览） |

- **双链**：`[[页面名]]` 自动解析；目标不存在时渲染为红链，点击直接新建
- **反链**：自动汇总「哪些页面引用了本页」，无需手动维护
- **版本**：每次保存留一份快照（每页保留最近 50 版），可查看回滚
- **分类/标签**：侧边栏按分类分组，标签显示在标题下方
- **进检索**：页面保存后自动重建切片索引，对话 RAG 能直接引用
- 存储：`kb/wiki/pages/<slug>.json` + `kb/wiki/revisions/<slug>/`，纯文件，可 git 管理
- Markdown 渲染器内置（不依赖 CDN），离线可用

### 一键补链（孤立页找链落地）

图谱页在「结构分析」卡里列出没有双链的孤立页，并为每个页面给出建议连向。
**点一下建议即真正落链**，不再是只跳到目标页。

- 后端 `POST /api/wiki/link`，body `{slug, target, sentence?, bidirectional?}`
- 优先复用页面已有的关系小节（`关联` / `相关条目` / `参见` / `延伸阅读`），都没有才新建 `## 关联`
- `bidirectional: true` 时目标页也补一条回链
- 已存在指向目标的链接返回 `409`，不重复写
- 写入后自动重建检索索引，对话 RAG 可立即召回；图谱边数、孤立页计数当场更新


## 可视化工作流编排（Coze/Dify 式）

**地址**：`/workflow.html`

真正的节点画布，而非表单式编排器。

### 界面

- 左侧节点面板：流程控制（开始/大模型/条件/输出）+ 13 个业务组件
- 中间无限画布：拖拽定位、贝塞尔连线、缩放平移、小地图
- 右侧属性面板：选中节点后编辑组件与参数
- 底端运行面板：执行轨迹 + 模型回答

### 操作

| 动作 | 方式 |
|---|---|
| 添加节点 | 从左侧拖入画布，或双击落在中心 |
| 连线 | 从输出端口拖到目标输入端口 |
| 删除连线 | 点击连线，或右键选「删除此连线」 |
| 移动节点 | 拖拽节点标题栏 |
| 缩放 | 滚轮（0.3x–2.4x） |
| 平移 | 拖拽空白处 |
| 复制节点 | 右键 → 复制 |
| 模板导入 | 顶栏「📋 从模板导入」，把 16 个预置场景转成可编辑图 |

### 节点类型

| 类型 | 说明 | 端口 |
|---|---|---|
| start | 流程入口，唯一 | 1 出 |
| component | 调用 13 个组件之一，可配参数 | 1 入 1 出 |
| llm | 大模型推理（可选角色提示词） | 1 入 1 出 |
| condition | 条件分支（包含/不包含/正则/总是） | 1 入 2 出（是/否） |
| output | 流程出口，唯一 | 1 入 |

### 校验（`graph-compile.js`）

- 有且仅有 1 个 start、1 个 output
- 无环（拓扑排序检测）
- 无游离节点（从 start 不可达）
- 组件 id 必须存在，连线端点必须存在
- start → output 必须连通

### 执行

`POST /api/workflow/run` 按图遍历：条件节点实时求值决定分支，组件按 `params` 执行，
结果汇总注入模型提示词。返回 `steps`（含状态/耗时/输出）与 `path`（实际走过的节点序列）。

### 接口

| 接口 | 说明 |
|---|---|
| `POST /api/workflow/validate` | 图校验，返回 `{ok, errors[]}` |
| `POST /api/workflow/run` | 执行图，body: `{graph, query, platform}` |
| `GET /api/workflows` | 列表；`?id=` 取单个 |
| `POST/PUT/DELETE /api/workflows` | 保存 / 更新 / 删除 |

## 智能体编排平台

用户可自主编排智能体：从组件库拖拽组件、配置参数、保存并试运行。

**地址**：`/builder.html`

### 界面

三栏：左侧组件库（13 个，按分组着色）、中间编排画布、右侧配置与实时预览。

### 操作

1. 从左侧点击 `+` 或拖拽组件进入链路
2. 拖拽已入链路组件可调整顺序，或点上/下移
3. 每个组件展开自己的参数（`component-params.json` 定义）
4. 右侧填写名称、图标、所属应用、目标、角色提示词
5. `保存` 落盘到 `custom-agents/<id>.json`，`试运行` 直接执行链路

### 校验规则

- 名称必填，≤ 40 字
- 至少 1 个组件，最多 12 个
- 同一链路内组件不可重复
- 组件 id 必须存在于 `architecture.json`

### 接口

| 接口 | 说明 |
|---|---|
| `GET /api/builder/components` | 组件库（含参数契约、可执行性、使用统计） |
| `GET /api/agents` | 智能体列表；`?id=` 取单个；`?platform=` 筛选 |
| `POST /api/agents` | 创建 |
| `PUT /api/agents` | 更新（body 带 id） |
| `DELETE /api/agents?id=` | 删除 |
| `POST /api/agents` `{action:"duplicate",id}` | 复制 |

### 执行

对话请求带 `agentId` 时，按该智能体的 `steps` 米建临时场景并执行组件链，
`steps[].params` 会合并进 `ctx.params` 供组件消费。角色提示词追加到系统提示。

## 平台体系（一套底座 + 三个垂直领域）

```
                ┌─ 🏦 金融审计平台（银行/保险/证券/地方金融）
🏛 通用审计平台 ──┼─ 🏢 企业审计平台（国企/国资监管/经责）
   （统一内核）   └─ 🧾 社保审计平台（养老/医疗/失业/工伤/救助）
```

四个平台共用同一套引擎（对话、知识库、Wiki、图谱、工具注册表），差异在于：提示词、知识范围、专属 Agent。

### 平台配置

`platforms.json` 定义每个平台：

| 字段 | 说明 |
|---|---|
| `tools` | 允许的工具集，`"*"` 表示全部 |
| `kbCategories` | 可见的知识分类数组，`"*"` 表示不限 |
| `systemAddon` | 追加到提示词的领域知识（关注重点、常用法规） |
| `accent` / `accent2` | 主题色，切换时全站变色 |

### 专属 Agent

`platform-agents.json` 为每个垂直平台定义 4 个专属工具（共 12 个）：

**🏦 金融**：信贷五级分类偏离 · 同业理财资金空转 · 反洗钱合规检查 · 资本充足率测算
**🏢 企业**：国有资产流失识别 · 合并报表真实性 · 违规担保与资金占用 · 三重一大决策审计
**🧾 社保**：死亡冒领与重复领取 · 医保骗保套保 · 缴费基数真实性 · 基金收支与挪用

专属工具在侧边栏带蓝点标记，点击进入 `agent.html?id=<toolId>&platform=<pfId>`，对话会自动带上平台上下文与领域知识。

### 接口

| 接口 | 说明 |
|---|---|
| `GET /api/platforms` | 平台列表 |
| `GET /api/tools?platform=` | 该平台专属工具 + 通用工具 |
| `GET /api/kb?platform=` | 按平台过滤的知识库文档 |
| `GET /api/wiki?platform=` | 按平台过滤的 Wiki 页面 |
| `GET /api/wiki/graph?platform=` | 按平台过滤的图谱 |

对话接口的 `platform` 字段决定：提示词、知识召回范围、可用工具。

## Obsidian 库导入

wiki 使用与 Obsidian 完全兼容的 Markdown + `[[双链]]` 语法，可直接把 Obsidian 库搬进来。

**界面**：wiki.html 左侧「📥 导入 Obsidian 库」→ 填库路径 → 扫描预览 → 导入

**接口**：

| 接口 | 说明 |
|---|---|
| `POST /api/wiki/link` | 补链：body `{slug, target, sentence?, bidirectional?}`，把 `[[目标页]]` 写入正文 |
| `GET /api/wiki/vault/scan?path=` | 扫描预览（不写盘），返回标题/文件夹/标签/字数/是否已存在 |
| `POST /api/wiki/vault/import` | 执行导入，body: `{path, mode: update\|skip\|create}` |

**转换规则**：

| Obsidian 语法 | 处理方式 |
|---|---|
| `---` YAML frontmatter | 解析 `tags` / `aliases` / `category` 后剥离 |
| `[[页面名]]` `[[名\|别名]]` | **原样保留**，转成双链 |
| `> [!note]` callout | 转为引用块 |
| `==高亮==` | 转为加粗 |
| `%%注释%%` | 删除 |
| `^blockid` | 删除 |
| `![[图.png]]` | 转为「（嵌入文件：图.png）」占位 |

**其他规则**：
- 文件夹路径映射为分类（`审计/招标.md` → 分类「审计」；嵌套用 ` / ` 分隔）
- 重名页面自动识别，按所选模式更新或跳过
- 导入后自动重建检索索引，可直接被对话 RAG 引用
- 跳过 `.obsidian`、`.trash`、`.git` 等目录；空文件跳过并报异常

## 云端联动

- 仓库：https://github.com/1234-paul/audit-platform （私有）
- 每次改动由助手自动 commit + push 到 `main`
- 回滚：`git revert <sha>` 或在 GitHub Commits 页查看任一历史版本
