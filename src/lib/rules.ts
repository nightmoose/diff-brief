import type { ColumnDef, Finding, SchemaSnapshot, Severity, TableDef } from './types';

const SEVERITY_RANK: Record<Severity, number> = { BREAKING: 0, RISKY: 1, SAFE: 2 };

export function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const row = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = row[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + cost);
      prev = tmp;
    }
  }
  return row[n];
}

/** Classic Levenshtein ratio: (len(a)+len(b)-distance)/(len(a)+len(b)). */
export function levenshteinRatio(a: string, b: string): number {
  if (a.length === 0 && b.length === 0) return 1;
  const dist = levenshtein(a, b);
  return (a.length + b.length - dist) / (a.length + b.length);
}

type TypeKind =
  | { family: 'int'; rank: number }
  | { family: 'float'; rank: number }
  | { family: 'string'; kind: 'bounded'; length: number } 
  | { family: 'string'; kind: 'text' }
  | { family: 'temporal'; rank: number }
  | { family: 'numeric'; precision: number; scale: number }
  | { family: 'numeric-open' }
  | { family: 'boolean' }
  | { family: 'other'; raw: string };

function classify(type: string): TypeKind {
  if (/^(tinyint|smallint|int|bigint)$/.test(type)) {
    const rank = type === 'tinyint' ? 1 : type === 'smallint' ? 2 : type === 'int' ? 3 : 4;
    return { family: 'int', rank };
  }
  if (type === 'float' || type === 'double') {
    return { family: 'float', rank: type === 'float' ? 1 : 2 };
  }
  const varchar = /^(varchar|char)\((\d+)\)$/.exec(type);
  if (varchar) return { family: 'string', kind: 'bounded', length: Number(varchar[2]) };
  if (type === 'text' || type === 'varchar' || type === 'char' || type === 'string') {
    return { family: 'string', kind: 'text' };
  }
  if (type === 'date') return { family: 'temporal', rank: 1 };
  if (type === 'timestamp') return { family: 'temporal', rank: 2 };
  const numeric = /^numeric\((\d+),(\d+)\)$/.exec(type);
  if (numeric) return { family: 'numeric', precision: Number(numeric[1]), scale: Number(numeric[2]) };
  if (type === 'numeric') return { family: 'numeric-open' };
  if (type === 'boolean') return { family: 'boolean' };
  return { family: 'other', raw: type };
}

export type TypeChange = 'same' | 'widening' | 'narrowing' | 'family';

export function classifyTypeChange(before: string, after: string): TypeChange {
  if (before === after) return 'same';
  const a = classify(before);
  const b = classify(after);
  if (a.family !== b.family) return 'family';
  if (a.family === 'int' && b.family === 'int') {
    if (a.rank === b.rank) return 'same';
    return b.rank > a.rank ? 'widening' : 'narrowing';
  }
  if (a.family === 'float' && b.family === 'float') {
    if (a.rank === b.rank) return 'same';
    return b.rank > a.rank ? 'widening' : 'narrowing';
  }
  if (a.family === 'temporal' && b.family === 'temporal') {
    if (a.rank === b.rank) return 'same';
    return b.rank > a.rank ? 'widening' : 'narrowing';
  }
  if (a.family === 'string' && b.family === 'string') {
    if (a.kind === 'text' && b.kind === 'text') return 'same';
    if (a.kind === 'bounded' && b.kind === 'text') return 'widening';
    if (a.kind === 'text' && b.kind === 'bounded') return 'narrowing';
    if (a.kind === 'bounded' && b.kind === 'bounded') {
      if (a.length === b.length) return 'same';
      return b.length > a.length ? 'widening' : 'narrowing';
    }
  }
  if (a.family === 'numeric' && b.family === 'numeric') {
    if (b.precision < a.precision || b.scale < a.scale) return 'narrowing';
    if (b.precision > a.precision || b.scale > a.scale) return 'widening';
    return 'same';
  }
  if (a.family === 'numeric-open' && b.family === 'numeric-open') return 'same';
  if (a.family === 'boolean' && b.family === 'boolean') return 'same';
  if (a.family === 'other' && b.family === 'other') return a.raw === b.raw ? 'same' : 'family';
  return 'family';
}

interface Pair {
  before: ColumnDef;
  after: ColumnDef;
}

function sameType(a: ColumnDef, b: ColumnDef): boolean {
  if (a.dataType && b.dataType) return a.dataType === b.dataType;
  return !a.dataType && !b.dataType;
}

function pairRenames(before: ColumnDef[], after: ColumnDef[]): Pair[] {
  const usedB = new Set<string>();
  const usedA = new Set<string>();
  const pairs: Pair[] = [];

  const exprCandidates: { b: ColumnDef; a: ColumnDef }[] = [];
  for (const b of before) {
    if (!b.expr) continue;
    for (const a of after) {
      if (a.expr && a.expr === b.expr && a.name !== b.name) exprCandidates.push({ b, a });
    }
  }
  const takenExprB = new Set<string>();
  const takenExprA = new Set<string>();
  for (const candidate of exprCandidates) {
    if (takenExprB.has(candidate.b.name) || takenExprA.has(candidate.a.name)) continue;
    takenExprB.add(candidate.b.name);
    takenExprA.add(candidate.a.name);
    usedB.add(candidate.b.name);
    usedA.add(candidate.a.name);
    pairs.push({ before: candidate.b, after: candidate.a });
  }

  const scored: { b: ColumnDef; a: ColumnDef; ratio: number }[] = [];
  for (const b of before) {
    if (usedB.has(b.name)) continue;
    for (const a of after) {
      if (usedA.has(a.name)) continue;
      if (!sameType(b, a)) continue;
      const ratio = levenshteinRatio(b.name, a.name);
      if (ratio >= 0.5) scored.push({ b, a, ratio });
    }
  }
  scored.sort((x, y) => y.ratio - x.ratio || x.b.name.localeCompare(y.b.name));
  for (const candidate of scored) {
    if (usedB.has(candidate.b.name) || usedA.has(candidate.a.name)) continue;
    usedB.add(candidate.b.name);
    usedA.add(candidate.a.name);
    pairs.push({ before: candidate.b, after: candidate.a });
  }
  return pairs;
}

function makeFinding(
  partial: Omit<Finding, 'id' | 'contractBreak'> & { contractBreak?: boolean },
): Finding {
  const contractBreak = partial.contractBreak ?? false;
  return {
    ...partial,
    message: partial.message,
    contractBreak,
    id: [partial.rule, partial.table, partial.column ?? '', partial.before, partial.after].join(':'),
  };
}

function contractOn(before: TableDef | undefined, after: TableDef | undefined): boolean {
  return Boolean(before?.contractEnforced || after?.contractEnforced);
}

export function compareSchemas(before: SchemaSnapshot, after: SchemaSnapshot): Finding[] {
  const findings: Finding[] = [];

  for (const [name, beforeTable] of before.tables) {
    const afterTable = after.tables.get(name);
    if (!afterTable) {
      findings.push(
        makeFinding({
          rule: 'table_dropped',
          severity: 'BREAKING',
          table: name,
          column: null,
          before: name,
          after: '(dropped)',
          message: `Dropped table ${name}`,
          contractBreak: beforeTable.contractEnforced,
        }),
      );
      continue;
    }
    findings.push(...compareTable(beforeTable, afterTable));
  }

  for (const [name, afterTable] of after.tables) {
    if (before.tables.has(name)) continue;
    for (const col of afterTable.columns.values()) {
      const risky = afterTable.contractEnforced;
      findings.push(
        makeFinding({
          rule: 'column_added',
          severity: risky ? 'RISKY' : 'SAFE',
          table: name,
          column: col.name,
          before: '(absent)',
          after: col.dataType ?? col.name,
          message: risky
            ? `Added column ${col.name} on a model with an enforced contract`
            : `Added column ${col.name}`,
        }),
      );
    }
  }

  findings.sort((a, b) => {
    const rank = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (rank !== 0) return rank;
    return (
      a.table.localeCompare(b.table) ||
      (a.column ?? '').localeCompare(b.column ?? '') ||
      a.rule.localeCompare(b.rule)
    );
  });
  return findings;
}

function compareTable(before: TableDef, after: TableDef): Finding[] {
  const findings: Finding[] = [];
  const enforced = contractOn(before, after);

  if (before.contractEnforced && after.contractExplicit && !after.contractEnforced) {
    findings.push(
      makeFinding({
        rule: 'contract_enforced_turned_off',
        severity: 'RISKY',
        table: before.name,
        column: null,
        before: 'enforced: true',
        after: 'enforced: false',
        message: `Contract enforcement turned off on ${before.name}`,
      }),
    );
  }

  const beforeCols = [...before.columns.values()];
  const afterCols = [...after.columns.values()];
  const matchedBefore = new Set<string>();
  const matchedAfter = new Set<string>();

  for (const col of beforeCols) {
    const other = after.columns.get(col.name);
    if (!other) continue;
    matchedBefore.add(col.name);
    matchedAfter.add(col.name);
    findings.push(...compareColumn(before.name, col, other, enforced));
  }

  const unmatchedBefore = beforeCols.filter((c) => !matchedBefore.has(c.name));
  const unmatchedAfter = afterCols.filter((c) => !matchedAfter.has(c.name));
  const renames = pairRenames(unmatchedBefore, unmatchedAfter);
  const renamedBefore = new Set(renames.map((p) => p.before.name));
  const renamedAfter = new Set(renames.map((p) => p.after.name));

  for (const pair of renames) {
    findings.push(
      makeFinding({
        rule: 'column_renamed',
        severity: 'BREAKING',
        table: before.name,
        column: pair.after.name,
        before: pair.before.name,
        after: pair.after.name,
        message: `Renamed ${pair.before.name} -> ${pair.after.name}`,
        contractBreak: enforced,
      }),
    );
    findings.push(...compareColumn(before.name, pair.before, pair.after, enforced));
  }

  const beforePk = pkSet(before, new Map(renames.map((p) => [p.before.name, p.after.name])));
  const afterPk = pkSet(after, new Map());
  if (!sameSet(beforePk, afterPk)) {
    findings.push(
      makeFinding({
        rule: 'primary_key_changed',
        severity: 'BREAKING',
        table: before.name,
        column: null,
        before: [...beforePk].sort().join(', ') || '(none)',
        after: [...afterPk].sort().join(', ') || '(none)',
        message: `Primary key changed on ${before.name}`,
        contractBreak: enforced,
      }),
    );
  }

  for (const col of unmatchedBefore) {
    if (renamedBefore.has(col.name)) continue;
    findings.push(
      makeFinding({
        rule: 'column_dropped',
        severity: 'BREAKING',
        table: before.name,
        column: col.name,
        before: col.dataType ?? col.name,
        after: '(dropped)',
        message: `Dropped column ${col.name}`,
        contractBreak: enforced,
      }),
    );
  }

  for (const col of unmatchedAfter) {
    if (renamedAfter.has(col.name)) continue;
    const risky = after.contractEnforced;
    findings.push(
      makeFinding({
        rule: 'column_added',
        severity: risky ? 'RISKY' : 'SAFE',
        table: before.name,
        column: col.name,
        before: '(absent)',
        after: col.dataType ?? col.name,
        message: risky
          ? `Added column ${col.name} on a model with an enforced contract`
          : `Added column ${col.name}`,
      }),
    );
  }

  return findings;
}

function pkSet(table: TableDef, rename: Map<string, string>): Set<string> {
  const set = new Set<string>();
  for (const col of table.columns.values()) {
    if (!col.primaryKey) continue;
    set.add(rename.get(col.name) ?? col.name);
  }
  return set;
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
}

function compareColumn(table: string, before: ColumnDef, after: ColumnDef, enforced: boolean): Finding[] {
  const findings: Finding[] = [];
  const column = after.name;

  if (before.dataType && after.dataType) {
    const change = classifyTypeChange(before.dataType, after.dataType);
    if (change !== 'same') {
      const breaking = change === 'narrowing' || change === 'family';
      const verb = change === 'widening' ? 'widened' : change === 'narrowing' ? 'narrowed' : 'changed';
      findings.push(
        makeFinding({
          rule: 'type_changed',
          severity: breaking ? 'BREAKING' : 'RISKY',
          table,
          column,
          before: before.dataType,
          after: after.dataType,
          message: `Type ${verb} from ${before.dataType} to ${after.dataType}`,
          contractBreak: breaking && enforced,
        }),
      );
    }
  }

  if (before.nullable !== null && after.nullable !== null && before.nullable !== after.nullable) {
    if (before.nullable && !after.nullable) {
      findings.push(
        makeFinding({
          rule: 'nullability_tightened',
          severity: 'RISKY',
          table,
          column,
          before: 'nullable',
          after: 'not null',
          message: `Nullability tightened on ${column}`,
        }),
      );
    } else if (!before.nullable && after.nullable) {
      const keyed = before.primaryKey || after.primaryKey || before.unique || after.unique;
      findings.push(
        makeFinding({
          rule: 'nullability_loosened',
          severity: keyed ? 'RISKY' : 'SAFE',
          table,
          column,
          before: 'not null',
          after: 'nullable',
          message: `Nullability loosened on ${column}`,
        }),
      );
    }
  }

  if (before.unique && !after.unique) {
    findings.push(
      makeFinding({
        rule: 'unique_test_removed',
        severity: 'RISKY',
        table,
        column,
        before: 'unique',
        after: '(no unique test)',
        message: `Unique test removed on ${column}`,
      }),
    );
  }

  if (before.acceptedValues || after.acceptedValues) {
    const prev = new Set(before.acceptedValues ?? []);
    const next = new Set(after.acceptedValues ?? []);
    const removed = [...prev].filter((v) => !next.has(v));
    const added = [...next].filter((v) => !prev.has(v));
    if (removed.length > 0) {
      findings.push(
        makeFinding({
          rule: 'accepted_values_removed_value',
          severity: 'BREAKING',
          table,
          column,
          before: [...prev].join(', '),
          after: [...next].join(', ') || '(none)',
          message: `Removed accepted values: ${removed.join(', ')}`,
          contractBreak: enforced,
        }),
      );
    }
    if (added.length > 0) {
      findings.push(
        makeFinding({
          rule: 'accepted_values_added_value',
          severity: 'RISKY',
          table,
          column,
          before: [...prev].join(', ') || '(none)',
          after: [...next].join(', '),
          message: `Added accepted values: ${added.join(', ')}`,
        }),
      );
    }
  }

  return findings;
}

export function severityRank(severity: Severity): number {
  return SEVERITY_RANK[severity];
}
