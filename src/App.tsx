import { useMemo, useState } from 'react';
import { buildBrief } from './lib/brief';
import { briefToMarkdown } from './lib/markdown';
import type { Brief, Severity } from './lib/types';
import sampleAfter from './samples/after.sql?raw';
import sampleBefore from './samples/before.sql?raw';
import sampleLineage from './samples/lineage.yml?raw';
import sampleDiff from './samples/pr.diff?raw';

type Tab = 'diff' | 'sides';

export function App() {
  const [tab, setTab] = useState<Tab>('diff');
  const [diffText, setDiffText] = useState('');
  const [beforeText, setBeforeText] = useState('');
  const [afterText, setAfterText] = useState('');
  const [lineageText, setLineageText] = useState('');
  const [brief, setBrief] = useState<Brief | null>(null);
  const [copyStatus, setCopyStatus] = useState('');

  const markdown = useMemo(() => (brief ? briefToMarkdown(brief) : ''), [brief]);

  function run(next?: { diff: string; before: string; after: string; lineage: string; tab: Tab }) {
    const mode = next?.tab ?? tab;
    const result = buildBrief({
      mode,
      diffText: next?.diff ?? diffText,
      beforeText: next?.before ?? beforeText,
      afterText: next?.after ?? afterText,
      lineageText: next?.lineage ?? lineageText,
    });
    setBrief(result);
    setCopyStatus('');
  }

  function trySample() {
    setTab('diff');
    setDiffText(sampleDiff);
    setBeforeText(sampleBefore);
    setAfterText(sampleAfter);
    setLineageText(sampleLineage);
    run({ diff: sampleDiff, before: sampleBefore, after: sampleAfter, lineage: sampleLineage, tab: 'diff' });
  }

  async function copyMarkdown() {
    if (!markdown) return;
    try {
      await navigator.clipboard.writeText(markdown);
      setCopyStatus('Copied markdown to the clipboard.');
    } catch {
      setCopyStatus('Clipboard blocked. Select the markdown below and copy it.');
    }
  }

  function downloadMarkdown() {
    if (!markdown) return;
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'diff-brief.md';
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <>
      <a className="skip" href="#brief">
        Skip to brief
      </a>
      <header className="masthead">
        <div className="wrap masthead-row">
          <div>
            <p className="eyebrow">Workplace efficiency for data teams</p>
            <h1>Diff Brief</h1>
            <p className="lede">
              Paste a schema change and an optional lineage map. Get one page on which contracts break, how badly,
              and which downstream jobs, models, and dashboards are affected.
            </p>
          </div>
          <button type="button" className="btn primary" onClick={trySample}>
            Try the sample
          </button>
        </div>
      </header>

      <main className="wrap">
        <section className="panel no-print" aria-labelledby="input-heading">
          <div className="panel-head">
            <h2 id="input-heading">Change input</h2>
            <p>Data never leaves this page. Parsing uses fixed rules, not a network call.</p>
          </div>
          <div className="tabs" role="tablist" aria-label="Change input format">
            <button
              type="button"
              role="tab"
              id="tab-diff"
              aria-selected={tab === 'diff'}
              aria-controls="panel-diff"
              className={tab === 'diff' ? 'tab active' : 'tab'}
              onClick={() => setTab('diff')}
            >
              PR diff
            </button>
            <button
              type="button"
              role="tab"
              id="tab-sides"
              aria-selected={tab === 'sides'}
              aria-controls="panel-sides"
              className={tab === 'sides' ? 'tab active' : 'tab'}
              onClick={() => setTab('sides')}
            >
              Before / After
            </button>
          </div>

          {tab === 'diff' ? (
            <div role="tabpanel" id="panel-diff" aria-labelledby="tab-diff">
              <Field
                id="diff-text"
                label="Unified diff"
                hint="Git diff of .sql models or dbt schema.yml. Wide context keeps unchanged columns in the brief."
                value={diffText}
                onChange={setDiffText}
                onSample={() => setDiffText(sampleDiff)}
                rows={12}
              />
            </div>
          ) : (
            <div role="tabpanel" id="panel-sides" aria-labelledby="tab-sides" className="split">
              <Field
                id="before-text"
                label="Before"
                hint="SQL DDL (one or more CREATE TABLE statements) or a dbt schema.yml."
                value={beforeText}
                onChange={setBeforeText}
                onSample={() => setBeforeText(sampleBefore)}
                rows={12}
              />
              <Field
                id="after-text"
                label="After"
                hint="The schema after the change, in the same format."
                value={afterText}
                onChange={setAfterText}
                onSample={() => setAfterText(sampleAfter)}
                rows={12}
              />
            </div>
          )}

          <Field
            id="lineage-text"
            label="Lineage (optional)"
            hint="YAML nodes with id, type, owner, depends_on, and optional uses_columns."
            value={lineageText}
            onChange={setLineageText}
            onSample={() => setLineageText(sampleLineage)}
            rows={8}
          />

          <div className="actions">
            <button type="button" className="btn primary" onClick={() => run()}>
              Generate brief
            </button>
          </div>
        </section>

        <section id="brief" className="brief" aria-live="polite">
          {!brief ? (
            <p className="placeholder">Generate a brief to see the verdict, broken contracts, and downstream owners.</p>
          ) : (
            <BriefView
              brief={brief}
              markdown={markdown}
              copyStatus={copyStatus}
              onCopy={() => void copyMarkdown()}
              onDownload={downloadMarkdown}
              onPrint={() => window.print()}
            />
          )}
        </section>
      </main>

      <footer className="wrap site-footer">
        <p>Runs entirely in your browser. Nothing you paste is uploaded.</p>
        <p>
          <a href="https://github.com/nightmoose/diff-brief">github.com/nightmoose/diff-brief</a>
        </p>
      </footer>
    </>
  );
}

function Field({
  id,
  label,
  hint,
  value,
  onChange,
  onSample,
  rows,
}: {
  id: string;
  label: string;
  hint: string;
  value: string;
  onChange: (value: string) => void;
  onSample: () => void;
  rows: number;
}) {
  return (
    <div className="field">
      <div className="field-label">
        <label htmlFor={id}>{label}</label>
        <button type="button" className="btn ghost" onClick={onSample}>
          Load sample
        </button>
      </div>
      <textarea id={id} rows={rows} value={value} spellCheck={false} onChange={(event) => onChange(event.target.value)} />
      <p className="hint">{hint}</p>
    </div>
  );
}

function BriefView({
  brief,
  markdown,
  copyStatus,
  onCopy,
  onDownload,
  onPrint,
}: {
  brief: Brief;
  markdown: string;
  copyStatus: string;
  onCopy: () => void;
  onDownload: () => void;
  onPrint: () => void;
}) {
  if (!brief.verdict) {
    return (
      <p className="callout" role="status">
        {brief.headline}
      </p>
    );
  }

  return (
    <article>
      <header className="verdict-row">
        <p className={`badge badge-${brief.verdict.replace(/\s+/g, '-').toLowerCase()}`}>{brief.verdict}</p>
        <dl className="counts">
          <div>
            <dt>Breaking</dt>
            <dd>{brief.counts.breaking}</dd>
          </div>
          <div>
            <dt>Risky</dt>
            <dd>{brief.counts.risky}</dd>
          </div>
          <div>
            <dt>Safe</dt>
            <dd>{brief.counts.safe}</dd>
          </div>
        </dl>
        <p className="timestamp">
          Generated <time dateTime={brief.generatedAt}>{new Date(brief.generatedAt).toLocaleString()}</time>
        </p>
      </header>
      {brief.headline ? <p className="callout">{brief.headline}</p> : null}

      <div className="no-print actions">
        <button type="button" className="btn" onClick={onCopy}>
          Copy as Markdown
        </button>
        <button type="button" className="btn" onClick={onDownload}>
          Download .md
        </button>
        <button type="button" className="btn" onClick={onPrint}>
          Print / Save PDF
        </button>
      </div>
      {copyStatus ? (
        <p id="copy-status" className="hint no-print" role="status">
          {copyStatus}
        </p>
      ) : null}

      <h2>Broken or risky contracts</h2>
      {brief.findings.length === 0 ? (
        <p>No contract changes.</p>
      ) : (
        <div className="table-scroll">
          <table>
            <caption className="sr-only">Contract findings</caption>
            <thead>
              <tr>
                <th>Severity</th>
                <th>Rule</th>
                <th>Model</th>
                <th>Column</th>
                <th>Before</th>
                <th>After</th>
                <th>Message</th>
                <th>Contract</th>
              </tr>
            </thead>
            <tbody>
              {brief.findings.map((finding) => (
                <tr key={finding.id}>
                  <td>
                    <SeverityMark severity={finding.severity} />
                  </td>
                  <td>{finding.rule}</td>
                  <td>{finding.table}</td>
                  <td>{finding.column ?? '—'}</td>
                  <td>{finding.before}</td>
                  <td>{finding.after}</td>
                  <td>{finding.message}</td>
                  <td>{finding.contractBreak ? <span className="chip chip-contract">contract</span> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2>Affected downstream</h2>
      {brief.impactNote ? <p className="callout">{brief.impactNote}</p> : null}
      {brief.impacts.length === 0 && !brief.impactNote ? <p>No downstream nodes affected.</p> : null}
      {brief.impacts.length > 0 ? (
        <div className="table-scroll">
          <table>
            <caption className="sr-only">Downstream nodes affected by the change</caption>
            <thead>
              <tr>
                <th>Severity</th>
                <th>Node</th>
                <th>Type</th>
                <th>Owner</th>
                <th>Hops</th>
                <th>Reason</th>
                <th>Changes</th>
              </tr>
            </thead>
            <tbody>
              {brief.impacts.map((impact) => (
                <tr key={impact.nodeId}>
                  <td>
                    <SeverityMark severity={impact.severity} />
                  </td>
                  <td>{impact.nodeId}</td>
                  <td>{impact.nodeType}</td>
                  <td>{impact.owner}</td>
                  <td>{impact.depth}</td>
                  <td>{impact.reason}</td>
                  <td>
                    <ul className="chips">
                      {impact.changes.map((change) => (
                        <li key={change} className="chip">
                          {change}
                        </li>
                      ))}
                    </ul>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <h2>Who to notify</h2>
      {brief.notify.length === 0 ? (
        <p>{brief.impactNote ? 'No owners to notify until a lineage map is added.' : 'No owners to notify.'}</p>
      ) : (
        <ul className="notify">
          {brief.notify.map((group) => (
            <li key={group.owner}>
              <strong>{group.owner}</strong>
              <span className="notify-nodes">{group.nodes.join(', ')}</span>
              <SeverityMark severity={group.severity} />
            </li>
          ))}
        </ul>
      )}

      <h2>Suggested next steps</h2>
      {brief.steps.length === 0 ? (
        <p>No follow-up required.</p>
      ) : (
        <ol>
          {brief.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      )}

      <h2 className="no-print">Markdown</h2>
      <textarea id="markdown-output" className="no-print markdown" readOnly value={markdown} rows={12} aria-label="Brief as Markdown" />
    </article>
  );
}

function SeverityMark({ severity }: { severity: Severity }) {
  return <span className={`sev sev-${severity.toLowerCase()}`}>{severity}</span>;
}
