# Sample test data

All records and photographs here are synthetic. Use them only on the local judge installation. The CSV files are UTF-8 with a byte-order mark so the Indic text opens correctly in spreadsheet software.

| File | How to use it | Expected observation |
| --- | --- | --- |
| [station-road.json](station-road.json) | `npm run judge:check` sends this confirmed citizen payload twice with the same submission key on an isolated V1 database. For the UI, type just `original_text` and review the draft. | `C001`, `D001`, `PENDING_HUMAN_REVIEW`; one new reference. The REST example supplies its category explicitly. |
| [intake-30.csv](intake-30.csv) | Select a row, choose its language, paste the `text` field into typed intake and compare the proposal with the expected columns. | The local development benchmark matches 30/30 categories. It includes code-mixed examples. `npm run intake:check` uses the [source cases](../../01_Source_Code/Other_Files/evals/benchmark_30_utterances.ts). |
| [holdout-36.csv](holdout-36.csv) | Compare the 36 unseen-at-tuning text examples against the V4 labels. Run `npm run holdout:check` for a direct evaluation against the [fixed source set](../../01_Source_Code/Other_Files/evals/holdout.ts). | 22/36 category matches. The exercise also checks that the fallback cannot authorize any of these 36 work orders. |
| [duplicate_pairs.jsonl](duplicate_pairs.jsonl) | One JSON object per line. Compare `a` and `b` using text, area and filing time. `same_incident` is the reference label. | 14 labelled pairs for inspection. Use `npm run smoke -- --desk` for the separate end-to-end missed-tanker example. |
| [repeated-photo.png](repeated-photo.png) | Upload this same file for **Before photo** and **After photo** in the V4 road exercise. | Identical photos trigger independent review. A different supervisor or administrator must assess them. |

## Versioned inputs

For the administration exercise use [V2](../../01_Source_Code/Database/fixtures/policy/V2/), [V3](../../01_Source_Code/Database/fixtures/policy/V3/) and [V4](../../01_Source_Code/Database/fixtures/policy/V4/) in order. The four upload files per version are `department_directory.csv`, `fields.csv`, `grievance_category_master.csv` and `local_rules.csv`. Use the compressed test rows only with the evaluator. The [invalid V3 folder](../../01_Source_Code/Database/fixtures/policy/invalid_V3/) contains replacement category masters to try while V2 is active.

The [test case book](../Test_Cases.pdf) gives the prerequisites, steps and expected outcomes. The [demo guide](../../03_Demo/README.md) follows a resident and an officer through the same ticket.
