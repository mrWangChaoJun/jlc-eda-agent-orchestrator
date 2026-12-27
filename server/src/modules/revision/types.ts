export interface NetlistPin {
  readonly designator: string;
  readonly pin: string;
  readonly net: string;
}

export interface NetlistSnapshot {
  readonly components: ReadonlyMap<string, { readonly footprint: string; readonly pins: ReadonlyMap<string, string> }>;
  readonly netMembers: ReadonlyMap<string, readonly string[]>;
}

export interface NetlistDiff {
  readonly componentsAdded: readonly string[];
  readonly componentsRemoved: readonly string[];
  readonly footprintChanged: readonly { readonly designator: string; readonly before: string; readonly after: string }[];
  readonly netsAdded: readonly string[];
  readonly netsRemoved: readonly string[];
  readonly netMembersChanged: readonly {
    readonly net: string;
    readonly added: readonly string[];
    readonly removed: readonly string[];
  }[];
  readonly pinNetChanged: readonly {
    readonly designator: string;
    readonly pin: string;
    readonly before: string;
    readonly after: string;
  }[];
  readonly summary: {
    readonly changed: boolean;
    readonly changeCount: number;
  };
}

export interface LockedConstraintRow {
  readonly kind: string;
  readonly targetRef: string;
  readonly payload: Record<string, unknown>;
  readonly locked: boolean;
}

export interface ConstraintConflict {
  readonly kind: string;
  readonly targetRef: string;
  readonly expected: unknown;
  readonly actual: unknown;
  readonly reason: string;
}
