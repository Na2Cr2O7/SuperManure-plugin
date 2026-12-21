# ManureCopilot

独立 AI Agent 宿主：把 `@supermanure/core` 的模拟能力内置于框架，只保留 `supermanure` 领域工具，不操作电脑、不写文件/执行终端命令。

## 当前能力（Stage 1–3）

- **Copilot WebUI**（默认 `127.0.0.1:38500`）：assistant-ui 聊天 + 模型下拉切换 + 图片附件（`SimpleImageAttachmentAdapter` → `image_url`）+ 工具调用过程可见 + 设置页跳转按钮
- **CoreWebUI**（默认 `127.0.0.1:38471`，端口顺延）：原样复用 `@supermanure/settings-server`，与主服务共享同一 World
- **叙事 SSE 客户端自带副本**：热重载 `config.json`，截断翻倍重试，生成结果写回时间线 `llmText`
- **对外 OpenAI 兼容 Agent 端口**：`GET /v1/models`、`POST /v1/chat/completions`（流式/非流式），带 Core 工具能力
- **密钥只存本地**：`config.json`（已 gitignore），所有前端/日志视图均脱敏

## 使用

1. `pnpm install`（根目录）
2. `node scripts/build.mjs`（或根目录 `pnpm run build:copilot`）
3. `node ManureCopilot/dist/index.js`（在仓库根目录或任意目录均可启动）

首次启动会自动在 `ManureCopilot/config.json` 生成配置模板（从 `config.example.json` 复制，权限 0600，已 gitignore）。WebUI 可直接打开 `http://127.0.0.1:38500/`；填写 `endpoint`、`apiKey`、`model` 后无需重启，热重载生效。也可用 `--config <path>` 或环境变量 `SUPERMANURE_COPILOT_CONFIG` 指定配置文件。

## 对外端口配置

| 字段 | 说明 | 默认 |
|---|---|---|
| `serverToken` | `Authorization: Bearer <token>`；未配置时仅允许本机访问 | 空 |
| `externalMode` | `agent`（可执行工具）/ `readonly`（只注入角色状态）/ `off`（返回 503） | `agent` |
| `modelsEndpoint` | 模型列表 URL；缺省从 `endpoint` 推导 `/models` | 空 |
| `maxBodyBytes` | 含图片请求体上限（字节） | 20971520 |

示例：

```bash
curl http://127.0.0.1:38500/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <serverToken>' \
  -d '{"model":"<可用模型>","messages":[{"role":"user","content":"吃一份白米饭"}]}'
```

## 参数

`--data-dir`、`--config`、`--host`、`--port`、`--settings-port`、`--ui-dir`、`--settings-ui-dir`。
