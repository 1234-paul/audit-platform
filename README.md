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

## 知识库（本地 RAG，无需外部向量服务）

| 接口 | 说明 |
|---|---|
| `GET /api/kb` | 文档列表 + 统计 |
| `GET /api/kb/search?q=&topK=` | 关键词/句子检索，返回命中片段与相关度 |
| `POST /api/kb/upload?name=&category=&tags=&title=` | 上传入库（raw body，≤20MB） |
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

## Obsidian 库导入

wiki 使用与 Obsidian 完全兼容的 Markdown + `[[双链]]` 语法，可直接把 Obsidian 库搬进来。

**界面**：wiki.html 左侧「📥 导入 Obsidian 库」→ 填库路径 → 扫描预览 → 导入

**接口**：

| 接口 | 说明 |
|---|---|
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
