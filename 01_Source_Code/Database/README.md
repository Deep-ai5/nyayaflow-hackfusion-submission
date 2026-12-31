# Data and storage

Run commands from `01_Source_Code`. The default judge profile uses Node 24's built-in SQLite support. The server creates `data/nyayaflow-latest.sqlite` at first start, outside the web document root. No database dump or manual import is required.

## Local data

- [SQLite_Schema.sql](SQLite_Schema.sql) is a reference copy of the startup DDL in [persistence.ts](../Backend/src/db/persistence.ts). The local store uses write-ahead logging. `nyayaflow_records` holds typed JSON records. A unique submission-key index supports retries. `nyayaflow_sync_outbox` and `nyayaflow_jobs` support queued work.
- [csvParser.ts](../Backend/src/db/csvParser.ts) loads the V1 [30 categories](seed/grievance_category_master_ac74d7cf.csv), [20 departments](seed/department_directory_b4d2be04.csv) and [800 historical reports](seed/mock_grievance_history_75c0dc27.csv). The reference corpus feeds retrieval. `NYAYAFLOW_SEED_DEMO=true` also makes a synthetic queue available to staff on a fresh database. Citizens have separate case ownership.
- Keep the CSV names and relative paths intact. The other [seed files](seed/) are supplied dataset materials. These records are synthetic. Use the versioned packages below for the policy uploader.

## Policy packages

| Package | Departments | Categories | Fields | Local rules | Test rows |
| --- | ---: | ---: | ---: | ---: | ---: |
| [V2](fixtures/policy/V2/) | 28 | 40 | 4 | 160 | 8,000 |
| [V3](fixtures/policy/V3/) | 28 | 50 | 6 | 200 | 8,000 |
| [V4](fixtures/policy/V4/) | 28 | 60 | 8 | 240 | 8,000 |

From **Officer Desk → Rules & SLA**, select the four `.csv` files from the next version together. Preview before activation. Keep `policy_cases.csv.gz` for `npm run policy:check`; it supplies labelled input rows to the evaluator. The [invalid V3 replacements](fixtures/policy/invalid_V3/) exercise validation. Use the [demo procedure](../../03_Demo/README.md) to keep the file names correct.

## Optional shared services

[Supabase migrations](supabase/migrations/) contain the ordered PostgreSQL scripts `0001` through `0006`. The [consolidated bootstrap](supabase/bootstrap_all.sql) is used by the [server migration path](../Backend/src/db/pgRepository.ts) along with follow-up migrations. Review extension, role and database privileges in an isolated environment before running any schema operation. The local judge setup runs neither path.

REST synchronization and shared PostgreSQL transactions are distinct modes. With REST credentials, no pool URL and no requirement to use shared storage, the application can keep SQLite as the transaction store and synchronize in the background. Multi-replica operations need a properly configured PostgreSQL service, and Redis for the corresponding coordination scenario. The optional [PostgreSQL harness](../Other_Files/evals/postgres-smoke.mjs) expects local binaries and pgvector. The submission results cover SQLite; no production database or replica test is implied.
