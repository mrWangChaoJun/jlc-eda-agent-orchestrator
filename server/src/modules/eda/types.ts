// EDA 桥接层的公共类型：只描述 CLI 信封与会话登记，不引入第三方校验库。

/** CLI 每条命令向 stdout 输出的 JSON 信封；ok 只代表代码跑通，不代表业务成功。 */
export interface EdaEnvelope<T> {
  readonly ok: boolean;
  readonly value?: T;
  readonly error?: EdaEnvelopeError;
  readonly logs?: readonly unknown[];
  readonly durationMs?: number;
}

export interface EdaEnvelopeError {
  readonly code?: string;
  readonly message?: string;
  readonly cause?: unknown;
}

/** 由 `--help` 文本解析出的命令树节点。 */
export interface EdaCommandNode {
  readonly name: string;
  readonly summary: string;
  readonly kind: 'command' | 'group';
  readonly children: readonly EdaCommandNode[];
}

export interface EdaCommandTree {
  readonly version: string;
  readonly commands: readonly EdaCommandNode[];
  readonly capturedAt: string;
}
