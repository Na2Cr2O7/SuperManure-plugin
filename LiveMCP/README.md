# SuperManure LiveMCP

独立的 SuperManure MCP 服务端（TypeScript）。单进程持有 `World`、推进 tick、执行叙事、启动本地设置 WebUI；浏览器直连该设置页，无需第二个进程。

## 前置

- Node.js ≥ 20，在仓库根执行 `pnpm install`。
- 复制 `config.example.json` 为 `config.json`，填入 `apiKey` / `model` / `endpoint` / `maxTokens`。`config.json` 已加入 `.gitignore`，不会被提交。

配置字段：

| 字段 | 说明 |
|---|---|
| `apiKey` | OpenAI 兼容服务的 API Key（不会出现在日志、工具结果或设置 API 中） |
| `model` | 叙事模型名 |
| `endpoint` | chat completions 完整 URL（须为 http/https） |
| `maxTokens` | 单次叙事最大输出，默认 1024；截断时自动翻倍重试（≤3 次、≤32768） |

配置在**每次叙事请求前重新读取**，修改后立即生效，无需重启。设置页「叙事生成（LiveMCP 适配器）」分组可编辑 model/endpoint/maxTokens（写回 `config.json`，apiKey 保持不变）。

## 构建

仓库根：

```bash
node scripts/build.mjs          # 全仓库（含 LiveMCP）
# 或单独：
pnpm --filter @supermanure/live-mcp run build
```

产物：`dist/index.js`（bundle）、`dist/src/*.js`（模块，供测试）、`dist/ui/`（设置页资源）。

## 运行

默认 **stdio** 传输（供 MCP 客户端连接）：

```bash
node dist/index.js \
  --config D:/SuperManure/LiveMCP/config.json \
  --data-dir D:/SuperManure/.livedata
```

或 **HTTP** 传输（常驻，供浏览器/远程 MCP 客户端）：

```bash
node dist/index.js --http --http-port 38470
```

启动后设置页默认在 `http://127.0.0.1:38472/`（被占用则顺延），日志会打印带 token 的完整链接；浏览器打开该链接即可查看状态、设置、时间线与创造模式。默认设置端口避开 38471（DSH 桌面进程占用）。

也可用 `start.mjs` 作为薄启动器：`node start.mjs --http`。

### 环境变量

- `SUPERMANURE_DATA_DIR`：世界快照目录（默认 `~/.supermanure/live-mcp`）
- `SUPERMANURE_CONFIG`：配置文件路径
- `SUPERMANURE_SETTINGS_PORT` / `SUPERMANURE_MCP_PORT`：端口

## MCP 接口

- 工具 `supermanure`：`action` 取 `OPERATION_NAMES` 全部 17 项（status / timeline / eat / creative / save_custom_consumable / ...），语义与 DSH 插件一致。
- 工具 `role_state`：返回当前角色状态快照（被动上下文，不是用户指令）。
- 工具 `narrate`：`{ eventId }` 对某条时间线事件请求一次惰性叙事。
- 资源 `supermanure://role-state`：供支持的客户端读取同一份快照。

**关于上下文注入**：MCP 协议没有「每轮请求前自动注入」的钩子，因此这里只提供可拉取的 `role_state` 工具与 resource；自动前置注入需在 MCP 客户端侧配合（把快照加入其 system prompt）。

## 测试

仓库根 `node scripts/test.mjs`，或单独 `pnpm --filter @supermanure/live-mcp test`。

## HTTP 传输的连接模型

MCP SDK 的 `Protocol`（含 `McpServer`）实例同一时间只能 `connect()` 一个 transport。若让所有 HTTP 会话共用一个 server 实例，客户端断开再开启时第二次 `connect()` 会报错：

```
Streamable HTTP error: Already connected to a transport. Call close() before connecting to a new transport...
```

因此 HTTP 模式采用**每个会话一个独立实例**的模型：

- 每个连接各建一对 `McpServer` + `StreamableHTTPServerTransport`，`sessions` Map 按 session-id 保存二者；所有会话共享同一个 `runtime`/`World`，状态一致。
- 会话关闭（`transport.onclose`）时同时调用 `server.close()`，成对释放。
- 每次 `initialize` 请求强制新建会话，避免客户端带着失效的旧 session-id 重连时复用到已关闭的 transport。

已有回归测试 `test/http-reconnect.test.mjs` 覆盖「连接 → 关闭 → 重新连接 → 调用工具」全流程。

另注：Windows 下调试时若服务进程未退干净，38470/38472 可能被旧进程占用导致 `EADDRINUSE`；重启前可用 `netstat -ano | findstr 38470` 确认端口。

## 说明

核心逻辑全部来自 `@supermanure/core` 与 `@supermanure/settings-server`，本包只写宿主胶水：tick 定时器、`world.json` 持久化（tmp+rename、5 秒脏保存、损坏备份）、叙事泵（队列上限 64、generation 失效）、设置页与优雅退出。
