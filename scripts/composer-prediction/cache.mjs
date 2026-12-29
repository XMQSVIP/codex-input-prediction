import { normalize } from './settings.mjs';

const day = 24 * 60 * 60 * 1000;
const retry = 15 * 60 * 1000;

// Revalidate disk data with the same field allowlist used for HTTP responses.
function restore(text) {
  const record = JSON.parse(text);
  if (record?.version !== 1 || !Number.isSafeInteger(record.at)) return null;
  const { scope, at, kind, config } = record;
  if (kind === 'missing' || kind === 'temporary') return { scope, at, kind, config: null };
  if (kind !== 'configured' || !config) return null;
  // Older launchers discarded the server's catch-up rate. Refresh these
  // positive entries once, retaining cached failures and explicit opt-outs.
  if (config.enabled && config.catchUpRate == null) return null;
  const clean = normalize({
    is_enabled: config.enabled,
    prompt_with_schema: config.prompt,
    live_sample_rate: config.rate,
    catch_up_sample_rate: config.catchUpRate,
    prediction_model: config.model,
    prediction_reasoning_effort: config.effort,
  });
  return clean && { scope, at, kind, config: clean };
}

function reflects(config, value) {
  return value && (config?.prompt?.includes(value) || config?.model?.includes(value));
}

// Cache only the last active combination. Switching away and back triggers a
// fresh lookup, and a late result from the old combination cannot replace it.
export function createConfigCache({ digest, load, save, now = () => Date.now() }) {
  let entry, pending;
  return async function lookup(local, model, threadId, signal, request) {
    if (signal?.aborted) return null;
    const scope = digest(JSON.stringify([local.name, local.root, local.key, model]));
    if (entry === undefined) {
      try {
        entry = restore(load());
      } catch {
        entry = null;
      }
    }
    if (scope && entry?.scope === scope && !reflects(entry.config, local.key)) {
      const age = now() - entry.at;
      if (age >= 0 && age < (entry.kind === 'temporary' ? retry : day)) return entry.config;
    }
    entry = null;
    if (scope && pending?.scope === scope) {
      pending.signals.push(signal);
      return pending.promise;
    }
    const job = { scope, signals: [signal] };
    pending = job;
    job.promise = (async () => {
      let kind = 'temporary',
        config = null;
      try {
        const response = await request();
        if (response?.status === 404) kind = 'missing';
        if (response?.status === 200 && response.body) {
          const clean = normalize(JSON.parse(response.body), model);
          if (clean && !reflects(clean, local.key) && !reflects(clean, threadId)) {
            kind = 'configured';
            config = clean;
          }
        }
      } catch {
        /* Unreachable or malformed responses use the short retry interval. */
      }
      if (pending !== job) return config;
      pending = undefined;
      if (job.signals.every((s) => s?.aborted)) return null;
      if (scope) {
        entry = { scope, at: now(), kind, config };
        try {
          save(JSON.stringify({ version: 1, ...entry }));
        } catch {
          /* Keep the memory cache. */
        }
      }
      return config;
    })();
    return job.promise;
  };
}
