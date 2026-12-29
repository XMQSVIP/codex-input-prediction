import defaults from './defaults.json' with { type: 'json' };

export const validModel = (id) => typeof id === 'string' && /^[A-Za-z0-9_.:/-]{1,128}$/.test(id);
// The thread can use a different provider from the global default. Resolve
// only its exact table key; never guess by display name or use another key.
export function selectProvider(data, name, getenv) {
  if (typeof name !== 'string' || !name.trim()) return null;
  const providers = data?.model_providers;
  if (!providers || !Object.hasOwn(providers, name)) return null;
  const p = providers[name];
  if (!p || p.requires_openai_auth || (p.wire_api ?? 'responses') !== 'responses') return null;
  const { base_url: base, experimental_bearer_token: token, env_key: keyName } = p;
  if (typeof base !== 'string' || (token && keyName)) return null;
  const key = token || (typeof keyName === 'string' && getenv(keyName));
  if (typeof key !== 'string' || !key || /\s/.test(key)) return null;
  return { name, base, key, model: data.model };
}

// Strip unknown fields before sending anything into the renderer, including
// when the configured server is an older gateway returning unrelated JSON.
export function normalize(raw, model) {
  if (raw?.is_enabled === false) return { enabled: false };
  if (raw?.is_enabled !== true) return null;
  const blocked = raw.unsupported_models ?? [];
  if (!Array.isArray(blocked)) return null;
  if (blocked.includes(model)) return { enabled: false };
  const rate = raw.live_sample_rate ?? 1;
  const catchUpRate = raw.catch_up_sample_rate ?? 1;
  if (![rate, catchUpRate].every((r) => Number.isFinite(r) && r >= 0 && r <= 1)) return null;
  const override = raw.prediction_model || undefined;
  if (override && !validModel(override)) return null;
  const effort = raw.prediction_reasoning_effort || undefined;
  if (
    effort &&
    !['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'disabled'].includes(
      effort,
    )
  )
    return null;
  let prompt = raw.prompt_with_schema;
  if (typeof prompt !== 'string' || !prompt.trim()) {
    if (typeof raw.prompt !== 'string' || !raw.prompt.trim()) return null;
    const schema = {
      type: 'object',
      properties: { suggestion: { type: ['string', 'null'] } },
      required: ['suggestion'],
      additionalProperties: false,
    };
    prompt =
      raw.prompt + '\n\nReturn only JSON matching this schema: ' + JSON.stringify(schema) + '.';
  }
  if (prompt.length > 65536) return null;
  return { enabled: true, rate, catchUpRate, prompt, model: override, effort };
}

export const fallback = normalize({ ...defaults, is_enabled: true });
