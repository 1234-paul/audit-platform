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

## 云端联动

- 仓库：https://github.com/1234-paul/audit-platform （私有）
- 每次改动由助手自动 commit + push 到 `main`
- 回滚：`git revert <sha>` 或在 GitHub Commits 页查看任一历史版本
