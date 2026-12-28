# Codex Input Prediction · macOS

让使用第三方中转站或自定义 Responses 供应商的 Codex 桌面版，在输入框里用灰字建议下一条消息。按 **Tab** 填入可编辑的草稿，确认后自行发送。无需 Codex++ 或额外登录 ChatGPT。

> 每次预测都会向当前供应商额外发送一次模型请求，使用当前会话上下文并消耗额度。长会话的输入成本取决于模型和上游缓存。

## 快速开始

1. 确认 Codex 桌面版能通过自定义供应商正常对话。保存工作，等正在运行的任务结束，再按 **⌘Q** 完全退出桌面。中转站保持运行。
2. [下载 ZIP](https://github.com/XMQSVIP/codex-input-prediction/archive/refs/heads/main.zip) 并完整解压，或克隆仓库。保持启动器和 `scripts` 目录的相对位置。
3. 双击 [启动输入预测.command](./启动输入预测.command)，也可以在仓库根目录运行 `sh ./启动输入预测.command`。启动器优先使用桌面自带的 Node.js，找不到时使用系统 PATH 中的 Node.js，建议版本 24。使用本地提示词无需安装开发依赖。
4. 等终端显示「输入预测已连接」，保留终端窗口。在前台本机会话发一条新消息，回复结束后保持输入框为空，等待灰字出现。模型可能不提供建议，历史消息不会补发预测。

| 快捷键 | 操作 |
| --- | --- |
| Tab | 把灰字填入草稿，不会自动发送 |
| Esc | 忽略本次建议 |
| ⌘⌥P | 开启或关闭当前窗口的预测，重新加载后默认开启 |

退出时先按 **⌘Q** 关闭桌面，让终端自行结束。以后直接从应用程序打开桌面即可恢复原有行为。无需修改配置文件、安装包或中转站。

## 跟随中转站预测配置

本机中转站使用 `http://127.0.0.1:4317/v1` 时自动尝试读取配置，同端口的 localhost 和 IPv6 回环地址也适用。需要 Python 3.11 或更新版本的 `tomllib`。启动器按顺序在 `/opt/homebrew/bin`、`/usr/local/bin` 和 `/usr/bin` 查找 python3。未找到兼容环境、旧版中转或配置请求失败时，继续使用本地提示词。

其他端口或远程中转需明确指定与当前提供方 `base_url` 相同的地址。仅允许 HTTPS 或回环 HTTP。可在仓库目录按以下方式启动。

```sh
CODEX_PREDICTION_RELAY_URL=https://relay.example.com/v1 sh ./启动输入预测.command
```

启动器只使用用户级 `$CODEX_HOME/config.toml`（默认 `~/.codex/config.toml`）中选定的自定义 Responses 提供方。支持 `experimental_bearer_token` 或启动器环境中 `env_key` 指定的密钥。它携带中转密钥、当前模型和线程 ID 请求同一地址下的 `GET /predictions/config?model=...`，不跟随重定向，不向页面脚本传递密钥。请只为信任的中转站开启此功能。

- 如果配置允许预测，客户端按 `live_sample_rate` 采样，优先使用带输出格式的提示词，否则追加 JSON 格式要求。按配置传递模型和推理强度，空字段继承会话设置。推理强度覆盖取决于原生客户端和模型支持。
- 如果明确关闭或模型被排除，本轮不发起预测。当前仅处理实时回答，不补发历史预测。

## 适用范围与隐私

- 这是第三方实验工具，已在 macOS 桌面版 26.1218.51550 验证。依赖桌面内部接口和输入框结构，更新后可能失效。若未连接，先确认没有其他桌面实例。
- 仅在本地、可见、获焦的会话收到成功结束事件并显示本轮回答时触发。跳过内置 `openai` 提供方、子线程、临时会话和非空输入框。同一窗口里其他自定义供应商的本机会话也适用。
- 开始输入、切换对话、按 Esc、禁用预测或请求超时都会使旧结果失效。已发出的采样会尽力取消，上游仍可能计费。预测格式错误或等待超过 30 秒时不会自动重试。
- [启动器](scripts/composer-prediction/launch.mjs) 通过本次启动的 Electron 进程私有调试管道加载[页面脚本](scripts/composer-prediction/renderer.mjs)，不监听网络端口。脚本可以访问桌面会话界面和本地 app-server，请仅运行可信来源的文件。它通过 `thread/read` 检查会话元数据，通过 `thread/sample` 获取建议，页面脚本不读取密钥，不另存聊天记录。

## 开发与测试

安装 Node.js 24、pnpm 11、Python 3.11+ 和 Google Chrome 后，在仓库根目录运行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm test
```

测试在浏览器中模拟桌面事件和 app-server 响应，无需密钥。实机验收时检查 Tab 只填入草稿、手动输入不被覆盖、切换会话不残留旧建议。
