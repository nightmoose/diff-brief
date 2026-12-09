import { snapshotFromDiff, parseSchemaText } from './diffParser';
import { analyzeImpact, parseLineage } from './lineage';
import { compareSchemas } from './rules';
import { severityRank } from './rules';
import type { Brief, Finding, NotifyGroup, Severity } from './types';

export interface BriefInput {
  mode: 'diff' | 'sides';
  diffText?: string;
  beforeText?: string;
  afterText?: string;
  lineageText?: string;
  now?: Date;
}

const STEP_TEMPLATES: { test: (finding: Finding) => boolean; text: string }[] = [
  {
    test: (f) => f.rule === 'column_renamed',
    text: 'Keep the old column as an alias for one release, then drop it after downstream models update.',
  },
  {
    test: (f) => f.rule === 'column_dropped',
    text: 'Add a migration note and update downstream selects before dropping the column.',
  },
  {
    test: (f) => f.rule === 'table_dropped',
    text: 'Add a migration note, confirm the table is unused, and notify downstream owners.',
  },
  {
    test: (f) => f.rule === 'type_changed' && f.severity === 'BREAKING',
    text: 'Add a migration note. Revert the narrowing or update downstream types, then bump the contract version.',
  },
  {
    test: (f) => f.rule === 'type_changed' && f.severity === 'RISKY',
    text: 'Add a migration note and confirm downstream columns accept the wider type.',
  },
  {
    test: (f) => f.rule === 'nullability_tightened',
    text: 'Backfill nulls and add a migration note before the NOT NULL rule ships.',
  },
  {
    test: (f) => f.rule === 'nullability_loosened',
    text: 'Add a migration note and recheck primary-key or unique assumptions on the loosened column.',
  },
  {
    test: (f) => f.rule === 'primary_key_changed',
    text: 'Bump the contract version and update join keys in downstream models.',
  },
  {
    test: (f) => f.rule === 'unique_test_removed',
    text: 'Confirm duplicate values are acceptable and align downstream deduplication.',
  },
  {
    test: (f) => f.rule === 'accepted_values_removed_value',
    text: 'Add a migration note listing the removed accepted values and update filters that depend on them.',
  },
  {
    test: (f) => f.rule === 'accepted_values_added_value',
    text: 'Update downstream CASE statements so the new accepted value is handled.',
  },
  {
    test: (f) => f.rule === 'contract_enforced_turned_off',
    text: 'Turn contract enforcement back on, or document why it was disabled.',
  },
  {
    test: (f) => f.rule === 'column_added',
    text: 'Document the new column. If a contract is enforced, bump the contract version so it includes the column.',
  },
  {
    test: (f) => f.contractBreak,
    text: 'Bump the contract version. This merge breaks an enforced contract.',
  },
];

function countsOf(findings: Finding[]): Brief['counts'] {
  const counts = { breaking: 0, risky: 0, safe: 0 };
  for (const finding of findings) {
    if (finding.severity === 'BREAKING') counts.breaking += 1;
    else if (finding.severity === 'RISKY') counts.risky += 1;
    else counts.safe += 1;
  }
  return counts;
}

function verdictOf(counts: Brief['counts']): Brief['verdict'] {
  if (counts.breaking > 0) return 'BLOCK MERGE';
  if (counts.risky > 0) return 'REVIEW';
  return 'SAFE TO MERGE';
}

function stepsFor(findings: Finding[]): string[] {
  const steps: string[] = [];
  for (const template of STEP_TEMPLATES) {
    if (findings.some(template.test) && !steps.includes(template.text)) steps.push(template.text);
  }
  return steps;
}

function notifyFrom(impacts: Brief['impacts']): NotifyGroup[] {
  const groups = new Map<string, NotifyGroup>();
  for (const impact of impacts) {
    const existing = groups.get(impact.owner);
    if (!existing) {
      groups.set(impact.owner, {
        owner: impact.owner,
        nodes: [impact.nodeId],
        severity: impact.severity,
      });
      continue;
    }
    if (!existing.nodes.includes(impact.nodeId)) existing.nodes.push(impact.nodeId);
    if (severityRank(impact.severity) < severityRank(existing.severity)) existing.severity = impact.severity;
  }
  for (const group of groups.values()) group.nodes.sort((a, b) => a.localeCompare(b));
  return [...groups.values()].sort(
    (a, b) => severityRank(a.severity) - severityRank(b.severity) || a.owner.localeCompare(b.owner),
  );
}

export function buildBrief(input: BriefInput): Brief {
  const generatedAt = (input.now ?? new Date()).toISOString();
  const empty = (headline: string): Brief => ({
    verdict: null,
    headline,
    generatedAt,
    findings: [],
    impacts: [],
    impactNote: null,
    notify: [],
    steps: [],
    counts: { breaking: 0, risky: 0, safe: 0 },
  });

  try {
    const diffText = input.diffText?.trim() ?? '';
    const beforeText = input.beforeText?.trim() ?? '';
    const afterText = input.afterText?.trim() ?? '';
    if (input.mode === 'diff' && !diffText) {
      return empty('Paste a schema diff or before/after schemas to generate a brief. Nothing is uploaded.');
    }
    if (input.mode === 'sides' && !beforeText && !afterText) {
      return empty('Paste a before schema and an after schema. Each box accepts SQL DDL or a dbt schema.yml.');
    }

    const snapshots =
      input.mode === 'diff'
        ? snapshotFromDiff(diffText)
        : {
            before: parseSchemaText(beforeText, 'before.yml'),
            after: parseSchemaText(afterText, 'after.yml'),
          };

    if (snapshots.before.tables.size === 0 && snapshots.after.tables.size === 0) {
      return empty(
        'No tables or models found. Use a unified diff of .sql or dbt schema.yml files, or paste CREATE TABLE statements or schema YAML.',
      );
    }

    const findings = compareSchemas(snapshots.before, snapshots.after);
    const counts = countsOf(findings);
    let impacts: Brief['impacts'] = [];
    let impactNote: string | null = null;
    const lineageText = input.lineageText?.trim() ?? '';
    if (!lineageText) {
      impactNote = 'Impact unknown: add lineage';
    } else {
      try {
        const graph = parseLineage(lineageText);
        if (graph.nodes.size === 0) impactNote = 'Impact unknown: add lineage';
        else impacts = analyzeImpact(findings, graph);
        if (graph.nodes.size > 0 && impacts.length === 0 && findings.some((f) => f.severity !== 'SAFE')) {
          impactNote = 'No downstream nodes list a dependency on the changed model. Check lineage ids.';
        }
      } catch (error) {
        impactNote = `Lineage could not be parsed. ${error instanceof Error ? error.message : 'Check the YAML.'}`;
      }
    }

    return {
      verdict: verdictOf(counts),
      headline: findings.length === 0 ? 'No contract changes detected in the parsed schemas.' : null,
      generatedAt,
      findings,
      impacts,
      impactNote,
      notify: notifyFrom(impacts),
      steps: stepsFor(findings),
      counts,
    };
  } catch (error) {
    return empty(error instanceof Error ? `Could not parse input: ${error.message}` : 'Could not parse input.');
  }
}

export function countLabel(severity: Severity, count: number): string {
  return `${count} ${severity.toLowerCase()}`;
}
