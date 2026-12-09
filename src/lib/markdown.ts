import type { Brief } from './types';

function cell(value: string | null): string {
  return (value ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

export function briefToMarkdown(brief: Brief): string {
  if (!brief.verdict) {
    return `# Diff Brief\n\n${brief.headline ?? 'No brief generated.'}\n`;
  }
  const lines: string[] = [
    '# Diff Brief',
    '',
    `**Verdict:** ${brief.verdict}`,
    `**Generated:** ${brief.generatedAt}`,
    `**Counts:** ${brief.counts.breaking} breaking, ${brief.counts.risky} risky, ${brief.counts.safe} safe`,
    '',
  ];
  if (brief.headline) {
    lines.push(brief.headline, '');
  }
  lines.push('## Broken or risky contracts', '');
  if (brief.findings.length === 0) {
    lines.push('No contract changes.', '');
  } else {
    lines.push('| Severity | Rule | Model | Column | Before | After | Message | Contract |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const finding of brief.findings) {
      lines.push(
        `| ${cell(finding.severity)} | ${cell(finding.rule)} | ${cell(finding.table)} | ${cell(finding.column)} | ${cell(finding.before)} | ${cell(finding.after)} | ${cell(finding.message)} | ${finding.contractBreak ? 'contract' : ''} |`,
      );
    }
    lines.push('');
  }
  lines.push('## Affected downstream', '');
  if (brief.impactNote) lines.push(brief.impactNote, '');
  if (brief.impacts.length === 0 && !brief.impactNote) lines.push('No downstream nodes affected.', '');
  if (brief.impacts.length > 0) {
    lines.push('| Severity | Node | Type | Owner | Hops | Reason | Changes |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const impact of brief.impacts) {
      lines.push(
        `| ${cell(impact.severity)} | ${cell(impact.nodeId)} | ${cell(impact.nodeType)} | ${cell(impact.owner)} | ${impact.depth} | ${cell(impact.reason)} | ${cell(impact.changes.join(', '))} |`,
      );
    }
    lines.push('');
  }
  lines.push('## Who to notify', '');
  if (brief.notify.length === 0) {
    lines.push(brief.impactNote ? 'No owners to notify until lineage is added.' : 'No owners to notify.', '');
  } else {
    lines.push('| Owner | Nodes | Severity |');
    lines.push('| --- | --- | --- |');
    for (const group of brief.notify) {
      lines.push(`| ${cell(group.owner)} | ${cell(group.nodes.join(', '))} | ${cell(group.severity)} |`);
    }
    lines.push('');
  }
  lines.push('## Suggested next steps', '');
  if (brief.steps.length === 0) lines.push('No follow-up required.', '');
  else for (const step of brief.steps) lines.push(`- ${step}`);
  lines.push('', 'Runs entirely in your browser. Nothing you paste is uploaded.');
  return lines.join('\n');
}
