# Integration boundaries and open-source references

The [Python adapters](../01_Source_Code/Other_Files/integrations/DISSECTION_REPORT.md) and the [HTTP tool broker](../01_Source_Code/Backend/src/routes.ts) are separate interfaces. The Python adapters call individual REST endpoints through [nyaya_rest.py](../01_Source_Code/Other_Files/integrations/nyaya_rest.py). The API checks permissions and applicable policy. A model response or a persona instruction cannot grant a staff role.

## Implemented patterns

| Project/pattern | NyayaFlow adaptation | Boundary |
|---|---|---|
| Hermes | [Python bridge](../01_Source_Code/Other_Files/integrations/hermes-agent/nyayaflow_tools.py) and typed definitions | The manifest registers reads. Trusted host code must independently confirm each write. |
| OpenClaw | [Citizen instructions](../01_Source_Code/Other_Files/integrations/openclaw/SOUL.md) and a text draft confirmation gate | The host authenticates senders, manages pending drafts and delivers replies. A draft is held in memory. |
| OpenCode and MCP | [Skill contract](../01_Source_Code/Other_Files/integrations/hermes-opencode/SKILL.md) and [stdio server](../01_Source_Code/Other_Files/integrations/hermes-opencode/mcp_server.py) | Standalone mode offers three reads. Embedded writes require an approval callback. Filing also requires citizen consent. |
| Workflow orchestration | [Intake and routing pipeline](../01_Source_Code/Backend/src/agents/pipeline.ts), [policy engine](../01_Source_Code/Backend/src/controlPlane/policyEngine.ts) and approval records | The server evaluates the current assignment. Dispatch in the local demo creates a mock outbox record. |
| Langfuse and LangSmith | [Trace export](../01_Source_Code/Backend/src/observability/traceExporter.ts) and [local public summaries](../01_Source_Code/Frontend/src/components/PublicTraceView.tsx) | A local trace does not establish external delivery or signed-out access to a provider project. |
| Promptfoo | [Example configuration](../01_Source_Code/Other_Files/evals/promptfooconfig.yaml) for local draft requests | The file has no authentication header. It is separate from the ten [sandbox checks](../01_Source_Code/Backend/src/controlPlane/safetyProof.ts). No Promptfoo run is claimed here. |

## License and provenance policy

1. Keep third-party projects as optional integration references or adapters unless their license and notice requirements are explicitly reviewed.
2. Do not copy source files into the core product merely because a project has a useful implementation.
3. Preserve attribution and license notices for any future adapted code.
4. Prefer clean-room reimplementation of interfaces and safety properties in NyayaFlow's own TypeScript code.
5. The core control plane must remain independent of whichever agent harness is connected.

## HTTP discovery

- `GET /api/v1/tools` — discover registered tools and procedural skills.
- `POST /api/v1/tools/execute` — submit a typed tool proposal for deterministic policy evaluation and, where allowed, execution.
- `GET /api/v1/openapi.json` — selected route summaries. Check [workflow routes](../01_Source_Code/Backend/src/workflow/routes.ts) and [the client](../01_Source_Code/Frontend/src/api/client.ts) for current request fields and versions.

## Verified scope

After [building the server](../06_Setup_Instructions/Installation_Guide.md), `npm run smoke` invokes the [adapter checks](../01_Source_Code/Other_Files/integrations/smoke.py) on disposable SQLite data. This covers local calls, confirmation and write restrictions. Running live third-party agents, messaging channels or remote trace projects requires separate verification. Keep credentials and real citizen data out of demonstrations.
