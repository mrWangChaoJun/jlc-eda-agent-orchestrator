export type CheckKind = 'format' | 'erc' | 'drc' | 'netcheck';

export interface Violation {
  readonly severity: 'error' | 'warning' | 'info';
  readonly code: string;
  readonly message: string;
  /** 出错对象引用：网络名、图页、元件位号等，便于定位。 */
  readonly ref?: string;
}

export interface CheckSection {
  readonly kind: CheckKind;
  readonly ok: boolean;
  readonly checkedAt: string;
  readonly violations: readonly Violation[];
  /** 各检查自己的计数与原始摘要，报告里原样保留，不做二次加工。 */
  readonly detail: Record<string, unknown>;
}

export interface CheckReport {
  readonly taskId: string;
  readonly generatedAt: string;
  readonly sections: readonly CheckSection[];
  readonly summary: {
    readonly ok: boolean;
    readonly checked: readonly CheckKind[];
    readonly skipped: readonly CheckKind[];
    readonly errorCount: number;
    readonly warningCount: number;
  };
}

export interface RunChecksInput {
  readonly taskId: string;
  readonly kinds: readonly CheckKind[];
  readonly sourceFile?: string | undefined;
  readonly sessionId?: string | undefined;
  readonly documentUuid?: string | undefined;
  readonly pcbDocumentUuid?: string | undefined;
  readonly netlistArtifactId?: string | undefined;
}
