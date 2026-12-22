export function createModel(profile) {
  const {
    provider, model, version = 'unspecified', baseURL,
    apiKeyEnv, apiKey: explicitKey, temperature = 0.2, maxTokens = 2048, timeoutMs = 60000,
  } = profile;
  if (!baseURL || !model) throw new Error('model profile requires baseURL and model');
  const apiKey = explicitKey ?? (apiKeyEnv ? process.env[apiKeyEnv] : undefined);
  if (!apiKey && !profile.allowAnonymous) throw new Error(`missing API key in env: ${apiKeyEnv}`);
  const url = `${baseURL.replace(/\/+$/, '')}/chat/completions`;

  return {
    info: { provider, model, version, baseURL, apiKeyEnv },
    async chat(messages) {
      const headers = { 'content-type': 'application/json' };
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({ model, messages, temperature, max_tokens: maxTokens }),
          signal: controller.signal,
        });
        const text = await response.text();
        if (!response.ok) {
          const safe = apiKey ? text.replaceAll(apiKey, '[REDACTED]') : text;
          throw new Error(`HTTP ${response.status}: ${safe.slice(0, 500)}`);
        }
        const data = JSON.parse(text);
        const message = data.choices?.[0]?.message;
        if (!message?.content) throw new Error('empty model response');
        return { content: message.content, resolvedModel: data.model || model, usage: data.usage || null };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function parseAction(content) {
  const text = content.replace(/^[\s\S]*?```(?:json)?\s*/, '').replace(/\s*```[\s\S]*$/, '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const action = JSON.parse(text.slice(start, end + 1));
    return action && typeof action === 'object' && typeof action.tool === 'string' ? action : null;
  } catch {
    return null;
  }
}
