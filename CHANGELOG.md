# Changelog

## 0.1.1 - 2026-12-08

- Group downstream impact to one row per node: minimum hops, strongest reason, worst severity, and the change labels that reach it.
- Propagate a direct column hit when the next node uses a column of the same name; other downstream nodes stay "downstream of change".
- Who to notify is one line per owner (affected nodes and worst severity), sorted by severity.
- Contract breaks are a separate "contract" tag. Finding messages no longer append "Contract break."
- Downstream change labels render as chips. Generated time uses the viewer's local clock. Tables scroll inside their wrapper at narrow widths.
- Markdown export matches the grouped node and owner tables.
- Print hides the input panel and actions so the sample brief fits on one Letter/A4 page.

### Tooling

Code written with the Cursor agent CLI (model grok-4.7-low-fast).

## 0.1.0 - 2026-12-08

- One-page schema brief for SQL DDL, dbt models, and dbt schema YAML, from a unified diff or a before/after paste.
- Deterministic contract rules: drops, renames, type widening and narrowing, nullability, primary keys, unique tests, accepted values, and enforced contracts.
- Downstream impact from a lineage YAML graph, with owners, hop count, and direct column hits.
- Markdown copy, download, and print.
- Sample ecommerce diff and lineage. Vitest and Playwright coverage.
- Static hosting config for AWS Amplify Gen 3 (`amplify.jsonc`, Vite `dist`, SPA fallback).

### Tooling

Code written with the Cursor agent CLI (model grok-4.7-low-fast) using the AWS Agent Toolkit aws-amplify skill.
