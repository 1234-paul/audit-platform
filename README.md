# audit_platform

审计智能平台 · 单页应用 + 工具注册表

## 运行
```
node server.js        # 然后打开 http://127.0.0.1:8777/
```

## 结构
- `index.html` — 主界面（聊天 + 动态工具侧栏，读 `/api/tools`）
- `tools.html` — 工具管理页（分类/搜索/启停/增删改，保存写回 tools.json）
- `tools.json` — 工具注册表（22 工具 / 6 分类）
- `server.js` — 静态服务 + `GET/PUT /api/tools`（写入前自动备份 tools.json.bak）

> 2026-11-09 由会话残留记录重建（原目录丢失）。

## 云端联动

- 仓库：https://github.com/1234-paul/audit-platform （私有）
- 每次改动由助手自动 commit + push 到 `main`
- 回滚：`git revert <sha>` 或在 GitHub Commits 页查看任一历史版本
