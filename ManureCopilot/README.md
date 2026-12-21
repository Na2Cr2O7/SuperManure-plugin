# ManureCopilot

独立 AI Agent 宿主：把 `@supermanure/core` 的模拟能力内置于框架，只保留 `supermanure` 领域工具，不操作电脑、不写文件/执行终端命令。

## 当前能力（Stage 1–3 + 多提供商）

- **Copilot WebUI**（默认 `127.0.0.1:38500`）：assistant-ui 聊天 + 按提供商分组的模型下拉切换 + 图片附件（`SimpleImageAttachmentAdapter` → `image_url`）+ 工具调用过程可见 + 设置页跳转按钮
- **多提供商 × 多模型**：`config.json` 中可配置多个 OpenAI 兼容提供商，每个提供商拥有独立的 endpoint / apiKey / 模型列表；`active` 指定当前使用的提供商与模型
- **CoreWebUI**（默认 `127.0.0.1:38471`，端口顺延）：原样复用 `@supermanure/settings-server`，与主服务共享同一 World
- **叙事 SSE 客户端自带副本**：热重载 `config.json`，截断翻倍重试，生成结果写回时间线 `llmText`
- **对外 OpenAI 兼容 Agent 端口**：`GET /v1/models`、`POST /v1/chat/completions`（流式/非流式），带 Core 工具能力
- **密钥只存本地**：`config.json`（已 gitignore），所有前端/日志视图均脱敏

## 使用

1. `pnpm install`（根目录）
2. `node scripts/build.mjs`（或根目录 `pnpm run build:copilot`）
3. `node ManureCopilot/dist/index.js`（在仓库根目录或任意目录均可启动）

首次启动会自动在 `ManureCopilot/config.json` 生成配置模板（从 `config.example.json` 复制，权限 0600，已 gitignore）。WebUI 可直接打开 `http://127.0.0.1:38500/`；填好 `providers[].apiKey` 后无需重启，热重载生效。也可用 `--config <path>` 或环境变量 `SUPERMANURE_COPILOT_CONFIG` 指定配置文件。

## 配置结构（多提供商）

```json
{
  "providers": [
    {
      "id": "bigmodel",
      "name": "智谱 BigModel",
      "endpoint": "https://open.bigmodel.cn/api/paas/v4/chat/completions",
      "apiKey": "你的密钥",
      "models": [
        { "id": "glm-4.1v-thinking-flash", "label": "GLM-4.1V Thinking Flash", "vision": true },
        "glm-4.7",
        "glm-5.4"
      ]
    }
  ],
  "active": { "provider": "bigmodel", "model": "glm-4.1v-thinking-flash" },
  "maxTokens": 8192,
  "host": "127.0.0.1",
  "port": 38500,
  "settingsPort": 38471,
  "serverToken": "",
  "externalMode": "agent",
  "maxBodyBytes": 20971520
}
```

- `providers[].id`：唯一标识，不能包含空白或 `/`；`active.provider` 与外部 API 的 `provider/model` 都引用它
- `providers[].models`：字符串或 `{ id, label?, vision? }`；`vision: true` 会在模型下拉里标注「视觉」
- `active`：当前选中的提供商与模型，必须存在于对应 `providers[].models` 中
- 修改 `config.json` 保存后热重载；WebUI 模型下拉切换会通过 `PATCH /api/config { provider, model }` 写回 `active`，并保留所有密钥

## 对外端口配置

| 字段 | 说明 | 默认 |
|---|---|---|
| `serverToken` | `Authorization: Bearer <token>`；未配置时仅允许本机访问 | 空 |
| `externalMode` | `agent`（可执行工具）/ `readonly`（只注入角色状态）/ `off`（返回 503） | `agent` |
| `maxBodyBytes` | 含图片请求体上限（字节） | 20971520 |

`POST /v1/chat/completions` 的 `model` 可省略（使用 `active`），也可写 `provider/model`；当某个模型 id 在所有提供商中唯一时也可直接写模型 id，重名时必须使用 `provider/model`。

示例：

```bash
curl http://127.0.0.1:38500/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <serverToken>' \
  -d '{"model":"bigmodel/glm-4.1v-thinking-flash","messages":[{"role":"user","content":"吃一份白米饭"}]}'
```

标准 OpenAI SDK 直接将 `baseURL` 设为 `http://127.0.0.1:38500/v1` 即可（`apiKey` 填 `serverToken`，未配置 `serverToken` 时任意非空字符串即可）。

## 参数

`--data-dir`、`--config`、`--host`、`--port`、`--settings-port`、`--ui-dir`、`--settings-ui-dir`。
