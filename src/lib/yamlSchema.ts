import { parse as parseYaml } from 'yaml';
import { normalizeIdent, normalizeType } from './sqlParser';
import { emptySnapshot, emptyTable, type ColumnDef, type SchemaSnapshot } from './types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function readAccepted(entry: unknown): string[] | null {
  if (!isRecord(entry)) return null;
  const block = entry.accepted_values ?? entry.acceptedValues;
  if (!isRecord(block)) return null;
  const values = block.values;
  if (!Array.isArray(values)) return null;
  return values.map((v) => String(v));
}

function parseColumn(raw: unknown): ColumnDef | null {
  if (!isRecord(raw) || typeof raw.name !== 'string') return null;
  const name = normalizeIdent(raw.name);
  if (!name) return null;
  let nullable: boolean | null = true;
  let primaryKey = false;
  let unique = false;
  let accepted: string[] | null = null;

  for (const constraint of asArray(raw.constraints)) {
    if (typeof constraint === 'string') {
      const kind = constraint.toLowerCase();
      if (kind === 'not_null' || kind === 'not null') nullable = false;
      if (kind === 'primary_key' || kind === 'primary key') {
        primaryKey = true;
        nullable = false;
      }
      if (kind === 'unique') unique = true;
      continue;
    }
    if (!isRecord(constraint)) continue;
    const kind = String(constraint.type ?? '').toLowerCase();
    if (kind === 'not_null' || kind === 'not null') nullable = false;
    if (kind === 'primary_key' || kind === 'primary key') {
      primaryKey = true;
      nullable = false;
    }
    if (kind === 'unique') unique = true;
  }

  const tests = [...asArray(raw.tests), ...asArray(raw.data_tests)];
  for (const test of tests) {
    if (typeof test === 'string') {
      const kind = test.toLowerCase();
      if (kind === 'not_null') nullable = false;
      if (kind === 'unique') unique = true;
      continue;
    }
    if (!isRecord(test)) continue;
    if ('not_null' in test) nullable = false;
    if ('unique' in test) unique = true;
    const values = readAccepted(test);
    if (values) accepted = values;
  }

  const dataType =
    typeof raw.data_type === 'string'
      ? normalizeType(raw.data_type)
      : typeof raw.dataType === 'string'
        ? normalizeType(raw.dataType)
        : null;

  return {
    name,
    dataType,
    nullable,
    primaryKey,
    unique,
    acceptedValues: accepted,
    expr: null,
    origin: 'yaml',
  };
}

function contractOf(model: Record<string, unknown>): { explicit: boolean; enforced: boolean } {
  const config = isRecord(model.config) ? model.config : null;
  const contract = config && isRecord(config.contract) ? config.contract : null;
  if (!contract || !('enforced' in contract)) return { explicit: false, enforced: false };
  return { explicit: true, enforced: contract.enforced === true };
}

export function parseDbtSchemaYaml(text: string): SchemaSnapshot {
  const snapshot = emptySnapshot();
  const doc = parseYaml(text) as unknown;
  if (!isRecord(doc)) return snapshot;
  for (const model of asArray(doc.models)) {
    if (!isRecord(model) || typeof model.name !== 'string') continue;
    const table = emptyTable(normalizeIdent(model.name));
    const contract = contractOf(model);
    table.contractExplicit = contract.explicit;
    table.contractEnforced = contract.enforced;
    for (const colRaw of asArray(model.columns)) {
      const col = parseColumn(colRaw);
      if (col) table.columns.set(col.name, col);
    }
    snapshot.tables.set(table.name, table);
  }
  return snapshot;
}

export function looksLikeYamlSchema(text: string): boolean {
  return /^\s*(version|models)\s*:/m.test(text);
}
