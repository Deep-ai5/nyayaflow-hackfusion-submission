# NyayaFlow Python adapters

Hermes, MCP and OpenClaw share [nyaya_rest.py](nyaya_rest.py) and the [tool schemas](hermes-agent/hermes_tool_definitions.json). Keep this directory layout when deploying. Calls reach the running NyayaFlow API and can change stored records. The server checks authorization and policy.

## Connection and credentials

- Set `NYAYAFLOW_API_URL` before importing the adapters (default `http://localhost:3000/api/v1`). Use a trusted HTTPS endpoint including `/api/v1`. HTTP is restricted to loopback; redirects are refused.
- Supply `NYAYAFLOW_API_TOKEN` as the user's NyayaFlow session token, for example from `POST /api/v1/auth/login`. The client adds `Authorization: Bearer` on every request. The host handles login and renewal. Keep tokens out of prompts, tool arguments and logs.
- The token is process-wide. Isolate users in separate processes or implement per-user credential handling before serving multiple users. Never share a staff credential with a citizen channel.

## REST tools

| Name | Request relative to the API base | Access |
| --- | --- | --- |
| `get_category_rules` | `GET /categories` | Read |
| `search_historical_cases` | `POST /intelligence/retrieve` | Advisory read |
| `inspect_public_sanitized_trace` | `GET /traces/{trace_id}` | Read |
| `submit_confirmed_grievance` | `POST /grievances` | Host approval and citizen consent |
| `create_policy_gated_work_order` | `POST /work-orders` as `AI_SYSTEM` | Host approval and server authorization |

Work orders record an internal outbox entry. A response does not establish delivery to a department. None of these adapters can close, reject or reopen a case.

## Where confirmation happens

- **Hermes:** `hermes_runner.py` describes all five tools in ChatML. `nyayaflow_tools.py` registers only reads in `HERMES_TOOL_MANIFEST`. Trusted host code must verify the proposed action and pass `confirmed_by_host=True` separately for each write. Never derive that keyword from model output.
- **[MCP](hermes-opencode/SKILL.md):** `mcp_server.py` runs read-only over stdio. An embedding host can enable writes with `NyayaFlowMcpServer(approve=callback)`. The callback must independently approve the exact name and arguments on each call.
- **[OpenClaw](openclaw/SOUL.md):** `CitizenConfirmationGate` calls `POST /intake/draft` for text and returns a readback. A verified affirmative reply to the pending draft triggers submission. The host must verify webhooks, bind the sender to a citizen account, deliver replies and manage draft lifetime. The gate stores one sender's draft in memory.

## Submission and failure handling

After the citizen reviews and confirms the draft, send `citizen_confirmed: true` and a stable, nonempty `submission_id`. The client sends the ID as `X-Idempotency-Key` and strips `citizen_session_id`. Preserve the exact payload, account and ID across retries. A changed draft needs fresh consent and a new ID.

Missing credentials, invalid inputs and unsupported calls can raise local exceptions. HTTP failures surface as `NyayaFlow HTTP <status>`; MCP reports tool failures with `result.isError`. Respect a 403 denial. A 409 can indicate a pending request or changed content. After a timeout the outcome is uncertain: reconcile before retrying and never invent a receipt. Report filing only with the returned grievance `id`.

For an isolated check, run `npm run build` then `npm run smoke` from `01_Source_Code`. The smoke harness starts a disposable server and invokes `Other_Files/integrations/smoke.py` with test credentials. It writes test cases; keep it separate from live deployments.
