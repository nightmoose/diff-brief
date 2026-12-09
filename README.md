# Diff Brief

Diff Brief is a one-page briefing tool for data teams. Analytics engineers and data engineers waste time hand-checking pull requests for schema changes: a renamed column, a narrower type, or a dropped accepted value can break a contract long before a dashboard goes blank. Paste a unified diff (SQL or dbt `schema.yml`) or a before/after schema, optionally add a lineage map, and read which contracts break, how badly, and which downstream models, jobs, dashboards, exports, and models are in the path.

Category: workplace efficiency.

Live app: https://main.dpyqq35ltjl69.amplifyapp.com

![Diff Brief](docs/screenshot.png)

## How it works

Everything runs in the browser with deterministic rules. Nothing you paste is uploaded.

The change is parsed into two schema snapshots. SQL `CREATE TABLE` statements contribute columns, types, nullability, primary keys, and unique constraints. dbt `SELECT` models contribute output columns, including `expression as alias` renames. dbt schema YAML contributes `data_type`, `not_null` and `primary_key` constraints, `not_null` / `unique` / `accepted_values` tests, and `config.contract.enforced`.

Each finding has an id, rule, severity (`BREAKING`, `RISKY`, or `SAFE`), table or model, column, before, after, and message.

| Rule | Severity |
| --- | --- |
| `table_dropped`, `column_dropped` | BREAKING |
| `column_renamed` | BREAKING. A dropped column and an added column in the same table with the same type and a Levenshtein ratio of at least 0.5 are reported as `renamed X -> Y`. An `as alias` rename is reported the same way. |
| `type_changed` | RISKY when the type widens (`int` to `bigint`, `varchar(n)` to a longer varchar, `float` to `double`, `date` to `timestamp`, numeric precision or scale increase). BREAKING when it narrows or changes family (for example `varchar` to `int`, `bigint` to `int`, `timestamp` to `date`, or a smaller `numeric(p,s)`). |
| `nullability_tightened` | RISKY when a nullable column becomes `NOT NULL` or gains a `not_null` test or constraint. |
| `nullability_loosened` | RISKY when `NOT NULL` is removed from a primary key or a column with a unique test. SAFE otherwise. |
| `primary_key_changed` | BREAKING |
| `unique_test_removed` | RISKY |
| `accepted_values_removed_value` | BREAKING. The message lists the removed values. |
| `accepted_values_added_value` | RISKY. Downstream `CASE` expressions may miss the new value. |
| `contract_enforced_turned_off` | RISKY |
| `column_added` | SAFE, or RISKY when the model contract is enforced. |
| Contract break | Any BREAKING change on a model with `contract.enforced: true`. |

Identifiers are compared case-insensitively, with quotes and backticks stripped. `schema.table` names are supported.

Impact analysis builds a graph from the lineage YAML and walks downstream (breadth-first) from each BREAKING or RISKY object. A node that lists `uses_columns` for the changed table and includes the affected column is a direct column hit. Other downstream nodes are marked downstream of the change, with hop count, type, and owner. Rows are deduplicated and sorted by severity, then depth. If lineage is empty, contract findings still appear with the note `Impact unknown: add lineage`.

The verdict is **BLOCK MERGE** when any finding is BREAKING, **REVIEW** when the worst finding is RISKY, and **SAFE TO MERGE** otherwise. Suggested next steps are fixed templates per rule (keep the old column as an alias for one release, add a migration note, bump the contract version).

You can copy the brief as pull-request markdown, download a `.md` file, or print / save PDF.

## Run locally

```bash
npm install
npm run dev
```

Then open the URL Vite prints (default `http://localhost:5173`).

Other scripts:

- `npm run lint` — `tsc --noEmit`
- `npm test` — Vitest unit tests
- `npm run build` — static build in `dist/`
- `npm run preview` — serve `dist/` (default `http://localhost:4173`)
- `npm run test:e2e` — Playwright against `BASE_URL` (default `http://localhost:4173`), using the inst## Deploy to AWS Amplify

The live app is a static site on AWS Amplify Hosting (manual deploy of the built `dist/` folder, production branch `main`), with no backend, database, sign-in, functions or any other AWS service. Running cost: effectively $0 (free tier allowances, no build minutes because it is a manual deploy, no log delivery).

```bash
npm ci && npm run build
# zip the contents of dist/ into dist.zip, then:
aws amplify create-app --name diff-brief --platform WEB
aws amplify create-branch --app-id <appId> --branch-name main --stage PRODUCTION --no-enable-auto-build
aws amplify create-deployment --app-id <appId> --branch-name main      # prints zipUploadUrl and jobId
curl -X PUT -H 'Content-Type: application/zip' --data-binary @dist.zip "<zipUploadUrl>"
aws amplify start-deployment --app-id <appId> --branch-name main --job-id <jobId>
```

The site is then served at `https://main.<appId>.amplifyapp.com`. The repo also carries `amplify.jsonc` for the Amplify Gen 3 CLI (`aws amplifygen3 create`, `deploy`), which needs permission to create the service roles it manages; see `docs/DEPLOY.md`.

The project was built with the AWS Agent Toolkit `aws-amplify` skill, installed with `npx skills add aws/agent-toolkit-for-aws/skills --skill aws-amplify` (see `skills-lock.json`) and with `aws agent-toolkit add-skill --skill-name aws-amplify`.

#AWSAmplifyCompetition
