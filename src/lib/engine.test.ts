import { describe, expect, it } from 'vitest';
import { buildBrief } from './brief';
import { parseUnifiedDiff, snapshotFromDiff } from './diffParser';
import { analyzeImpact, changeLabel, parseLineage } from './lineage';
import { briefToMarkdown } from './markdown';
import { classifyTypeChange, compareSchemas, levenshteinRatio } from './rules';
import { normalizeIdent, parseCreateTables, parseSelectModel } from './sqlParser';
import { parseDbtSchemaYaml } from './yamlSchema';
import sampleLineage from '../samples/lineage.yml?raw';
import sampleDiff from '../samples/pr.diff?raw';

function briefFromSql(before: string, after: string, lineage = '') {
  return buildBrief({
    mode: 'sides',
    beforeText: before,
    afterText: after,
    lineageText: lineage,
    now: new Date('2026-12-08T12:00:00.000Z'),
  });
}

function rules(before: string, after: string) {
  return briefFromSql(before, after).findings.map((f) => f.rule);
}

describe('identifiers and sql', () => {
  it('normalizes quoted schema.table names case-insensitively', () => {
    expect(normalizeIdent(' "Analytics" . "Orders" ')).toBe('analytics.orders');
    expect(normalizeIdent('`Raw`.`Orders`')).toBe('raw.orders');
    expect(normalizeIdent('[Analytics].[Orders]')).toBe('analytics.orders');
  });

  it('parses several CREATE TABLE statements and constraints', () => {
    const snap = parseCreateTables(`
      -- comment
      CREATE TABLE "Analytics"."Orders" (
        order_id BIGINT NOT NULL PRIMARY KEY,
        customer_id bigint,
        note VARCHAR(32) NULL,
        amount numeric(12, 2)
      );
      CREATE TABLE IF NOT EXISTS staging.payments (
        payment_id INT NOT NULL,
        code CHAR(8) UNIQUE,
        PRIMARY KEY (payment_id)
      );
    `);
    const orders = snap.tables.get('analytics.orders');
    expect(orders?.columns.get('order_id')).toMatchObject({ dataType: 'bigint', nullable: false, primaryKey: true });
    expect(orders?.columns.get('customer_id')?.nullable).toBe(true);
    expect(orders?.columns.get('note')?.dataType).toBe('varchar(32)');
    expect(orders?.columns.get('amount')?.dataType).toBe('numeric(12,2)');
    const payments = snap.tables.get('staging.payments');
    expect(payments?.columns.get('payment_id')?.primaryKey).toBe(true);
    expect(payments?.columns.get('code')?.unique).toBe(true);
  });

  it('reads select aliases from a dbt model', () => {
    const model = parseSelectModel(
      'select order_id, amount as order_total, customer_id from raw.orders',
      'models/orders.sql',
    );
    expect(model?.name).toBe('models/orders.sql');
    const named = parseSelectModel(
      'select order_id, amount as order_total from raw.orders',
      'orders',
    );
    expect(named?.columns.get('order_total')?.expr).toBe('amount');
    expect(named?.columns.has('amount')).toBe(false);
  });
});

describe('yaml schema', () => {
  it('reads contracts, tests, and accepted values', () => {
    const snap = parseDbtSchemaYaml(`
version: 2
models:
  - name: Orders
    config:
      contract:
        enforced: true
    columns:
      - name: Status
        data_type: varchar(32)
        constraints:
          - type: not_null
        tests:
          - unique
          - accepted_values:
              values: ['placed', 'returned']
    `);
    const table = snap.tables.get('orders');
    expect(table?.contractEnforced).toBe(true);
    const status = table?.columns.get('status');
    expect(status?.dataType).toBe('varchar(32)');
    expect(status?.nullable).toBe(false);
    expect(status?.unique).toBe(true);
    expect(status?.acceptedValues).toEqual(['placed', 'returned']);
  });
});

describe('type changes', () => {
  it('treats int to bigint as widening', () => {
    expect(classifyTypeChange('int', 'bigint')).toBe('widening');
  });

  it('treats bigint to int as narrowing', () => {
    expect(classifyTypeChange('bigint', 'int')).toBe('narrowing');
  });

  it('compares varchar lengths', () => {
    expect(classifyTypeChange('varchar(10)', 'varchar(40)')).toBe('widening');
    expect(classifyTypeChange('varchar(40)', 'varchar(10)')).toBe('narrowing');
  });

  it('compares float, date, and numeric precision', () => {
    expect(classifyTypeChange('float', 'double')).toBe('widening');
    expect(classifyTypeChange('double', 'float')).toBe('narrowing');
    expect(classifyTypeChange('date', 'timestamp')).toBe('widening');
    expect(classifyTypeChange('timestamp', 'date')).toBe('narrowing');
    expect(classifyTypeChange('numeric(12,2)', 'numeric(10,2)')).toBe('narrowing');
    expect(classifyTypeChange('numeric(12,2)', 'numeric(12,1)')).toBe('narrowing');
    expect(classifyTypeChange('numeric(12,2)', 'numeric(14,2)')).toBe('widening');
  });

  it('treats a different type family as a breaking change', () => {
    expect(classifyTypeChange('varchar(16)', 'int')).toBe('family');
    expect(classifyTypeChange('int', 'int')).toBe('same');
  });

  it('marks widening risky and narrowing or family changes breaking', () => {
    const widen = briefFromSql(
      'CREATE TABLE t (id INT);',
      'CREATE TABLE t (id BIGINT);',
    );
    expect(widen.findings.find((f) => f.rule === 'type_changed')?.severity).toBe('RISKY');
    expect(widen.verdict).toBe('REVIEW');

    const narrow = briefFromSql(
      'CREATE TABLE t (customer_id BIGINT);',
      'CREATE TABLE t (customer_id INT);',
    );
    expect(narrow.findings.find((f) => f.column === 'customer_id')).toMatchObject({
      severity: 'BREAKING',
      message: 'Type narrowed from bigint to int',
    });
    expect(narrow.verdict).toBe('BLOCK MERGE');

    const family = briefFromSql(
      'CREATE TABLE t (code VARCHAR(16));',
      'CREATE TABLE t (code INT);',
    );
    expect(family.findings[0]).toMatchObject({ severity: 'BREAKING', rule: 'type_changed' });
  });
});

describe('rules', () => {
  it('drops a table', () => {
    const brief = briefFromSql('CREATE TABLE analytics.orders (id INT);', 'CREATE TABLE other (id INT);');
    expect(brief.findings.some((f) => f.rule === 'table_dropped' && f.table === 'analytics.orders')).toBe(true);
  });

  it('drops a column', () => {
    const brief = briefFromSql(
      'CREATE TABLE orders (id INT, discount_code VARCHAR(32));',
      'CREATE TABLE orders (id INT);',
    );
    expect(brief.findings.find((f) => f.rule === 'column_dropped')?.column).toBe('discount_code');
  });

  it('renames when the Levenshtein ratio is at least 0.5 and the type matches', () => {
    expect(levenshteinRatio('amount', 'amounts')).toBeGreaterThanOrEqual(0.5);
    const brief = briefFromSql(
      'CREATE TABLE orders (amount NUMERIC(12,2), id INT);',
      'CREATE TABLE orders (amounts NUMERIC(12,2), id INT);',
    );
    expect(brief.findings.map((f) => f.rule)).toContain('column_renamed');
    expect(brief.findings.find((f) => f.rule === 'column_renamed')?.message).toBe('Renamed amount -> amounts');
  });

  it('does not treat dissimilar names as a rename', () => {
    expect(levenshteinRatio('amount', 'order_total')).toBeLessThan(0.5);
    expect(rules(
      'CREATE TABLE orders (amount NUMERIC(12,2));',
      'CREATE TABLE orders (order_total NUMERIC(12,2));',
    )).toEqual(expect.arrayContaining(['column_dropped', 'column_added']));
  });

  it('does not pair a rename across different types', () => {
    expect(rules(
      'CREATE TABLE orders (amount NUMERIC(12,2));',
      'CREATE TABLE orders (amounts INT);',
    )).not.toContain('column_renamed');
  });

  it('renames from a select alias even when the names are dissimilar', () => {
    const brief = buildBrief({
      mode: 'diff',
      diffText: sampleDiff,
      now: new Date('2026-12-08T12:00:00.000Z'),
    });
    const rename = brief.findings.find((f) => f.rule === 'column_renamed');
    expect(rename?.message).toContain('Renamed amount -> order_total');
    expect(rename?.severity).toBe('BREAKING');
    expect(rename?.contractBreak).toBe(true);
  });

  it('tightens nullability and loosens it based on key status', () => {
    const tight = briefFromSql(
      'CREATE TABLE t (note VARCHAR(10) NULL);',
      'CREATE TABLE t (note VARCHAR(10) NOT NULL);',
    );
    expect(tight.findings[0]).toMatchObject({ rule: 'nullability_tightened', severity: 'RISKY' });

    const loose = briefFromSql(
      'CREATE TABLE t (note VARCHAR(10) NOT NULL);',
      'CREATE TABLE t (note VARCHAR(10) NULL);',
    );
    expect(loose.findings[0]).toMatchObject({ rule: 'nullability_loosened', severity: 'SAFE' });
    expect(loose.verdict).toBe('SAFE TO MERGE');

    const looseKey = briefFromSql(
      'CREATE TABLE t (id INT NOT NULL UNIQUE);',
      'CREATE TABLE t (id INT NULL);',
    );
    expect(looseKey.findings.find((f) => f.rule === 'nullability_loosened')?.severity).toBe('RISKY');
  });

  it('flags primary key changes and removed unique tests', () => {
    const pk = briefFromSql(
      'CREATE TABLE t (id INT PRIMARY KEY, other INT);',
      'CREATE TABLE t (id INT, other INT PRIMARY KEY);',
    );
    expect(pk.findings.some((f) => f.rule === 'primary_key_changed' && f.severity === 'BREAKING')).toBe(true);

    const yamlBefore = `
models:
  - name: t
    columns:
      - name: email
        data_type: varchar(255)
        tests: [unique]
`;
    const yamlAfter = `
models:
  - name: t
    columns:
      - name: email
        data_type: varchar(255)
`;
    const brief = buildBrief({ mode: 'sides', beforeText: yamlBefore, afterText: yamlAfter });
    expect(brief.findings.find((f) => f.rule === 'unique_test_removed')?.severity).toBe('RISKY');
  });

  it('lists removed and added accepted values', () => {
    const before = `
models:
  - name: orders
    columns:
      - name: status
        tests:
          - accepted_values:
              values: ['placed', 'shipped', 'returned']
`;
    const after = `
models:
  - name: orders
    columns:
      - name: status
        tests:
          - accepted_values:
              values: ['placed', 'shipped', 'pending']
`;
    const brief = buildBrief({ mode: 'sides', beforeText: before, afterText: after });
    const removed = brief.findings.find((f) => f.rule === 'accepted_values_removed_value');
    const added = brief.findings.find((f) => f.rule === 'accepted_values_added_value');
    expect(removed).toMatchObject({ severity: 'BREAKING' });
    expect(removed?.message).toContain('returned');
    expect(added).toMatchObject({ severity: 'RISKY' });
    expect(added?.message).toContain('pending');
  });

  it('treats a new column as safe unless a contract is enforced', () => {
    const safe = briefFromSql('CREATE TABLE t (id INT);', 'CREATE TABLE t (id INT, gift_note VARCHAR(255));');
    expect(safe.findings[0]).toMatchObject({ rule: 'column_added', severity: 'SAFE' });
    const risky = buildBrief({
      mode: 'sides',
      beforeText: `
models:
  - name: t
    config:
      contract:
        enforced: true
    columns:
      - name: id
        data_type: int
`,
      afterText: `
models:
  - name: t
    config:
      contract:
        enforced: true
    columns:
      - name: id
        data_type: int
      - name: gift_note
        data_type: varchar(255)
`,
    });
    expect(risky.findings.find((f) => f.rule === 'column_added')?.severity).toBe('RISKY');
  });

  it('flags a contract that is no longer enforced and breaking changes on enforced models', () => {
    const off = buildBrief({
      mode: 'sides',
      beforeText: `
models:
  - name: t
    config:
      contract:
        enforced: true
    columns:
      - name: id
        data_type: int
`,
      afterText: `
models:
  - name: t
    config:
      contract:
        enforced: false
    columns:
      - name: id
        data_type: int
`,
    });
    expect(off.findings[0]).toMatchObject({ rule: 'contract_enforced_turned_off', severity: 'RISKY' });

    const broken = buildBrief({
      mode: 'sides',
      beforeText: `
models:
  - name: t
    config:
      contract:
        enforced: true
    columns:
      - name: id
        data_type: bigint
`,
      afterText: `
models:
  - name: t
    config:
      contract:
        enforced: true
    columns:
      - name: id
        data_type: int
`,
    });
    expect(broken.findings[0].contractBreak).toBe(true);
    expect(broken.findings[0].message).toBe('Type narrowed from bigint to int');
  });
});

describe('diff, lineage, verdict, markdown', () => {
  it('parses a unified diff into before and after files', () => {
    const files = parseUnifiedDiff(sampleDiff);
    expect(files.map((f) => f.path).sort()).toEqual(['models/orders.sql', 'models/orders.yml']);
    const { before, after } = snapshotFromDiff(sampleDiff);
    expect(before.tables.get('orders')?.columns.has('amount')).toBe(true);
    expect(after.tables.get('orders')?.columns.has('order_total')).toBe(true);
    expect(after.tables.get('orders')?.columns.has('discount_code')).toBe(false);
    expect(before.tables.get('orders')?.contractEnforced).toBe(true);
  });

  it('walks downstream and marks direct column hits', () => {
    const graph = parseLineage(sampleLineage);
    expect(graph.nodes.size).toBe(10);
    const findings = compareSchemas(
      snapshotFromDiff(sampleDiff).before,
      snapshotFromDiff(sampleDiff).after,
    );
    const impacts = analyzeImpact(findings, graph);
    const direct = impacts.find((impact) => impact.nodeId === 'fct_orders');
    expect(direct).toMatchObject({ reason: 'direct column hit', depth: 1, owner: '@analytics-eng', severity: 'BREAKING' });
    expect(direct?.changes).toContain('orders.amount -> order_total');
    const dashboard = impacts.find((impact) => impact.nodeId === 'finance_dashboard');
    expect(dashboard?.nodeType).toBe('dashboard');
    expect(dashboard?.owner).toBe('@finance-analytics');
    expect(dashboard?.depth).toBe(2);
    expect(dashboard?.reason).toBe('downstream of change');
    const upstream = impacts.find((impact) => impact.nodeId === 'stg_orders');
    expect(upstream).toBeUndefined();
    expect(new Set(impacts.map((impact) => impact.nodeId)).size).toBe(impacts.length);
  });

  it('sorts impacts by severity then depth and dedupes', () => {
    const graph = parseLineage(`
nodes:
  - id: child
    type: model
    owner: "@a"
    depends_on: [parent]
  - id: grand
    type: job
    owner: "@b"
    depends_on: [child]
`);
    const findings = compareSchemas(
      parseCreateTables('CREATE TABLE parent (id BIGINT, note VARCHAR(10));'),
      parseCreateTables('CREATE TABLE parent (id INT);'),
    );
    const impacts = analyzeImpact(findings, graph);
    expect(impacts.map((impact) => impact.nodeId)).toEqual(['child', 'grand']);
    expect(impacts.map((impact) => impact.depth)).toEqual([1, 2]);
    expect(impacts.every((impact) => impact.severity === 'BREAKING')).toBe(true);
    expect(new Set(impacts.map((impact) => impact.nodeId)).size).toBe(impacts.length);
  });

  it('builds the sample verdict, owners, and markdown', () => {
    const brief = buildBrief({
      mode: 'diff',
      diffText: sampleDiff,
      lineageText: sampleLineage,
      now: new Date('2026-12-08T12:00:00.000Z'),
    });
    expect(brief.verdict).toBe('BLOCK MERGE');
    expect(brief.counts.breaking).toBeGreaterThan(0);
    expect(brief.findings.some((f) => f.message.includes('returned'))).toBe(true);
    expect(brief.findings.some((f) => f.column === 'gift_note' && f.severity === 'RISKY')).toBe(true);
    expect(brief.notify.some((group) => group.owner === '@finance-analytics' && group.nodes.includes('finance_dashboard'))).toBe(true);
    expect(new Set(brief.notify.map((group) => group.owner)).size).toBe(brief.notify.length);
    expect(brief.steps.some((step) => step.includes('alias for one release'))).toBe(true);
    expect(brief.steps.some((step) => step.includes('Bump the contract version'))).toBe(true);
    const md = briefToMarkdown(brief);
    expect(md).toContain('# Diff Brief');
    expect(md).toContain('**Verdict:** BLOCK MERGE');
    expect(md).toContain('## Broken or risky contracts');
    expect(md).toContain('## Affected downstream');
    expect(md).toContain('## Who to notify');
    expect(md).toContain('## Suggested next steps');
    expect(md).toContain('finance_dashboard');
    expect(md).toContain('order_total');
    expect(md).toContain('2026-12-08T12:00:00.000Z');
  });

  it('notes missing lineage and empty input', () => {
    const missing = buildBrief({
      mode: 'diff',
      diffText: sampleDiff,
      now: new Date('2026-12-08T12:00:00.000Z'),
    });
    expect(missing.impactNote).toBe('Impact unknown: add lineage');
    expect(missing.impacts).toEqual([]);
    const empty = buildBrief({ mode: 'diff', diffText: '   ' });
    expect(empty.verdict).toBeNull();
    expect(empty.headline).toMatch(/Paste a schema diff/);
    const blank = buildBrief({ mode: 'sides', beforeText: '', afterText: '' });
    expect(blank.headline).toMatch(/before schema/);
  });

  it('says safe to merge when nothing material changed', () => {
    const brief = briefFromSql(
      'CREATE TABLE t (id INT NOT NULL);',
      'CREATE TABLE t (id INT NOT NULL);',
    );
    expect(brief.verdict).toBe('SAFE TO MERGE');
    expect(brief.findings).toEqual([]);
    expect(briefToMarkdown(brief)).toContain('No contract changes');
  });

  it('returns review when the only changes are risky', () => {
    const brief = briefFromSql('CREATE TABLE t (id INT);', 'CREATE TABLE t (id BIGINT);');
    expect(brief.verdict).toBe('REVIEW');
    expect(briefToMarkdown(brief)).toContain('**Verdict:** REVIEW');
  });

  it('reports an unreadable lineage without dropping contract findings', () => {
    const brief = buildBrief({
      mode: 'sides',
      beforeText: 'CREATE TABLE t (id BIGINT);',
      afterText: 'CREATE TABLE t (id INT);',
      lineageText: 'nodes: [',
    });
    expect(brief.verdict).toBe('BLOCK MERGE');
    expect(brief.impactNote).toMatch(/Lineage could not be parsed/);
  });

  it('parses a deleted sql file as a dropped table', () => {
    const diff = [
      'diff --git a/models/legacy.sql b/models/legacy.sql',
      '--- a/models/legacy.sql',
      '+++ /dev/null',
      '@@ -1,3 +0,0 @@',
      '-CREATE TABLE legacy_orders (',
      '-  id INT',
      '-);',
      '',
    ].join('\n');
    const brief = buildBrief({ mode: 'diff', diffText: diff });
    expect(brief.findings.some((f) => f.rule === 'table_dropped')).toBe(true);
  });

  it('groups downstream impact to one row per node', () => {
    const brief = buildBrief({
      mode: 'diff',
      diffText: sampleDiff,
      lineageText: sampleLineage,
      now: new Date('2026-12-08T12:00:00.000Z'),
    });
    const ids = brief.impacts.map((impact) => impact.nodeId);
    expect(ids).toEqual([...new Set(ids)]);
    expect(ids).toHaveLength(6);
    const fct = brief.impacts.find((impact) => impact.nodeId === 'fct_orders');
    expect(fct?.changes).toEqual(expect.arrayContaining([
      'orders.amount -> order_total',
      'orders.discount_code dropped',
      'orders.customer_id bigint -> int',
      "orders.status lost 'returned'",
    ]));
    expect(fct?.severity).toBe('BREAKING');
    expect(fct?.reason).toBe('direct column hit');
  });

  it('propagates a direct column hit when the next node uses the same column name', () => {
    const graph = parseLineage(`
nodes:
  - id: fct_orders
    type: model
    owner: "@analytics-eng"
    depends_on: [orders]
    uses_columns:
      orders: [amount, status]
  - id: revenue_mart
    type: model
    owner: "@analytics-eng"
    depends_on: [fct_orders]
    uses_columns:
      fct_orders: [amount]
  - id: finance_dashboard
    type: dashboard
    owner: "@finance-analytics"
    depends_on: [revenue_mart]
    uses_columns:
      revenue_mart: [region]
`);
    const findings = compareSchemas(
      snapshotFromDiff(sampleDiff).before,
      snapshotFromDiff(sampleDiff).after,
    );
    const impacts = analyzeImpact(findings, graph);
    expect(impacts.find((impact) => impact.nodeId === 'fct_orders')?.reason).toBe('direct column hit');
    expect(impacts.find((impact) => impact.nodeId === 'revenue_mart')?.reason).toBe('direct column hit');
    expect(impacts.find((impact) => impact.nodeId === 'finance_dashboard')).toMatchObject({
      reason: 'downstream of change',
      depth: 3,
    });
  });

  it('summarizes who to notify as one line per owner sorted by severity', () => {
    const lineage = `
nodes:
  - id: risky_child
    type: model
    owner: "@risky-owner"
    depends_on: [calm]
  - id: breaking_child
    type: job
    owner: "@breaking-owner"
    depends_on: [hot]
  - id: also_breaking
    type: export
    owner: "@breaking-owner"
    depends_on: [breaking_child]
`;
    const brief = buildBrief({
      mode: 'sides',
      beforeText: 'CREATE TABLE hot (id BIGINT);\nCREATE TABLE calm (id INT);',
      afterText: 'CREATE TABLE hot (id INT);\nCREATE TABLE calm (id BIGINT);',
      lineageText: lineage,
      now: new Date('2026-12-08T12:00:00.000Z'),
    });
    expect(brief.notify.map((group) => group.owner)).toEqual(['@breaking-owner', '@risky-owner']);
    expect(brief.notify[0]).toMatchObject({
      severity: 'BREAKING',
      nodes: ['also_breaking', 'breaking_child'],
    });
    expect(brief.notify[1].severity).toBe('RISKY');
    expect(brief.notify[1].nodes).toEqual(['risky_child']);
  });

  it('writes grouped markdown with one node row and one owner line', () => {
    const brief = buildBrief({
      mode: 'diff',
      diffText: sampleDiff,
      lineageText: sampleLineage,
      now: new Date('2026-12-08T12:00:00.000Z'),
    });
    const rename = brief.findings.find((finding) => finding.rule === 'column_renamed');
    expect(rename && changeLabel(rename)).toBe('orders.amount -> order_total');
    const md = briefToMarkdown(brief);
    const downstream = md.split('## Affected downstream')[1]?.split('## Who to notify')[0] ?? '';
    const nodeRows = downstream.split('\n').filter((line) => line.startsWith('|') && !line.includes('---') && !line.includes('Severity'));
    expect(nodeRows).toHaveLength(brief.impacts.length);
    expect(downstream.match(/\| fct_orders \|/g)).toHaveLength(1);
    const notify = md.split('## Who to notify')[1]?.split('## Suggested next steps')[0] ?? '';
    const ownerRows = notify.split('\n').filter((line) => line.startsWith('|') && !line.includes('---') && !line.includes('Owner'));
    expect(ownerRows).toHaveLength(brief.notify.length);
    expect(md).toContain('| contract |');
    expect(md).not.toContain('Contract break.');
  });
});
