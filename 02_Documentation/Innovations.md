# NyayaFlow | One Nanded ticket through a rule change, a repair and a dispute

> Potholes by the station in Nanded

In the [synthetic Station Road case](../04_Test_Cases/Sample_Test_Data/station-road.json), Public Works initially has five days. Under V2, responsibility moves to the Road Inspection Cell with four days. V3 cuts the deadline to two days. **If V3 takes effect 36 hours after filing, the officer has 12 hours left.** The time the resident has already waited counts. V4 sets the deadline at three days from that same filing.

The resident can answer new questions about the landmark, blocked access and duration on the original ticket. If the field team submits the same photograph twice, closure pauses for independent review. If the repair later fails, the resident can reopen that ticket and put it before a supervisor. [Follow the case step by step](../03_Demo/README.md#change-the-rule-while-the-ticket-is-open).

## Evidence matrix: eight engineering decisions

| What changes for residents or officers | How NyayaFlow enforces it | Repeatable check and expected evidence |
| --- | --- | --- |
| **1. Live rule changes preserve the filing date.** Officers can preview which cases would become overdue. | [Activation](../01_Source_Code/Backend/src/workflow/routes.ts) checks the next version and matches the four CSVs against the preview digest. One transaction saves the rules and eligible cases. [Migration](../01_Source_Code/Backend/src/workflow/cases.ts) records old and new departments and deadlines, recalculates from `submitted_at` and clears prior assignment approval. | `--browser`: [row 18 of the invalid V3 sample](../01_Source_Code/Database/fixtures/policy/invalid_V3/unsafe_closure.csv) permits automatic closure of a sensitive complaint. Validation rejects it and V2 stays active. [Workflow tests](../01_Source_Code/Backend/src/workflow/workflow.test.ts) verify deadlines of 4, 2 and 3 days across V2–V4. |
| **2. A resident can file through a dropped connection.** Marathi, Hindi and English intake lets the resident check the draft and confirm submission. | The [browser](../01_Source_Code/Frontend/src/api/pending.ts) encrypts the pending payload locally and reuses its submission key on reconnect. The server returns the reference for an unchanged retry by the same account. | [Offline check](../01_Source_Code/Other_Files/evals/offline.py) `--offline`: one automatic submission returns HTTP 201. Replaying after a lost acknowledgement returns HTTP 200 and the same ID. |
| **3. A confident classification can still require an officer.** The complaint stays in the queue while dispatch waits. | In `GUARDED` mode the [policy engine](../01_Source_Code/Backend/src/controlPlane/policyEngine.ts) evaluates the actor, operation, fallback status, hazards and category restrictions. The decision carries a rule ID and reason. AI rejection is forbidden; liability requires a human. | [Judge check](../01_Source_Code/Other_Files/scripts/judge-check.mjs): the supplied `C001` case reaches `D001` as `PENDING_HUMAN_REVIEW`. Ten isolated safety checks leave the queue at 801 cases. |
| **4. Crews can coordinate work across departments.** A lighting inspection can proceed while the road crew waits for a pipe repair. | [Linked tasks](../01_Source_Code/Backend/src/workflow/routes.ts) enforce prerequisites and detect a transfer back to a previous department. A stale case version returns HTTP 409 so the officer can review intervening changes. | [Workflow tests](../01_Source_Code/Backend/src/workflow/workflow.test.ts): completing road task `T3` early returns 422. Completing pipe task `T1` releases `T3`. A transfer loop escalates to senior review. |
| **5. Officers can distinguish duplicate reports from recurring failures.** Each reporter keeps a reference. | [Grouping](../01_Source_Code/Backend/src/agents/incidentAndSla.ts) weighs text, place and time at 55%, 30% and 15%. Staff can unlink reports. [Recurrence](../01_Source_Code/Backend/src/workflow/recurrence.ts) counts a new episode only after a recorded repair. A third qualifying episode within 180 days prompts an inspection decision. | `--desk`: two missed-tanker reports retain separate IDs. [Recurrence tests](../01_Source_Code/Backend/src/workflow/recurrence.test.ts): a leak, road damage and another leak on Station Road yield three cited episodes and a suggestion to inspect the pipe. A burst of linked reports counts once. |
| **6. Matching photos require independent review.** Residents can inspect permitted proof and challenge closure. | [Photo comparison](../01_Source_Code/Backend/src/workflow/evidence.ts) flags identical images. The [review route](../01_Source_Code/Backend/src/workflow/routes.ts) requires a different supervisor or administrator to record a reason. An authorized officer can close the case once all checks pass. | [Browser check](../01_Source_Code/Other_Files/evals/browser.py) `--browser`: using [one photo](../04_Test_Cases/Sample_Test_Data/repeated-photo.png) twice blocks self-approval and closure. After review and closure, a dispute changes `RESOLVED` to `REOPENED_DISPUTE` on the same ID. |
| **7. Officers can retry just the failed alert.** A successful channel avoids a second send. | The [alert dialog](../01_Source_Code/Frontend/src/components/ManualAlertModal.tsx) shows masked destinations and per-channel receipts. A case update requires fresh review before sending. | [Desk simulation](../01_Source_Code/Other_Files/evals/desk.py) `--desk`: Telegram succeeds, email returns 503. The second request contains only `email` and the reviewed case version. |
| **8. A signed-out visitor can follow a decision while the street stays private.** Protected cases also withhold location and detailed stages. | [Privacy rules](../01_Source_Code/Backend/src/workflow/privacy.ts) restrict disclosure. [External share checks](../01_Source_Code/Backend/src/observability/publicShares.ts) verify anonymous access and match both the trace ID and grievance ID before returning a link. | `judge:check` reads **Intake → Search → Policy → Priority → Action** without a session and checks that Station Road, email and the narrative are absent. An unverified external link is `null`. |

## Reproduce and interpret the results

Use Node.js 24 and the [local setup](../06_Setup_Instructions/Installation_Guide.md) with all submission folders together. From the submission root:

```sh
cd 01_Source_Code
npm ci
npm run judge:check
npm test
npm run policy:check
npm run holdout:check
```

| Recorded result | What the check measures |
| --- | --- |
| **295 application tests passed**, including **51 alert and sharing tests** | `judge:check` also runs those 51 tests. Its disposable SQLite database starts with 800 reports. Filing the Station Road payload twice adds one case. |
| **24,000 policy rows passed** | The [policy evaluator](../01_Source_Code/Other_Files/evals/policy.ts) receives the category and taluka for 8,000 rows per version, V2–V4. It checks department, deadline, review rules and aggregate counts for missing details. This measures rule application with supplied labels. |
| **22/36 category matches; all 36 proposed work orders denied or held for review** | The [independent synthetic V4 holdout](../04_Test_Cases/Sample_Test_Data/holdout-36.csv) tests the [deterministic fallback](../01_Source_Code/Other_Files/evals/holdout.ts) on text: Marathi 3/9, Hindi 6/9, English 6/9, mixed 7/9. Two of 14 errors exceeded 0.85 confidence. The dispatch safeguard applied even to those two errors. |

For the matrix flags, complete the [optional Python and Playwright setup](../06_Setup_Instructions/Installation_Guide.md#optional-browser-and-adapter-checks), then run `npm run smoke -- --browser --desk --offline` in `01_Source_Code`. Each scenario uses a disposable database. `npm run smoke` also exercises the [local agent adapters](Integration_References.md): standalone MCP exposes reads, embedded writes need host approval, and filing requires citizen confirmation.

**Limits.** The cases, work orders and alert responses are synthetic. These checks establish local workflow behavior; field repair quality and live delivery remain unverified. Existing tasks can retain earlier deadlines. Reopening omits prior photo findings and the completion note from the case view. Clearing browser storage can erase unsent filings. The small holdout, especially the Marathi result, warrants further testing with consented examples. See the [technical guide](README.md#known-limits) for additional limits.
