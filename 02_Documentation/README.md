# NyayaFlow · Technical guide

**Live application: [https://nyayaflow.cloud.run/](https://nyayaflow.cloud.run/)** · [Demo recording](https://drive.google.com/file/d/1e2OaJfb9CJCvVqnKcCah02jrxOTPGMvU/view?usp=sharing) · [Full submission ZIP](https://github.com/Deep-ai5/nyayaflow-hackfusion-submission/releases/download/hackfusion-4.0/NyayaFlow_HackFusion_4.0.zip) · [Codebase ZIP](https://github.com/Deep-ai5/nyayaflow-hackfusion-submission/releases/download/hackfusion-4.0/NyayaFlow_Source_Code.zip) · [PowerPoint](../05_Presentation/Project_Presentation.pptx) · [Slides PDF](../05_Presentation/Project_Presentation.pdf)

**HackFusion 4.0** · Team NyayaFlow · AI for Governance & Public Services

**Problem:** Agentic AI System for Intelligent Grievance Redressal

[All downloads](../README.md) · [Project overview](Project_Overview.pdf) · [Eight innovations](Innovations.md) · [Evidence index](Project_Evidence.json) · [Installation](../06_Setup_Instructions/Installation_Guide.md) · [Run the demo](../03_Demo/README.md) · [Test cases](../04_Test_Cases/Test_Cases.pdf) · [Public dashboard](https://nyayaflow.cloud.run/traces)

A resident should be able to report a broken road in their own words, see who will act and challenge an ineffective repair without starting again. District staff need the filing date, local rule, linked work, review history and evidence behind each decision. NyayaFlow connects those needs through a case ID. The included district, staff queue and departmental work orders are synthetic.

## Architecture

![Resident and officer clients reach an Express API. The agent pipeline proposes actions. Server policy and human approvals govern case changes. SQLite, an outbox and a redacted public trace record the result.](Architecture_Diagram.png)

| Layer | Responsibility | Source |
| --- | --- | --- |
| Citizen and staff clients | React 19, TypeScript, Vite and Tailwind. Intake, multilingual readback, tracking, staff review, administrative controls, public inspection. | [App](../01_Source_Code/Frontend/src/App.tsx) · [Citizen flow](../01_Source_Code/Frontend/src/components/SimpleCitizenFlow.tsx) · [Officer console](../01_Source_Code/Frontend/src/components/OfficerConsole.tsx) |
| API and identity | Node 24 and Express. Public summaries, bearer sessions, case ownership, staff roles, geographic scope, request limits and server-sent updates. | [Server](../01_Source_Code/Backend/src/appServer.ts) · [Routes](../01_Source_Code/Backend/src/routes.ts) · [Authorization](../01_Source_Code/Backend/src/security/auth.ts) |
| Decision support | Proposes a structured draft, retrieves related history, checks incident similarity, flags hazards, applies local rules and forecasts delay. | [Pipeline](../01_Source_Code/Backend/src/agents/pipeline.ts) · [Model router](../01_Source_Code/Backend/src/llm/dualEngineRouter.ts) · [Incident and SLA logic](../01_Source_Code/Backend/src/agents/incidentAndSla.ts) |
| Action controls | Checks actor, operating mode, confidence, fallback status, policy version, approval and case version. Records allowed operations or a reason to pause. | [Policy engine](../01_Source_Code/Backend/src/controlPlane/policyEngine.ts) · [Workflow actions](../01_Source_Code/Backend/src/workflow/routes.ts) |
| Data | Local SQLite and synthetic CSVs. Optional PostgreSQL, Supabase REST synchronization, Redis and object storage. | [Data guide](../01_Source_Code/Database/README.md) · [Case store](../01_Source_Code/Backend/src/db/store.ts) |
| Communication | Stores intended actions in the outbox, checks eligibility before delivery, records channel receipts and publishes sanitized decisions. | [Outbox](../01_Source_Code/Backend/src/controlPlane/outboxDelivery.ts) · [Public shares](../01_Source_Code/Backend/src/observability/publicShares.ts) · [Trace UI](../01_Source_Code/Frontend/src/components/PublicTraceView.tsx) |

## From complaint to decision

1. **Intake.** A resident speaks or types in Marathi, Hindi or English. The draft proposes the issue and place. The resident can supply missing details and must confirm filing. Browser and provider support determine speech availability. Text works on the local profile.
2. **Search.** The application retrieves similar reports from 800 historical cases, with local TF-IDF search available without a remote model. Incident scoring combines text similarity (55%), location (30%) and time (15%). Staff can inspect and unlink a proposed group. Every reporter retains a personal reference.
3. **Policy.** Server-side rules check the proposed operation and its actor. Local overrides can change the department, deadline and required answers. The judge profile starts in `GUARDED` mode. A fallback classification cannot independently authorize a work order. AI does not decide liability or automatically reject a grievance.
4. **Priority.** Staff can inspect severity, affected people, assignment and deadlines. Risk estimates depend on available historical durations. A group of duplicate reports and multiple failures after a confirmed repair are evaluated separately.
5. **Action.** The server records a decision, requests review or dispatches a simulated order when authorized. Officers can assign tasks and review evidence. Field completion can close the case after the applicable checks. A citizen dispute reopens the same reference and escalates responsibility.

These are the five stages presented by the public trace. Several agents can contribute to one stage. Inspect an ordinary local ticket through **Public Traces** while signed out to compare its sanitized decision with the staff view. In the recorded water case, the [receipt](../03_Demo/Screenshots/D03_QR_receipt.png) includes a locality. The [public agent handoffs](../03_Demo/Screenshots/D06_Agent_handoffs.png) show which decisions paused. At 01:03 the policy explanation gives both the 83% classification score and the 85% requirement for automatic dispatch.

## REST and mock services

The table uses paths relative to `http://127.0.0.1:3100/api/v1`. Replace 3100 with the selected port. Requests with a body use JSON. For protected routes the client attaches the logged-in user's bearer token. Use [the typed client](../01_Source_Code/Frontend/src/api/client.ts) for the precise payloads; [the OpenAPI endpoint](http://127.0.0.1:3100/api/v1/openapi.json) lists selected operations.

| Operation | Route | Contract in the local demo |
| --- | --- | --- |
| Inspect service | `GET /health`, `/categories`, `/departments`, `/policy/active` | Public service state and reference data |
| Register and sign in | `POST /auth/register`, `POST /auth/login` | Registration takes `full_name`, `email`, `password` for a citizen. Login takes `email` and `password`. Staff creation uses authorized `/auth/users`. |
| Review a draft | `POST /intake/draft` | Signed-in request, e.g. `{"language":"en","text":"Potholes by the station in Nanded"}`. A draft has no filing receipt. |
| File a ticket | `POST /grievances` | Citizen confirmation, [sample payload](../04_Test_Cases/Sample_Test_Data/station-road.json) and stable `X-Idempotency-Key`. A successful response includes `id`, `trace_id`, status and department. |
| Track | `GET /grievances`, `GET /grievances/:id` | List contains `items`, `total` and scope. Case detail includes permitted workflow data. Citizen ownership and staff jurisdiction apply. |
| Compare cases | `POST /intelligence/retrieve`, `POST /intelligence/duplicates`, `GET /intelligence/sla-risk` | Retrieval is advisory; duplicate and SLA endpoints require staff access. |
| Change policy | `POST /admin/policy/preview`, `POST /admin/policy/activate` | Admin submits `version` and a map of filenames to CSV text, or a bundled `preset`. Activation checks the preview `digest`. Versions advance in order. |
| Follow up and act | `POST /grievances/:id/workflow/:action` | `answers`, `pipe`, `transfer`, `done`, `evidence`, `review`, `completion` and other actions take the displayed `version` plus action data. Role and review requirements differ by action. |
| Decide and dispatch | `POST /approvals/:approvalId/approve`, `POST /work-orders`, `GET /outbox` | Staff-only path with action-specific checks. The local outbox is evidence of the intended dispatch. No municipal endpoint is connected by default. |
| Reopen | `POST /grievances/:id/dispute` | Owner requests a dispute on the current version. Review the updated owner and history on the same ID. |
| Check alerts | `GET /officer/notifications/status`, `POST /officer/notifications/manual-alert` | Masked server destinations; case alerts require `grievance_id`, `case_version`, selected `channels`, subject and message. Use the automated simulation on the keyless profile. |
| Inspect decisions | `GET /traces`, `/traces/:traceId`, `/traces/:traceId/public-link` | Signed-out summary and a separate verification step for external links. A missing public copy yields a null link. |
| Inspect or propose tools | `GET /tools`, `POST /tools/execute` | Tool discovery is public. Execution requires a session, the correct role and operation-specific policy checks. |
| Exercise safety | `POST /safety-proof/run-all` | Administrator only. Ten isolated checks and a separate routine simulation. |

**Retry semantics.** After a lost filing response, retry the same confirmed payload, account and submission key. A changed complaint requires a new review and submission key. For an edit conflict (`409`), refresh the case and review the change before trying again. `401` requires a sign-in and `403` indicates a permission or policy denial. The [judge check](../01_Source_Code/Other_Files/scripts/judge-check.mjs) is a runnable example of the main REST exchange without static tokens.

**What is simulated.** The browser exercises use a real local API and disposable SQLite for the main workflows. `--desk` substitutes the notification status and send responses, allowing a reproducible partial failure and an email-only retry. The alert tests also exercise the server routes, formatting, queue retries and public-link checks with isolated transports. `--repairs` supplies a controlled browser feed for version conflicts. The dashboard's routine case is a synthetic simulation. These demonstrations never establish real-world delivery or repair quality.

## Seven extension workflows

| Requirement | Local behavior | Reproduce after setup |
| --- | --- | --- |
| 01 · Changing rules | Preview V2–V4, reject unsafe input, migrate eligible cases from their original filing dates and refresh approval. | `npm run policy:check` and `npm run smoke -- --browser` |
| 02 · Untrusted content | Treat complaint and retrieval text as data. Preserve a legitimate issue, hold a suspect operation and retain server-side role checks. | [Text handling tests](../01_Source_Code/Backend/src/controlPlane/untrusted.test.ts) in `npm test` |
| 03 · Linked work | Pipe repair precedes road restoration. Lighting can proceed independently. Returning a task to a previous department triggers senior review. | [Workflow tests](../01_Source_Code/Backend/src/workflow/workflow.test.ts) and `--browser` |
| 04 · Evidence | Identical before and after images require a different supervisor or administrator to review them. | [Evidence tests](../01_Source_Code/Backend/src/workflow/evidence.test.ts) and `--browser` |
| 05 · Connectivity and silence | A pending filing can retry after reconnect. The V2 water case posts reminders at 24 and 48 hours and flags human attention at 72 hours. | `npm run smoke -- --offline --timers` |
| 06 · Recurrence | A third qualifying episode following two repairs can prompt preventive inspection within the 180-day window. Staff decide whether to inspect. | [Recurrence tests](../01_Source_Code/Backend/src/workflow/recurrence.test.ts) and `--browser` |
| 07 · Disputes and escalation | Reopening preserves the case ID. In the V2 timer example, missed deadlines at 96, 120 and 132 hours move through supervisor, senior and human intervention. | `npm run smoke -- --browser --timers --repairs` |

## Privacy and integrations

- The signing secret and provider keys live on the server. The local build serves `dist/client` separately from database files and server bundles. Citizens can access their own cases. Junior officers require a taluka assignment. Officer scope depends on the account. Supervisors and administrators have district access. Administrator-only actions include policy activation and the safety sandbox.
- Ordinary public traces use `PII_REDACTED_COARSE_GEO_ONLY`. Protected responses use `PROTECTED`, withhold location and omit detailed stages. Sensitive, identity-hiding, danger and blocked-content cases have additional [privacy restrictions](../01_Source_Code/Backend/src/workflow/privacy.ts). External links require anonymous verification of the matching identifiers. The hosted dashboard and the local store have different data.
- [Hermes, OpenClaw and MCP](Integration_References.md) use the authenticated REST interface. Standalone MCP exposes reads. Writes need independent host authorization and, for filing, citizen confirmation. The local test verifies the adapters without operating any third-party agent account.
- The [environment guide](../06_Setup_Instructions/Environment_Configuration.md) describes opt-in email, Telegram, WhatsApp, AI, voice, tracing and storage. External integrations can process raw audio or images. Keep real resident data out of this demonstration.

## Results and interpretation

The Node 24 run passed **295 application tests**, including **51 alert and share tests**, and all eight named browser scenarios. `policy:check` validated 24,000 rows with categories and talukas supplied. That result measures rule application. Use the separate text checks to assess classification:

| Synthetic evaluation | Observed | Interpretation |
| --- | --- | --- |
| Development intake and retrieval | 30/30 category matches, 20/20 first retrieved categories | Known development examples with V1 reference data |
| Transfer, field and blind probes | 15/15, 32/32 and 20/24 matches | Previously exercised V4 sets; these have informed iteration |
| Separate V4 holdout | 22/36 matches: Marathi 3/9, Hindi 6/9, English 6/9, mixed 7/9 | 14 misses, including two above 0.85 confidence. All 36 proposed fallback orders were denied or held for review. |

## Known limits

Existing task dates can diverge from the updated case deadline. Image processing can strip capture time and GPS. The reopened case view omits the original completion note and prior photographic assessments; the separate audit view can omit timer transitions. Locality abbreviations can split related episodes. The browser can lose unsent work if its site storage is cleared. Speech availability varies. The Marathi holdout needs further investigation with fresh, consented examples. Operator delivery, shared database leases, production capacity and physical field outcomes require separate validation.

**References:** [HackFusion problem statement](https://hackfusion.in/problem-statement), organizer-supplied synthetic [datasets and policy versions](../01_Source_Code/Database/), [integration notes](Integration_References.md), [test procedures](../04_Test_Cases/Test_Cases.pdf) and [license](../LICENSE).
