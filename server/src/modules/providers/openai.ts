import { AppError } from '../../middleware/error-handler.js';
import type { ChatMessage, CompletionResult, ModelProvider, ProviderStatus } from './types.js';

interface OpenAiChoice {
  readonly message?: { readonly content?: unknown };
}

interface OpenAiResponse {
  readonly model?: unknown;
  readonly choices?: readonly OpenAiChoice[];
  readonly usage?: { readonly prompt_tokens?: unknown; readonly completion_tokens?: unknown };
}

/**
 * OpenAI 兼容适配器。
 * 事实约束：没有 `OPENAI_API_KEY` 时 isConfigured() 为 false，矩阵会把它标成 skipped，
 * 不会拿"假响应"凑一条通过记录。
 */
class OpenAiCompatibleProvider implements ModelProvider {
  constructor(
    readonly name: string,
    private readonly baseUrl: string | undefined,
    private readonly apiKey: string | undefined,
    readonly model: string,
  ) {}

  isConfigured(): boolean {
    return Boolean(this.baseUrl && this.apiKey);
  }

  status(): ProviderStatus {
    if (!this.baseUrl) return { name: this.name, model: this.model, configured: false, reason: '缺少 base url 环境变量' };
    if (!this.apiKey) return { name: this.name, model: this.model, configured: false, reason: '缺少 API key 环境变量' };
    return { name: this.name, model: this.model, configured: true, reason: 'ok' };
  }

  async complete(messages: readonly ChatMessage[]): Promise<CompletionResult> {
    if (!this.isConfigured() || !this.baseUrl || !this.apiKey) {
      throw new AppError(409, `${this.name} 未配置密钥，无法调用`, 'PROVIDER_NOT_CONFIGURED');
    }
    const startedAt = Date.now();
    const response = await fetch(`${this.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({ model: this.model, messages, temperature: 0.2 }),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new AppError(502, `${this.name} 调用失败（HTTP ${response.status}）：${text.slice(0, 200)}`, 'PROVIDER_ERROR');
    }

    const payload = (await response.json()) as OpenAiResponse;
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || content.trim().length === 0) {
      throw new AppError(502, `${this.name} 返回内容为空`, 'PROVIDER_EMPTY');
    }
    return {
      provider: this.name,
      model: typeof payload.model === 'string' ? payload.model : this.model,
      text: content,
      latencyMs: Date.now() - startedAt,
      usage: {
        promptTokens: typeof payload.usage?.prompt_tokens === 'number' ? payload.usage.prompt_tokens : null,
        completionTokens: typeof payload.usage?.completion_tokens === 'number' ? payload.usage.completion_tokens : null,
      },
    };
  }
}

/** 首发只接 OpenAI 兼容端点；扩到其他厂商时只需在此追加同名构造即可。 */
export function listProviders(): readonly OpenAiCompatibleProvider[] {
  return [
    new OpenAiCompatibleProvider(
      'openai-compatible',
      process.env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1',
      process.env.OPENAI_API_KEY?.trim(),
      process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini',
    ),
  ];
}

export function providerStatuses(): readonly ProviderStatus[] {
  return listProviders().map((provider) => provider.status());
}

export function getProvider(name: string): OpenAiCompatibleProvider {
  const provider = listProviders().find((item) => item.name === name);
  if (!provider) throw new AppError(400, `未知模型供应商：${name}`, 'PROVIDER_UNKNOWN');
  return provider;
}
