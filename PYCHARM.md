# 用 PyCharm 运行本项目

> **重要**：本项目是 **Node.js**，不是 Python。
> PyCharm 专业版（Professional）可以直接运行调试 Node.js；社区版（Community）不支持，
> 见文末替代方案。

## 一、确认是专业版

打开 PyCharm → `Help` → `About`，看版本名：

- 含 **Professional** → 可以继续
- 含 **Community** → 跳到本文最后「社区版怎么办」

## 二、打开项目

1. `File` → `Open`
2. 选择目录：`C:\Users\HUAWEI\.openclaw\workspace\audit_platform`
3. 打开后右下角可能提示配置解释器，先忽略，按下面步骤配

## 三、配置 Node 解释器

1. `File` → `Settings`（或 `Ctrl+Alt+S`）
2. 左侧 `Languages & Frameworks` → `Node.js`
3. `Node interpreter` 填：
   ```
   C:\Users\HUAWEI\nodejs-win-x64\node.exe
   ```
   或点旁边 `...` → `Add` → `System` 自动检测
4. 勾选 `Node.js Core library`（代码补全用）
5. `Package manager` 应自动识别为 `npm`
6. 点 `Apply` → `OK`

## 四、安装依赖（只需一次）

项目里已有 `.idea` 配置，但依赖要装一次。

**方式 A：PyCharm 内**
1. 右侧边栏找 `npm` 面板（没有就 `View` → `Tool Windows` → `npm`）
2. 双击运行 `install`

**方式 B：终端**
1. PyCharm 底部 `Terminal`（`Alt+F12`）
2. 执行：
   ```powershell
   npm install
   ```

装完应该有 `node_modules` 目录（约 18 个包）。

## 五、运行

打开后 `.idea/workspace.xml` 已预置两个运行配置：

| 配置名 | 作用 |
|---|---|
| `server.js` | 启动服务 |
| `环境自检` | 检查 Node/依赖/端口/密钥 |

**运行方式**：

1. 右上角下拉框选 `server.js`
2. 点绿色 ▶ 按钮（或 `Shift+F10`）

正常会看到：
```
  审计智能平台已启动
  访问地址: http://127.0.0.1:8777
  停止服务: Ctrl+C
```

然后浏览器打开 **http://127.0.0.1:8777**

## 六、配置大模型密钥

没有密钥，对话功能会失败，但知识库/编排/图谱等本地功能都能用。

在运行配置里加环境变量：

1. 右上角下拉 → `Edit Configurations...`
2. 选中 `server.js`
3. `Environment variables` 一行点右边图标
4. 添加：
   ```
   DASHSCOPE_TOKEN_PLAN_KEY=sk-你的密钥
   ```
5. `Apply` → `OK`

> 密钥存在 PyCharm 的配置里，不会进 git（`.idea/` 已加入 `.gitignore`）。

## 七、调试

想打断点：

1. 在 `server.js` 左侧行号处点击，出现红点
2. 点右上角的 **🐞 虫子图标**（`Shift+F9`）而不是 ▶
3. 用浏览器访问页面触发对应代码

`console.log` 输出在底部 `Run` 面板。

## 八、常见问题

### 端口被占用

```
[启动失败] 端口 8777 已被占用
```

处理：

```powershell
# 查谁占着
netstat -ano | findstr :8777

# 结束它（把 <PID> 换成上面最后一列的数字）
taskkill /PID <PID> /F
```

或者换端口：

```powershell
set PORT=8778
node server.js
```

### 找不到 node

`Add Node interpreter` 时手动填：
```
C:\Users\HUAWEI\nodejs-win-x64\node.exe
```

### 页面打不开 / 白屏

1. 确认控制台出现「审计智能平台已启动」
2. 地址用 `127.0.0.1` 而不是 `localhost`（本项目绑定的是前者）
3. 浏览器强制刷新 `Ctrl+F5`

### 提示缺少 xlsx / pdf-parse

依赖没装：`npm install`

## 九、社区版怎么办

PyCharm 社区版**不支持 Node.js**。三个替代方案：

### 方案 1：命令行（最简单）

在 PyCharm 的 Terminal 里直接：
```powershell
npm install
node server.js
```
PyCharm 社区版照样能编辑代码、用终端，只是没有断点调试。

### 方案 2：双击启动脚本

项目根目录有 `启动.bat`，双击即可（会自动装依赖、开浏览器）。

### 方案 3：换 WebStorm / VS Code

- **WebStorm**：JetBrains 的 JS IDE，Node 调试开箱即用
- **VS Code**：免费，装好 Node 后 `F5` 就能调试，`.vscode/launch.json` 我可以帮你配

## 十、目录说明

```
audit_platform/
├── server.js              # 主服务（入口）
├── check-env.js           # 环境自检
├── 启动.bat               # Windows 一键启动
├── kb.js                  # 知识库引擎
├── wiki.js                # Wiki 存储
├── workflows.js           # 工作流存储
├── graph-compile.js       # 图校验与条件求值
├── scenario-runner.js     # 组件执行器
├── platforms.json         # 四大平台定义
├── architecture.json      # 三层架构定义
├── component-params.json  # 组件参数契约
├── *.html                 # 前端页面
├── node_modules/          # 依赖（不入库）
├── kb/                    # 知识库数据（不入库）
├── workflows/             # 工作流数据（不入库）
└── .idea/                 # PyCharm 配置（不入库）
```

## 十一、端口与访问

| 项 | 值 |
|---|---|
| 默认端口 | 8777 |
| 访问地址 | http://127.0.0.1:8777 |
| 改端口 | 环境变量 `PORT=8778` |
| 停止 | 控制台 `Ctrl+C` 或 PyCharm 红色 ■ |