import { parse as parseYaml } from 'yaml';
import { normalizeIdent } from './sqlParser';
import type { Finding, Impact, LineageGraph, LineageNode, Severity } from './types';
import { severityRank } from './rules';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseLineage(text: string): LineageGraph {
  const graph: LineageGraph = { nodes: new Map() };
  const trimmed = text.trim();
  if (!trimmed) return graph;
  const doc = parseYaml(trimmed) as unknown;
  if (!isRecord(doc) || !Array.isArray(doc.nodes)) {
    throw new Error('Lineage YAML must contain a nodes list');
  }
  for (const raw of doc.nodes) {
    if (!isRecord(raw) || typeof raw.id !== 'string') continue;
    const id = normalizeIdent(raw.id);
    const depends = Array.isArray(raw.depends_on)
      ? raw.depends_on.map((item) => normalizeIdent(String(item)))
      : [];
    const uses = new Map<string, string[]>();
    if (isRecord(raw.uses_columns)) {
      for (const [table, cols] of Object.entries(raw.uses_columns)) {
        if (!Array.isArray(cols)) continue;
        uses.set(
          normalizeIdent(table),
          cols.map((col) => normalizeIdent(String(col))),
        );
      }
    }
    const node: LineageNode = {
      id,
      type: typeof raw.type === 'string' ? raw.type : 'model',
      owner: typeof raw.owner === 'string' && raw.owner.trim() ? raw.owner.trim() : '(unassigned)',
      dependsOn: depends,
      usesColumns: uses,
    };
    graph.nodes.set(id, node);
  }
  return graph;
}

function namesForFinding(finding: Finding): string[] {
  const names = new Set<string>();
  if (finding.column) names.add(finding.column);
  if (finding.rule === 'column_renamed') {
    names.add(finding.before);
    names.add(finding.after);
  }
  return [...names];
}

/** Short label for a finding, suitable for a chip or a PR comment. */
export function changeLabel(finding: Finding): string {
  const loc = finding.column ? `${finding.table}.${finding.column}` : finding.table;
  switch (finding.rule) {
    case 'column_renamed':
      return `${finding.table}.${finding.before} -> ${finding.after}`;
    case 'column_dropped':
      return `${loc} dropped`;
    case 'table_dropped':
      return `${finding.table} dropped`;
    case 'type_changed':
      return `${loc} ${finding.before} -> ${finding.after}`;
    case 'accepted_values_removed_value': {
      const raw = finding.message.replace(/^Removed accepted values:\s*/, '');
      const quoted = raw.split(', ').filter(Boolean).map((value) => `'${value}'`).join(', ');
      return `${loc} lost ${quoted}`;
    }
    case 'accepted_values_added_value':
      return `${loc} gained ${finding.message.replace(/^Added accepted values:\s*/, '')}`;
    case 'column_added':
      return `${loc} added`;
    case 'nullability_tightened':
      return `${loc} now not null`;
    case 'nullability_loosened':
      return `${loc} now nullable`;
    case 'primary_key_changed':
      return `${finding.table} primary key ${finding.before} -> ${finding.after}`;
    case 'unique_test_removed':
      return `${loc} unique test removed`;
    case 'contract_enforced_turned_off':
      return `${finding.table} contract off`;
    default:
      return finding.message;
  }
}

interface Reach {
  depth: number;
  direct: boolean;
}

/**
 * Downstream nodes of `source`. A node is a direct column hit when every hop
 * along some path uses_columns lists the affected column name (the same name
 * at each hop). Other downstream nodes are only downstream of the change.
 */
function reachDownstream(graph: LineageGraph, source: string, columnNames: string[]): Map<string, Reach> {
  const start = normalizeIdent(source);
  const best = new Map<string, Reach>();
  const seenEdges = new Set<string>();
  const queue: { id: string; depth: number; cols: string[] }[] = [
    { id: start, depth: 0, cols: [...new Set(columnNames)] },
  ];

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;
    for (const node of graph.nodes.values()) {
      if (!node.dependsOn.includes(current.id)) continue;
      const used = node.usesColumns.get(current.id) ?? [];
      const matched = current.cols.filter((name) => used.includes(name));
      const direct = matched.length > 0;
      const depth = current.depth + 1;
      if (depth > graph.nodes.size) continue;
      const edgeKey = `${current.id}->${node.id}|${matched.slice().sort().join(',')}@${depth}`;
      if (seenEdges.has(edgeKey)) continue;
      seenEdges.add(edgeKey);

      const prev = best.get(node.id);
      best.set(node.id, {
        depth: prev ? Math.min(prev.depth, depth) : depth,
        direct: Boolean(prev?.direct) || direct,
      });
      queue.push({ id: node.id, depth, cols: matched });
    }
  }
  return best;
}

function worseSeverity(a: Severity, b: Severity): Severity {
  return severityRank(a) <= severityRank(b) ? a : b;
}

export function analyzeImpact(findings: Finding[], graph: LineageGraph): Impact[] {
  const relevant = findings.filter((f) => f.severity === 'BREAKING' || f.severity === 'RISKY');
  const grouped = new Map<string, Impact>();

  for (const finding of relevant) {
    const reached = reachDownstream(graph, finding.table, namesForFinding(finding));
    const label = changeLabel(finding);
    for (const [nodeId, hit] of reached) {
      const node = graph.nodes.get(nodeId);
      if (!node) continue;
      const reason: Impact['reason'] = hit.direct ? 'direct column hit' : 'downstream of change';
      const existing = grouped.get(node.id);
      if (!existing) {
        grouped.set(node.id, {
          nodeId: node.id,
          nodeType: node.type,
          owner: node.owner,
          depth: hit.depth,
          reason,
          severity: finding.severity,
          changes: [label],
        });
        continue;
      }
      existing.depth = Math.min(existing.depth, hit.depth);
      if (reason === 'direct column hit') existing.reason = 'direct column hit';
      existing.severity = worseSeverity(existing.severity, finding.severity);
      if (!existing.changes.includes(label)) existing.changes.push(label);
    }
  }

  const impacts = [...grouped.values()];
  for (const impact of impacts) {
    impact.changes.sort((a, b) => a.localeCompare(b));
  }
  impacts.sort((a, b) => {
    const rank = severityRank(a.severity) - severityRank(b.severity);
    if (rank !== 0) return rank;
    if (a.depth !== b.depth) return a.depth - b.depth;
    return a.nodeId.localeCompare(b.nodeId);
  });
  return impacts;
}
