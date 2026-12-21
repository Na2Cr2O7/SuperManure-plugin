# ManureCopilot

独立 AI Agent 宿主（Stage 1：骨架 + 设置页链接跳转）。

Stage 1 提供：

- 主 HTTP 服务（默认 `127.0.0.1:38500`）：React 占位页 + `/copilot/bootstrap` + `/copilot/health`
- 设置服务（默认 `127.0.0.1:38471`，端口占用自动顺延）：原样复用 `@supermanure/settings-server`，与主服务共享同一 World
- 叙事 SSE 客户端自带副本，配置热重载，生成结果写回时间线 `llmText`
- 密钥只存本地 `config.json`（已 gitignore），对外只暴露脱敏视图

## 使用

1. `pnpm install`（根目录）
2. `cp config.example.json config.json`，填写 `endpoint`、`apiKey`、`model`
3. `node scripts/build.mjs`（或根目录 `pnpm run build:copilot`）
4. `node dist/index.js`

打开 `http://127.0.0.1:38500/`，点击页面按钮跳转设置页。

## 参数

`--data-dir`、`--config`、`--host`、`--port`、`--settings-port`、`--ui-dir`、`--settings-ui-dir`。
