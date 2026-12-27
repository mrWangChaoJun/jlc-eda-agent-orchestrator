export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

export interface CompletionUsage {
  readonly promptTokens: number | null;
  readonly completionTokens: number | null;
}

export interface CompletionResult {
  readonly provider: string;
  readonly model: string;
  readonly text: string;
  readonly latencyMs: number;
  readonly usage: CompletionUsage;
}

export interface ModelProvider {
  readonly name: string;
  readonly model: string;
  /** 是否具备调用条件（有 key 且有 base url）；没有就跳过，而不是伪造结果。 */
  isConfigured(): boolean;
  complete(messages: readonly ChatMessage[]): Promise<CompletionResult>;
}

export interface ProviderStatus {
  readonly name: string;
  readonly model: string;
  readonly configured: boolean;
  readonly reason: string;
}
