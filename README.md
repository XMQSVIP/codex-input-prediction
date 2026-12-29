# Codex 输入预测

在 Codex 桌面版的空输入框中显示下一条消息建议。按 **Tab** 填入可编辑的草稿，按 **Esc** 忽略。建议不会自动发送。

这是第三方实验工具，支持内置 `openai` 和自定义 Responses 供应商，需要先在 Codex 中正常对话。每次生成预测都会通过当前供应商额外发起一次带会话上下文的模型请求，可能产生费用。增强和普通模式都以供应商的实际结算为准。

## 下载与使用

| 系统 | 中文文件名下载 |
| --- | --- |
| Windows x64 | [Codex输入预测.exe](https://raw.githubusercontent.com/XMQSVIP/codex-input-prediction/refs/heads/downloads/Codex%E8%BE%93%E5%85%A5%E9%A2%84%E6%B5%8B.exe) |
| macOS（Apple 芯片和 Intel） | [Codex输入预测-macOS.dmg](https://raw.githubusercontent.com/XMQSVIP/codex-input-prediction/refs/heads/downloads/Codex%E8%BE%93%E5%85%A5%E9%A2%84%E6%B5%8B-macOS.dmg) 或 [Codex输入预测-macOS.zip](https://raw.githubusercontent.com/XMQSVIP/codex-input-prediction/refs/heads/downloads/Codex%E8%BE%93%E5%85%A5%E9%A2%84%E6%B5%8B-macOS.zip) |

macOS 任选 DMG 或 ZIP。请用[中文文件名校验清单](https://raw.githubusercontent.com/XMQSVIP/codex-input-prediction/refs/heads/downloads/SHA256SUMS.txt)核对上表中的文件。

如果上表的链接无法访问，可从 [GitHub 最新发行页](https://github.com/XMQSVIP/codex-input-prediction/releases/latest)底部的 Assets 下载相同安装包。GitHub 可能将附件保存为英文文件名，此时请用同一区域的 `SHA256SUMS.txt` 校验。普通用户无需下载 Source code。

**首次使用** 请先安装官方 Codex 桌面版，确认能正常对话。等当前任务结束并保存工作后，完全退出 Codex，再从「Codex 输入预测」启动。要恢复原有行为，退出后直接打开官方桌面。

**升级或分享** 请使用[最新版中文下载链接](https://github.com/XMQSVIP/codex-input-prediction#下载与使用)，旧版安装包链接可能失效。升级时先退出 Codex 和旧启动器。Windows 用户用新版 EXE 替换旧文件，macOS 用户替换「应用程序」里的「Codex 输入预测」。无需替换官方桌面或重新配置中转地址和密钥。

- **macOS** 打开下载的 DMG，把「Codex 输入预测」拖入「应用程序」后双击。也可以解压 ZIP。菜单栏「预测」显示连接状态和最近一次配置结果。按 **⌘⌥P** 切换当前窗口的预测。
- **Windows x64 单文件版** 双击下载的 EXE。程序内置 QuickJS-NG 和预测脚本，无需解压、安装 Node.js 或保留其他运行时文件。启动后点按任务栏通知区域的蓝色星光图标，可查看连接状态和最近一次预测模式。若图标被折叠，点击任务栏右侧的 **∧** 展开。按 **Ctrl+Alt+P** 切换预测。

在 Windows 上，启动器按应用包标识匹配当前用户的开始菜单和应用清单。多个入口共用同一程序时，优先选择开始菜单登记的入口。清单路径支持正斜杠和反斜杠。启动器使用 [Invoke-CommandInDesktopPackage](https://learn.microsoft.com/en-us/powershell/module/appx/invoke-commandindesktoppackage) 在应用包环境中启动同一个启动器，再打开桌面并传递私有管道。需要系统自带的 Windows PowerShell 和 Appx 模块可用。未安装商店版时，可手动选择独立安装的桌面主程序。不要直接选择受保护的 WindowsApps 文件或修改其权限。此版本已交叉编译，尚未在 Windows 实机验收。如有异常请记录完整提示与错误码。

macOS 版复用桌面自带的 Node。安装包内已包含 TOML 解析器，不需要 Python、开发工具或终端窗口。桌面退出时启动器自动结束。仅运行你信任的文件。当前发布的 macOS 版使用临时签名，未经 Apple 公证，Windows 版未签名，系统可能阻止打开。

## 什么时候会显示建议

- **实时预测** 当前窗口在前台，回复完成后输入框仍为空，按 `live_sample_rate` 采样。普通模式为 100%。
- **补充预测** 在其他窗口工作时回复完成、切回原会话、恢复最小化窗口或打开已有对话时，启动器会核对当前会话的最后一轮。只有该轮已成功结束、与界面显示的一致且输入框为空时，才按 `catch_up_sample_rate` 采样。普通模式为 50%。不逐条处理历史消息，也没有固定的 24 小时截止时间。
- **避免重复** 同一窗口加载期间，对同一会话的最新一轮只做一次采样决定。未命中采样、已忽略建议或已发出模型请求后，反复切换窗口不会再为该轮抽样。重新加载窗口或重启软件后会重新判断，打开旧对话也可能产生一次额外的模型请求。

增强模式分别使用服务端返回的两项采样率。某项缺失时，该项按 100% 处理。命中采样只表示会尝试请求，模型可能不给出建议。切换会话、手动输入、按 Esc、关闭预测或超时都会丢弃迟到的建议。已发出的请求仍可能计费。重新加载窗口后默认开启。

## 取消预测与版本兼容

正在生成建议时，按 Esc、开始输入、切换会话、关闭预测或等待超时，启动器会用原请求 ID 调用本机的 `thread/sample/cancel`。实时预测和补充预测都适用。取消不会自动重试，迟到的结果不会覆盖草稿。能否及时停止生成取决于桌面版本、传输方式和上游支持，已处理的内容仍可能计费。

启动器根据本机 Codex 的 app-server 版本选择参数。下表中的版本号与桌面应用的版本号不同。

| 最低 app-server 版本 | 行为 |
| --- | --- |
| `0.164.0-alpha.11` | 支持 `thread/sample`。已知版本低于该值时不请求预测 |
| `0.167.0-alpha.1` | 启用 `interruptOnCancel`，让 Codex 在取消时尝试中断上游生成 |
| `0.173.0-alpha.4` | 支持按配置指定预测模型，较早版本沿用会话模型 |

无法识别版本时仍尝试基础预测，省略中断开关和模型覆盖参数。版本信息来自本机桌面连接，无需额外访问中转站。

## 增强优先，普通模式自动回退

每次符合条件的回复结束后，启动器先读取用户级 `$CODEX_HOME/config.toml`（默认 `~/.codex/config.toml`）。按当前会话的供应商 ID 精确匹配 `[model_providers.<ID>]`，区分大小写。即使未设置顶层 `model_provider`，或它指向其他供应商，也能使用当前会话的配置。

例如，会话使用 `OpenAI` 时只读取 `[model_providers.OpenAI]`，使用 `my-relay` 时只读取 `[model_providers.my-relay]`。无需把供应商改名为 `custom`。内置 `openai` 同样可以触发预测，与 `OpenAI` 分开匹配。

启动器使用匹配条目中的 `experimental_bearer_token` 或启动器环境中 `env_key` 对应的密钥。找不到匹配条目或可用密钥时使用普通模式，不会尝试其他供应商的地址和密钥。启动器不读取系统钥匙串或项目配置。通过图形界面启动时，终端里临时设置的环境变量可能不可见。

- **增强模式** 在供应商的 `base_url` 后追加 `/predictions/config?model=当前模型`，使用 HTTPS 或本机回环 HTTP。无需指定域名、端口或路径前缀。请求携带该供应商的 Bearer Key、模型及线程 ID，不含对话正文，不跟随重定向。请只配置可信供应商。旧环境变量 `CODEX_PREDICTION_RELAY_URL` 如有设置，会额外限制地址必须相同。
- **普通模式** 无可读密钥、配置接口不存在、网络失败、查询超时（5 秒）或响应无效时，使用内置的[官方 5.3 版配置快照](scripts/composer-prediction/defaults.json)。推理强度为 `high`，沿用会话模型，实时采样率为 100%，补充采样率为 50%，建议上限 240 字符。两种模式对无输出格式的提示词追加相同的 JSON 格式约束。快照随启动器版本更新，实际推理参数支持取决于桌面与模型。
- 服务端明确关闭预测、模型被排除或未命中采样时跳过本轮。模型调用失败后不会自动重试。

内置 `openai` 没有可用的同名中转配置时使用普通模式，由 Codex 自己处理模型请求的身份验证。启动器不会读取 ChatGPT 登录令牌，也不会自动把 `OPENAI_API_KEY` 发给其他供应商。若 Codex 自带的预测也已启用，两套功能可能同时请求建议，可以关闭其中一个以免重复消耗额度。

### 中转站需要提供什么接口

增强模式向当前供应商请求 **`GET {base_url}/predictions/config?model=<模型ID>`**。例如，`base_url` 为 `https://relay.example/v1` 时，请在中转站增加 `GET /v1/predictions/config`，沿用 Responses 的 Bearer 鉴权和模型权限，返回含 `is_enabled` 和提示词的 JSON。这个接口只提供配置。实际生成建议时，启动器调用本机 Codex 的 `thread/sample`，再由 Codex 使用已有的 Responses 接口（通常为 `POST /v1/responses` 或对应的 WebSocket 连接）。中转站无需实现 `/thread/sample`。

**[中转站接入指南](docs/relay.md)** 包含请求示例、响应字段、可接入现有 Node.js 服务的路由、动态配置来源和联调方法。未实现配置接口时，普通模式仍可使用。

### 模型会复用之前的输入 Token 吗？

普通模式和增强模式都调用 Codex 的 `thread/sample`。两种模式都有机会复用主对话中相同的输入前缀。实际命中量取决于模型、中转站转发方式和上游缓存状态。若供应商提供用量明细，请查看这次预测请求的「缓存 Token」。缓存命中仍可能计费，菜单栏或托盘显示的模式也不能说明命中情况。

### 本地配置缓存

Windows 和 macOS 都只缓存预测配置与查询结果，预测内容仍由 Codex 按当前对话生成。使用同一供应商、地址、密钥和模型时，多个会话共用配置，同时发起的查询会合并。缓存命中无需访问配置接口。

| 上次查询结果 | 有效期内的行为 | 何时重新查询 |
| --- | --- | --- |
| 获取有效配置 | 使用增强模式，沿用配置中的采样率 | 24 小时后 |
| 供应商明确禁用或排除当前模型 | 跳过预测 | 24 小时后 |
| 接口返回 HTTP 404 | 直接使用普通模式 | 24 小时后 |
| 超时、网络异常、其他 HTTP 错误或响应无效 | 直接使用普通模式 | 15 分钟后 |

到期后，在下一次符合预测条件时重新查询，不在后台定时请求。只保留最近一组配置，更换供应商、地址、密钥或模型后会重新检测。没有可读密钥时直接使用普通模式。

缓存位于用户配置目录的 `input-prediction-cache.json`，默认路径为 `~/.codex/input-prediction-cache.json`。文件保存筛选后的配置、时间、结果类型和配置指纹，不保存密钥原文、会话 ID、对话或生成的建议。重启后按原时间继续计时。写盘失败时仍可在本次运行期间复用。若要立即重新查询，完全退出 Codex 和启动器，删除该缓存文件后重新启动。中转站自身的缓存不受此操作影响。

## 连接与更新检查

启动器通过本次启动的 Chromium 私有管道加载脚本，不监听网络端口，不改写官方安装包。脚本可访问桌面会话界面和本地 app-server，使用 `thread/read` 检查元数据，补充预测时通过 `thread/turns/list` 在本机校验最新一轮，使用 `thread/sample` 生成建议。只处理本地、可见、获焦的普通会话，跳过子线程、临时会话与非空输入框。桌面内部接口更新可能导致无法连接。

图形版连接后每次启动查询一次 GitHub 最新正式发行版。只提示更新，不自动下载安装。不向 GitHub 传递中转地址、密钥或会话信息。设置 `CODEX_PREDICTION_UPDATES=0` 可关闭检查。

## 开发与打包

使用 Node.js 24、pnpm 11 和 Google Chrome。源码版在 macOS 上安装依赖后双击 `启动输入预测.command`，保留终端窗口。

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm package mac
pnpm package windows
```

macOS 打包需要 Xcode 命令行工具，生成通用架构的 DMG 和 ZIP。可通过 `MAC_SIGN_IDENTITY` 指定签名身份。Windows 打包使用 Zig 0.14.1，可通过 `ZIG` 指定其可执行文件。首次打包会通过 curl 下载并校验 QuickJS-NG 0.19.0 源码，使用系统自带的 bsdtar 解包（Linux 需安装 bsdtar）。运行 `pnpm package` 同时生成两端产物到 `dist/`。Windows 使用 Chromium 的[继承管道句柄](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/chrome/test/chromedriver/net/pipe_builder.cc)连接本次启动的桌面。

发布新版时，将 `dist/` 中的三个中文安装包和对应的 `SHA256SUMS.txt` 同步到 `downloads` 分支根目录。该分支用于上方的中文下载链接。核对安装包与 Release 附件的 SHA-256 一致，分别按实际文件名提供校验清单。

测试在浏览器中模拟桌面事件和 app-server 响应，并用临时供应商检查配置选择、认证与回退。实机验收时分别连接支持和不支持配置接口的供应商，检查 Tab 只填入草稿、手动输入不被覆盖、切换会话不残留旧建议。

打包 Windows 版后，可在 macOS 或 Linux 上测试应用入口选择，并使用同一引擎和内嵌脚本测试桌面握手、增强模式、回退与禁用分支。

```sh
cc -Wall -Werror packaging/windows-entry.test.c -o build/entry-test
build/entry-test
q=build/quickjs-0.19.0
cc -D_GNU_SOURCE -Ibuild -I"$q" packaging/windows-runtime.test.c "$q"/quickjs.c "$q"/dtoa.c "$q"/libregexp.c "$q"/libunicode.c -lm -o build/runtime-test
build/runtime-test
```
