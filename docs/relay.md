# 给中转站增加输入预测配置接口

如果中转站已经能让 Codex 正常使用 Responses，普通模式无需增加接口。要让中转站决定提示词、预测模型、推理强度和采样率，增加一个只读的 GET 路由即可。

| 谁发起 | 请求 | 用途 |
| --- | --- | --- |
| 输入预测启动器 | `GET {base_url}/predictions/config?model=当前模型` | 查询配置，不提交对话正文，不调用推理模型 |
| 本机 Codex | 通常为 `POST {base_url}/responses`，也可走已有的 Responses WebSocket | 使用当前会话上下文生成建议，是否计费取决于上游结算 |

`thread/sample` 是启动器调用本机 Codex 的方法。中转站无需增加 `/thread/sample`、`/predictions/generate` 或聊天历史接口。

## 1. 确定路由与鉴权

启动器按会话的供应商 ID 在用户级 `config.toml` 中查找同名配置。下例中的 `my-relay` 可以换成实际 ID，区分大小写。

```toml
model_provider = "my-relay"

[model_providers.my-relay]
name = "我的中转站"
base_url = "https://relay.example/v1"
wire_api = "responses"
env_key = "RELAY_API_KEY"
```

启动器需要能读取该环境变量，也支持匹配条目中的 `experimental_bearer_token`，二者选一。图形界面启动时可能读不到仅在终端中设置的变量。不要在公开配置或日志中保存真实密钥。内置 `openai` 没有可用的同名中转配置时会使用普通模式。

对应的请求如下，模型 ID 是示例。地址允许 HTTPS 或本机回环 HTTP。去掉 `base_url` 末尾的斜杠后，直接追加 `/predictions/config`。如果你的路由组已经挂在 `/v1`，组内只注册 `/predictions/config`。如果地址是 `https://relay.example/team/api`，则完整路径为 `/team/api/predictions/config`。

```http
GET /v1/predictions/config?model=demo-model HTTP/1.1
Host: relay.example
Authorization: Bearer <中转站 API Key>
Accept: application/json
thread-id: 123e4567-e89b-42d3-a456-426614174000
```

- `model` 为当前会话的模型 ID，按 URL 查询参数解码一次。沿用 Responses 的密钥、分组和模型权限检查。若有模型映射，检查原模型和映射目标。
- `thread-id` 仅用作路由提示，例如优先选择该会话已使用的上游账户。中转站可忽略它，不能凭它授权。客户端会跨会话复用配置，响应中请勿包含会话专属内容。
- 本接口无请求体。可按常规 API 限流，无需占用模型推理槽位。请确保反向代理放行 GET 请求及上述请求头，不要重定向到登录页面。

## 2. 返回配置

成功时返回 HTTP 200 和 `Content-Type: application/json`，直接返回 JSON 对象，不要包在 `data` 中。建议设置 `Cache-Control: private, no-store`，避免共享代理缓存不同用户的配置。客户端会单独按本地策略缓存。

```json
{
  "is_enabled": true,
  "prompt": "根据当前对话预测用户最可能输入的下一条消息。沿用用户的语言和语气，只给一条不超过 240 个字符的单行建议，不要回答问题。无法给出建议时将 suggestion 设为 null。",
  "prediction_model": null,
  "prediction_reasoning_effort": "high",
  "live_sample_rate": 1,
  "catch_up_sample_rate": 0.5,
  "unsupported_models": []
}
```

| 字段 | 说明 |
| --- | --- |
| `is_enabled` | 必填布尔值。返回 `{"is_enabled":false}` 可明确跳过预测，无需提供提示词 |
| `prompt` | 启用时与 `prompt_with_schema` 至少提供一个非空字符串。客户端会给 `prompt` 追加 JSON 输出要求 |
| `prompt_with_schema` | 非空时优先使用，不再自动追加格式要求。提示词应要求模型只输出 `{"suggestion":"下一条消息"}` 或 `{"suggestion":null}` |
| `prediction_model` | 可选。留空或为 `null` 时沿用会话模型。指定其他模型时，先校验该 Key 和当前分组是否允许使用它 |
| `prediction_reasoning_effort` | 可选。留空时沿用会话设置，建议使用模型支持的值，如 `low`、`medium`、`high` |
| `live_sample_rate` | 实时预测采样率，0 到 1 的数字，缺省为 1 |
| `unsupported_models` | 可选，排除的模型 ID 字符串数组。映射后的模型不支持预测时，服务端应直接返回禁用 |
| `catch_up_sample_rate` | 返回窗口、切回会话或打开已有对话时的补充预测采样率，0 到 1 的数字，缺省为 1。设为 0 可单独关闭补充预测 |
| `prompt_version` | 可选的提示词版本号 |

启动器按[本机 app-server 版本](../README.md#取消预测与版本兼容)决定是否传递模型覆盖和取消中断参数。取消请求使用本机 `thread/sample/cancel`，中转站无需增加同名 HTTP 接口。支持 WebSocket 中断的中转站应按响应 ID 区分预测与主对话，收到上游确认后才报告中断成功。已提交的生成请求断线后不要自动重发。

两种预测共用配置接口，不需要额外的补充预测路由。发起 `thread/sample` 时，客户端会将 `prediction_trigger` 设为 `live` 或 `catch_up`。例如上面的配置会尝试每次实时预测，在返回时对尚未采样的最新合格回复以 50% 概率触发补充预测。普通模式使用内置的 100% / 50% 配置。

响应体上限为 96 KiB，最终提示词上限为 65536 个 UTF-16 代码单元。建议在 5 秒内返回。配置查询失败会使用普通模式。**若希望客户端跳过本轮预测，请返回 HTTP 200 和 `{"is_enabled":false}`。** 模型推理接口仍应在每次请求时独立校验权限，不能依赖客户端缓存控制权限。

## 3. 接入已有服务

下面的 Node.js 示例只使用标准 HTTP 请求和响应对象。将函数加入中转站，在通用 404 处理之前调用。复用现有的两个函数，`authenticateBearer(authorization)` 接收完整 Authorization 请求头并返回授权主体或空值，`canUseModel(principal, model)` 检查密钥分组、模型和映射目标的权限。

```js
export async function handlePredictionConfig(req, res, { authenticateBearer, canUseModel }) {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/v1/predictions/config') return false;

  function reply(status, body) {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store',
    });
    res.end(JSON.stringify(body));
    return true;
  }

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return reply(405, { error: 'method_not_allowed' });
  }

  try {
    const principal = await authenticateBearer(req.headers.authorization || '');
    if (!principal) return reply(401, { error: 'invalid_key' });

    const models = url.searchParams.getAll('model');
    if (models.length !== 1 || !/^[A-Za-z0-9_.:/-]{1,128}$/.test(models[0])) {
      return reply(400, { error: 'invalid_model' });
    }
    if (!(await canUseModel(principal, models[0]))) {
      return reply(403, { error: 'model_not_allowed' });
    }

    return reply(200, {
      is_enabled: true,
      prompt: '预测用户下一条消息，沿用其语言和语气。只给一条单行建议，最多 240 个字符。没有合适建议时将 suggestion 设为 null。',
      prediction_model: null,
      prediction_reasoning_effort: 'high',
      live_sample_rate: 1,
      catch_up_sample_rate: 0.5,
    });
  } catch {
    return reply(503, { error: 'prediction_config_unavailable' });
  }
}
```

在已有的异步请求处理函数中加入以下调用，其他路径仍走原来的处理逻辑。

```js
if (await handlePredictionConfig(req, res, { authenticateBearer, canUseModel })) return;
```

上面的静态配置已经可以启用增强模式。中转站也可以从自己的配置中心读取提示词，或复用随客户端发布的[内置配置快照](../scripts/composer-prediction/defaults.json)，补上 `is_enabled: true` 后返回。

### 可选的动态上游配置

已有独立 ChatGPT OAuth 账户管理能力的中转站，可以参考以下处理方式。仅提供普通 API Key 的中转站可以直接使用上面的静态方案。

1. 在当前 Key 授权范围内选择可用的上游账户，优先复用有效的会话路由。使用服务端已有的账户认证和代理配置。
2. 本项目配套中转站的实现向固定地址 `GET https://chatgpt.com/backend-api/wham/predictions/config` 查询配置。这是 ChatGPT 内部接口，可能变更。不要向上游转发客户端中转密钥、线程 ID、查询参数或聊天正文，也不要让客户端指定上游 URL。
3. 校验并只返回上表中的配置字段。不得将上游令牌、Cookie、账户 ID 或原始错误正文返回给客户端。如果服务端指定了未授权的预测模型，返回禁用。
4. 服务端可按账户和登录身份分别缓存配置，切换账户或重新绑定凭据时失效。即使命中缓存，也应重新校验当前 Key、分组与模型权限。没有可用配置时返回 503，或使用中转站维护的静态配置。

## 4. 转发预测请求与检查缓存

配置接口只决定启动器使用哪些参数。普通模式和增强模式都由本机 Codex 发送 Responses 请求。接入静态配置接口不会自动改变上游的缓存和计费方式。

- **识别预测** 检查 `x-codex-turn-metadata` 中的 `thread_source` 和 `turn_trigger`，两者均为 `composer_predictions`。用 `prediction_source_thread_id` 和 `prediction_source_turn_id` 关联来源回复。客户端提供的标识不能单独作为授权或减免用量的依据。
- **保持会话关联** 对已验证的同一来源，尽量沿用主对话的上游账户、模型和相同的输入前缀。保留父会话的 `prompt_cache_key` 和 `Session-Id`，预测分支使用独立的线程和轮次 ID。如果中转站重新分配上游标识，应使用已核验的上游父会话映射，并保持不同用户之间的隔离。
- **确认命中量** 在该次预测的 Responses 用量中查看 `usage.input_tokens_details.cached_tokens`。例如，`input_tokens` 为 10000、`cached_tokens` 为 8000，表示这次请求有 80% 的输入命中缓存。上游未返回该字段时，命中量未知。相同的缓存键不能保证命中，也不能证明整次预测免费。详见 [OpenAI 提示词缓存说明](https://developers.openai.com/api/docs/guides/prompt-caching)。

## 5. 联调与排错

将下例中的地址和模型替换为中转站实际允许的值，提前在本机环境中设置 `RELAY_API_KEY`。以下示例使用 Bash 或 zsh。

```sh
BASE_URL='https://relay.example/v1'
MODEL='demo-model'
curl -i --max-time 5 --get "${BASE_URL%/}/predictions/config" \
  --data-urlencode "model=$MODEL" \
  -H "Authorization: Bearer $RELAY_API_KEY" \
  -H 'Accept: application/json'
```

| 返回结果 | 预期行为 |
| --- | --- |
| 200，启用且配置有效 | 进入增强模式，按采样率使用配置，缓存 24 小时 |
| 200，禁用或模型被排除 | 跳过预测，缓存 24 小时 |
| 404 | 检查路径前缀、GET 路由和反向代理。客户端 24 小时内直接使用普通模式 |
| 400、401、403 | 分别检查模型参数、Bearer 密钥和分组权限。客户端 15 分钟后可重试 |
| 503、超时、非 JSON 或无效配置 | 暂用普通模式，15 分钟后可重试 |

**新增接口后仍显示普通模式**，可能是客户端记住了旧的 404。完全退出 Codex 和启动器，删除用户配置目录下的 `input-prediction-cache.json`，然后通过启动器重新打开。发送一条消息，保持窗口在前台且输入框为空。回复完成后，在菜单栏或托盘查看最近一次模式。服务端只在配置缓存未命中时看到 GET 请求。灰字是否出现还取决于采样率、模型响应和会话状态。
