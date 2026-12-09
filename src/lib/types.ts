export type Severity = 'BREAKING' | 'RISKY' | 'SAFE';

export type ColumnOrigin = 'ddl' | 'yaml' | 'select';

export interface ColumnDef {
  name: string;
  dataType: string | null;
  nullable: boolean | null;
  primaryKey: boolean;
  unique: boolean;
  acceptedValues: string[] | null;
  /** Selected expression, normalized, when the column comes from a SELECT list. */
  expr: string | null;
  origin: ColumnOrigin;
}

export interface TableDef {
  name: string;
  columns: Map<string, ColumnDef>;
  contractEnforced: boolean;
  contractExplicit: boolean;
}

export interface SchemaSnapshot {
  tables: Map<string, TableDef>;
}

export interface Finding {
  id: string;
  rule: string;
  severity: Severity;
  table: string;
  column: string | null;
  before: string;
  after: string;
  message: string;
  contractBreak: boolean;
}

export type NodeType = 'model' | 'job' | 'dashboard' | 'export' | 'ml_model' | string;

export interface LineageNode {
  id: string;
  type: NodeType;
  owner: string;
  dependsOn: string[];
  usesColumns: Map<string, string[]>;
}

export interface LineageGraph {
  nodes: Map<string, LineageNode>;
}

export interface Impact {
  nodeId: string;
  nodeType: string;
  owner: string;
  /** Minimum hops from the changed model. */
  depth: number;
  /** Direct column hit is stronger than merely being downstream of the change. */
  reason: 'direct column hit' | 'downstream of change';
  /** Worst severity among findings that reach this node. */
  severity: Severity;
  /** Short labels for each change that reaches this node. */
  changes: string[];
}

export interface NotifyGroup {
  owner: string;
  /** Node ids this owner is responsible for, among affected nodes. */
  nodes: string[];
  /** Worst severity among that owner's affected nodes. */
  severity: Severity;
}

export interface Brief {
  verdict: 'BLOCK MERGE' | 'REVIEW' | 'SAFE TO MERGE' | null;
  headline: string | null;
  generatedAt: string;
  findings: Finding[];
  impacts: Impact[];
  impactNote: string | null;
  notify: NotifyGroup[];
  steps: string[];
  counts: { breaking: number; risky: number; safe: number };
}

export function emptySnapshot(): SchemaSnapshot {
  return { tables: new Map() };
}

export function emptyTable(name: string): TableDef {
  return {
    name,
    columns: new Map(),
    contractEnforced: false,
    contractExplicit: false,
  };
}
