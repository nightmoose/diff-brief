import { emptySnapshot, emptyTable, type ColumnDef, type SchemaSnapshot, type TableDef } from './types';

export function normalizeIdent(raw: string): string {
  const parts = splitQualified(raw.trim());
  return parts.map(stripOne).filter(Boolean).join('.');
}

function stripOne(part: string): string {
  let s = part.trim();
  if (
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
    (s.startsWith('`') && s.endsWith('`') && s.length >= 2) ||
    (s.startsWith('[') && s.endsWith(']') && s.length >= 2)
  ) {
    s = s.slice(1, -1);
  }
  return s.replace(/""/g, '"').trim().toLowerCase();
}

function splitQualified(raw: string): string[] {
  const parts: string[] = [];
  let buf = '';
  let quote: '"' | '`' | '[' | null = null;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (quote) {
      buf += c;
      if (quote === '"' && c === '"' && raw[i + 1] === '"') {
        buf += raw[++i];
        continue;
      }
      const end = quote === '[' ? ']' : quote;
      if (c === end) quote = null;
      continue;
    }
    if (c === '"' || c === '`' || c === '[') {
      quote = c;
      buf += c;
      continue;
    }
    if (c === '.') {
      parts.push(buf);
      buf = '';
      continue;
    }
    buf += c;
  }
  if (buf.trim()) parts.push(buf);
  return parts;
}

export function stripSqlComments(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    const n = sql[i + 1];
    if (c === '-' && n === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && n === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (c === "'") {
      out += c;
      i++;
      while (i < sql.length) {
        out += sql[i];
        if (sql[i] === "'" && sql[i + 1] === "'") {
          out += sql[i + 1];
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

export function normalizeType(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  let t = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!t) return null;
  t = t.replace(/character varying/g, 'varchar');
  t = t.replace(/double precision/g, 'double');
  t = t.replace(/timestamp with time zone/g, 'timestamp');
  t = t.replace(/timestamp without time zone/g, 'timestamp');
  t = t.replace(/\s*,\s*/g, ',');
  t = t.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
  if (t === 'integer') t = 'int';
  if (t === 'timestamptz' || t === 'datetime') t = 'timestamp';
  if (t === 'float4' || t === 'real') t = 'float';
  if (t === 'float8') t = 'double';
  if (t === 'bool') t = 'boolean';
  if (t === 'decimal') t = 'numeric';
  t = t.replace(/^decimal\(/, 'numeric(');
  t = t.replace(/^character\(/, 'char(');
  return t;
}

const CONSTRAINT_WORD =
  /^(not|null|primary|unique|constraint|references|default|check|collate|comment)$/i;

function readTypeTokens(tokens: string[]): { type: string; rest: string[] } {
  const typeTokens: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (typeTokens.length > 0 && CONSTRAINT_WORD.test(tok)) break;
    typeTokens.push(tok);
    i++;
    if (tok.includes('(')) {
      while (i < tokens.length && !typeTokens.join(' ').includes(')')) {
        if (CONSTRAINT_WORD.test(tokens[i]) && !tokens[i].includes(')')) break;
        typeTokens.push(tokens[i]);
        i++;
      }
      break;
    }
    const joined = typeTokens.join(' ').toLowerCase();
    if (joined === 'double' && tokens[i]?.toLowerCase() === 'precision') continue;
    if (joined === 'character' && tokens[i]?.toLowerCase() === 'varying') continue;
    if (joined === 'timestamp' && tokens[i]?.toLowerCase() === 'with') continue;
    if (joined === 'timestamp' && tokens[i]?.toLowerCase() === 'without') continue;
    if (joined.startsWith('timestamp with') || joined.startsWith('timestamp without')) continue;
    if (typeTokens.length >= 1 && !['double', 'character', 'timestamp', 'varying'].includes(tok.toLowerCase())) {
      const next = tokens[i]?.toLowerCase();
      if (next === 'precision' || next === 'varying' || next === 'with' || next === 'without' || next === 'time' || next === 'zone') {
        continue;
      }
      break;
    }
  }
  return { type: typeTokens.join(' '), rest: tokens.slice(i) };
}

function tokenizeColumn(body: string): string[] {
  const tokens: string[] = [];
  let buf = '';
  let depth = 0;
  let quote: "'" | '"' | '`' | null = null;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) {
      buf += c;
      if (quote === "'" && c === "'" && body[i + 1] === "'") {
        buf += body[++i];
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      quote = c;
      buf += c;
      continue;
    }
    if (c === '(') {
      depth++;
      buf += c;
      continue;
    }
    if (c === ')') {
      depth = Math.max(0, depth - 1);
      buf += c;
      continue;
    }
    if (depth === 0 && /\s/.test(c)) {
      if (buf) tokens.push(buf);
      buf = '';
      continue;
    }
    buf += c;
  }
  if (buf) tokens.push(buf);
  return tokens;
}

export function splitTopLevel(input: string, separator: ',' | string = ','): string[] {
  const parts: string[] = [];
  let buf = '';
  let depth = 0;
  let quote: "'" | '"' | '`' | null = null;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quote) {
      buf += c;
      if (quote === "'" && c === "'" && input[i + 1] === "'") {
        buf += input[++i];
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      quote = c;
      buf += c;
      continue;
    }
    if (c === '(') {
      depth++;
      buf += c;
      continue;
    }
    if (c === ')') {
      depth = Math.max(0, depth - 1);
      buf += c;
      continue;
    }
    if (depth === 0 && c === separator) {
      parts.push(buf);
      buf = '';
      continue;
    }
    buf += c;
  }
  if (buf.trim()) parts.push(buf);
  return parts;
}

function parseColumnDef(chunk: string, origin: ColumnDef['origin']): ColumnDef | null {
  const trimmed = chunk.trim().replace(/,$/, '').trim();
  if (!trimmed) return null;
  const leading = trimmed.split(/\s+/)[0]?.toLowerCase() ?? '';
  if (['constraint', 'primary', 'unique', 'foreign', 'check'].includes(leading)) return null;
  const tokens = tokenizeColumn(trimmed);
  if (tokens.length < 2) return null;
  const name = normalizeIdent(tokens[0]);
  if (!name) return null;
  const { type, rest } = readTypeTokens(tokens.slice(1));
  const restText = rest.join(' ').toLowerCase();
  const notNull = /\bnot\s+null\b/.test(restText);
  const explicitNull = !notNull && /\bnull\b/.test(restText);
  const primaryKey = /\bprimary\s+key\b/.test(restText);
  const unique = /\bunique\b/.test(restText);
  return {
    name,
    dataType: normalizeType(type),
    nullable: notNull ? false : explicitNull ? true : origin === 'ddl' ? true : null,
    primaryKey,
    unique,
    acceptedValues: null,
    expr: null,
    origin,
  };
}

function applyTableConstraints(table: TableDef, chunks: string[]): void {
  for (const chunk of chunks) {
    const text = chunk.trim();
    const pk = /primary\s+key\s*\(([^)]+)\)/i.exec(text);
    if (pk) {
      for (const part of pk[1].split(',')) {
        const name = normalizeIdent(part);
        const col = table.columns.get(name);
        if (col) {
          col.primaryKey = true;
          col.nullable = false;
        }
      }
    }
    const uq = /unique\s*\(([^)]+)\)/i.exec(text);
    if (uq && !/primary\s+key/i.test(text)) {
      for (const part of uq[1].split(',')) {
        const col = table.columns.get(normalizeIdent(part));
        if (col) col.unique = true;
      }
    }
  }
}

function parseCreateBody(body: string): { columns: ColumnDef[]; chunks: string[] } {
  const chunks = splitTopLevel(body, ',');
  const columns: ColumnDef[] = [];
  for (const chunk of chunks) {
    const col = parseColumnDef(chunk, 'ddl');
    if (col) columns.push(col);
  }
  return { columns, chunks };
}

export function parseCreateTables(sql: string): SchemaSnapshot {
  const snapshot = emptySnapshot();
  const cleaned = stripSqlComments(sql);
  const re = /create\s+(?:or\s+replace\s+)?table\s+(?:if\s+not\s+exists\s+)?/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(cleaned))) {
    let i = match.index + match[0].length;
    while (i < cleaned.length && /\s/.test(cleaned[i])) i++;
    let name = '';
    let quote: '"' | '`' | '[' | null = null;
    while (i < cleaned.length) {
      const c = cleaned[i];
      if (quote) {
        name += c;
        const end = quote === '[' ? ']' : quote;
        if (c === end) quote = null;
        i++;
        continue;
      }
      if (c === '"' || c === '`' || c === '[') {
        quote = c;
        name += c;
        i++;
        continue;
      }
      if (c === '(') break;
      name += c;
      i++;
    }
    if (cleaned[i] !== '(') continue;
    let depth = 0;
    const start = i + 1;
    let end = start;
    for (let j = i; j < cleaned.length; j++) {
      if (cleaned[j] === '(') depth++;
      else if (cleaned[j] === ')') {
        depth--;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    const tableName = normalizeIdent(name.trim());
    if (!tableName) continue;
    const { columns, chunks } = parseCreateBody(cleaned.slice(start, end));
    const table = emptyTable(tableName);
    for (const col of columns) table.columns.set(col.name, col);
    applyTableConstraints(table, chunks);
    snapshot.tables.set(tableName, table);
    re.lastIndex = end + 1;
  }
  return snapshot;
}

export function normalizeExpr(expr: string): string {
  return expr
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/^[`"[]|[`"\]]$/g, '');
}

export function columnFromSelectItem(item: string): ColumnDef | null {
  const trimmed = item.trim().replace(/,$/, '').trim();
  if (!trimmed || trimmed === '*') return null;
  const asMatch = /^(.*)\s+as\s+(.+)$/i.exec(trimmed);
  let expr: string;
  let alias: string;
  if (asMatch) {
    expr = asMatch[1].trim();
    alias = asMatch[2].trim();
  } else {
    expr = trimmed;
    const bits = trimmed.split('.');
    alias = bits[bits.length - 1];
  }
  const name = normalizeIdent(alias);
  if (!name || name === '*') return null;
  return {
    name,
    dataType: null,
    nullable: null,
    primaryKey: false,
    unique: false,
    acceptedValues: null,
    expr: normalizeExpr(expr),
    origin: 'select',
  };
}

export function parseSelectModel(sql: string, modelName: string): TableDef | null {
  const cleaned = stripSqlComments(sql);
  const lower = cleaned.toLowerCase();
  const selectAt = findKeyword(lower, 'select');
  if (selectAt < 0) return null;
  const fromAt = findKeyword(lower, 'from', selectAt + 6);
  const list = cleaned.slice(selectAt + 6, fromAt < 0 ? cleaned.length : fromAt);
  const table = emptyTable(normalizeIdent(modelName));
  for (const item of splitTopLevel(list, ',')) {
    const col = columnFromSelectItem(item);
    if (col) table.columns.set(col.name, col);
  }
  if (table.columns.size === 0) return null;
  return table;
}

function findKeyword(sqlLower: string, word: string, from = 0): number {
  const re = new RegExp(`\\b${word}\\b`, 'g');
  re.lastIndex = from;
  let depth = 0;
  for (let i = 0; i < from; i++) {
    if (sqlLower[i] === '(') depth++;
    else if (sqlLower[i] === ')') depth = Math.max(0, depth - 1);
  }
  let match: RegExpExecArray | null;
  while ((match = re.exec(sqlLower))) {
    const upto = sqlLower.slice(from, match.index);
    for (const c of upto) {
      if (c === '(') depth++;
      else if (c === ')') depth = Math.max(0, depth - 1);
    }
    from = match.index + match[0].length;
    if (depth === 0) return match.index;
  }
  return -1;
}

export function modelNameFromPath(path: string): string {
  const base = path.split('/').pop() ?? path;
  return normalizeIdent(base.replace(/\.(sql|yml|yaml)$/i, ''));
}

export function parseSqlFile(sql: string, path: string): SchemaSnapshot {
  const snapshot = parseCreateTables(sql);
  if (snapshot.tables.size > 0) return snapshot;
  const model = parseSelectModel(sql, modelNameFromPath(path));
  const out = emptySnapshot();
  if (model) out.tables.set(model.name, model);
  return out;
}
