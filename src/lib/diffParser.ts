import { parseSqlFile } from './sqlParser';
import { looksLikeYamlSchema, parseDbtSchemaYaml } from './yamlSchema';
import {
  emptySnapshot,
  type ColumnDef,
  type SchemaSnapshot,
  type TableDef,
} from './types';

export interface DiffFile {
  path: string;
  status: 'modified' | 'added' | 'deleted';
  before: string;
  after: string;
}

export function parseUnifiedDiff(diffText: string): DiffFile[] {
  const text = diffText.replace(/\r\n/g, '\n');
  const chunks = text.split(/^diff --git .+$/m).slice(1);
  const headers = text.match(/^diff --git .+$/gm) ?? [];
  if (chunks.length === 0 && /^---\s+/m.test(text)) {
    return [parseFileBlock(text, '')];
  }
  return chunks.map((chunk, i) => parseFileBlock(chunk, headers[i] ?? ''));
}

function parseFileBlock(chunk: string, header: string): DiffFile {
  const oldLine = /^---\s+(\S+)/m.exec(chunk);
  const newLine = /^\+\+\+\s+(\S+)/m.exec(chunk);
  const oldPath = stripPrefix(oldLine?.[1] ?? '');
  const newPath = stripPrefix(newLine?.[1] ?? '');
  const gitPaths = /^diff --git a\/(\S+) b\/(\S+)/.exec(header);
  let path = newPath && newPath !== '/dev/null' ? newPath : oldPath;
  if ((!path || path === '/dev/null') && gitPaths) path = gitPaths[2];
  const deleted = newPath === '/dev/null';
  const added = oldPath === '/dev/null';
  const beforeLines: string[] = [];
  const afterLines: string[] = [];
  const lines = chunk.split('\n');
  for (const line of lines) {
    if (line.startsWith('diff --git') || line.startsWith('index ') || line.startsWith('---') || line.startsWith('+++') || line.startsWith('@@') || line.startsWith('\\')) {
      continue;
    }
    if (!line.startsWith('+') && !line.startsWith('-') && !line.startsWith(' ')) continue;
    const prefix = line[0];
    const rest = line.slice(1);
    if (prefix === ' ' || prefix === '-') beforeLines.push(rest);
    if (prefix === ' ' || prefix === '+') afterLines.push(rest);
  }
  return {
    path: path || 'unknown',
    status: deleted ? 'deleted' : added ? 'added' : 'modified',
    before: deleted || !added ? beforeLines.join('\n') : '',
    after: added || !deleted ? afterLines.join('\n') : '',
  };
}

function stripPrefix(path: string): string {
  if (path === '/dev/null') return path;
  return path.replace(/^(a|b)\//, '');
}

function isSchemaPath(path: string): boolean {
  return /\.(sql|ya?ml)$/i.test(path);
}

export function parseSchemaText(text: string, filename = ''): SchemaSnapshot {
  const trimmed = text.trim();
  if (!trimmed) return emptySnapshot();
  const sqlName = /\.sql$/i.test(filename);
  if (/create\s+(or\s+replace\s+)?table/i.test(trimmed)) {
    return parseSqlFile(trimmed, sqlName ? filename : `${filename || 'query'}.sql`);
  }
  if (/\.ya?ml$/i.test(filename) || looksLikeYamlSchema(trimmed)) {
    return parseDbtSchemaYaml(trimmed);
  }
  if (sqlName || /\bselect\b/i.test(trimmed)) {
    return parseSqlFile(trimmed, sqlName ? filename : 'query.sql');
  }
  return emptySnapshot();
}

export function snapshotFromDiff(diffText: string): { before: SchemaSnapshot; after: SchemaSnapshot } {
  const before = emptySnapshot();
  const after = emptySnapshot();
  for (const file of parseUnifiedDiff(diffText)) {
    if (!isSchemaPath(file.path)) continue;
    if (file.status !== 'added') mergeInto(before, parseSchemaText(file.before, file.path));
    if (file.status !== 'deleted') mergeInto(after, parseSchemaText(file.after, file.path));
  }
  return { before, after };
}

export function mergeInto(target: SchemaSnapshot, extra: SchemaSnapshot): void {
  for (const [name, table] of extra.tables) {
    const existing = target.tables.get(name);
    if (!existing) {
      target.tables.set(name, cloneTable(table));
      continue;
    }
    if (table.contractExplicit) {
      existing.contractExplicit = true;
      existing.contractEnforced = table.contractEnforced;
    }
    for (const [colName, col] of table.columns) {
      const prev = existing.columns.get(colName);
      existing.columns.set(colName, prev ? overlayColumn(prev, col) : { ...col });
    }
  }
}

function cloneTable(table: TableDef): TableDef {
  return {
    name: table.name,
    contractEnforced: table.contractEnforced,
    contractExplicit: table.contractExplicit,
    columns: new Map([...table.columns].map(([k, v]) => [k, { ...v }])),
  };
}

function overlayColumn(base: ColumnDef, over: ColumnDef): ColumnDef {
  const yaml = base.origin === 'yaml' ? base : over.origin === 'yaml' ? over : null;
  const ddl = base.origin === 'ddl' ? base : over.origin === 'ddl' ? over : null;
  const select = base.origin === 'select' ? base : over.origin === 'select' ? over : null;
  const preferred = yaml ?? over;
  return {
    name: base.name,
    dataType: yaml?.dataType ?? ddl?.dataType ?? select?.dataType ?? over.dataType ?? base.dataType,
    nullable: yaml?.nullable ?? ddl?.nullable ?? select?.nullable ?? over.nullable ?? base.nullable,
    primaryKey: base.primaryKey || over.primaryKey,
    unique: base.unique || over.unique,
    acceptedValues: yaml?.acceptedValues ?? over.acceptedValues ?? base.acceptedValues,
    expr: select?.expr ?? over.expr ?? base.expr,
    origin: preferred.origin,
  };
}
