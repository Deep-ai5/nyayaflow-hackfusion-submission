# Environment configuration

Use `01_Source_Code` as the working directory. The [settings template](../01_Source_Code/.env.example) lists all 92 settings supplied with this distribution. The [installation guide](Installation_Guide.md) covers first start. Real service credentials belong in the operator's secret store, outside this submission.

## Local profile

| Setting | Judge profile | Effect |
| --- | --- | --- |
| `NODE_ENV` | `production` | Serves the compiled client with the local Node server. This is still a disposable test installation. |
| `NYAYAFLOW_HOST`, `PORT` | `127.0.0.1`, empty | Local loopback. Defaults to 3000. `npm start -- --port 3100` selects 3100. |
| `APP_URL`, `PUBLIC_APP_URL` | Local URL, empty public URL | Set `APP_URL` to your local address if you change it permanently. Leave the public URL empty for local data. |
| `WEB_CONCURRENCY` | `1` | One worker for the local transactional database. |
| `NYAYAFLOW_ADMIN_EMAIL`, `NYAYAFLOW_ADMIN_PASSCODE` | `judge@example.invalid`, generated passcode | Administrator login for this copy only. Copy the passcode from `.env` without quotes. |
| `NYAYAFLOW_AUTH_REQUIRED`, `NYAYAFLOW_AUTH_SECRET` | `true`, generated secret | Authenticated case and staff operations. Keep the signing secret on the server. |
| `NYAYAFLOW_PERSISTENCE`, `NYAYAFLOW_SQLITE_PATH` | `sqlite`, `data/nyayaflow-latest.sqlite` | The application creates tables at startup. Use an unused path inside `data/` for each independent trial. |
| `NYAYAFLOW_SEED_DEMO`, `NYAYAFLOW_DEMO_CLOCK` | `true`, `false` | Seed a fresh local staff queue; use the real clock. The timer test has its own clock and dataset. |
| `NYAYAFLOW_SQLITE_SYNC_SUPABASE`, `NYAYAFLOW_ASYNC_PERSISTENCE`, `NYAYAFLOW_AUTO_MIGRATE` | `false` | The judge workflow requires no remote sync, stream worker or PostgreSQL migration. |
| `NYAYAFLOW_ENABLE_LIVE_ALERTS`, `NYAYAFLOW_ENABLE_TEST_FANOUT` | `true`, `true` | The delivery gates are open. Every provider key and external destination is blank. |

The ZIP contains a ready-to-use `.env`. On a Git clone, `npm ci` runs [local-env.mjs](../01_Source_Code/Other_Files/scripts/local-env.mjs) to generate fresh values. Existing files are preserved. `npm run setup` repeats the same operation. Do not rename the blank template to `.env`: generating both values is part of setup.

### Precedence and validation

- The server loads `.env` by default. An existing process variable takes priority. `DOTENV_CONFIG_PATH` can select another file. A hosting environment, a configured signing secret or `NYAYAFLOW_SKIP_LOCAL_SETUP=1` can skip local setup. Use a clean terminal for the included demo.
- `npm run env:check` checks the chosen file locally. `npm run env:check -- path/to/profile` checks a specific file. It reports presence, port format and basic authentication requirements. It cannot establish provider availability or account permissions.
- `npm run judge:check` uses the local login with a disposable database and excludes provider settings. `npm test` and `npm run test:alerts` use isolated environments. Test transports are selected in the tests themselves. The fanout flag alone **does not simulate delivery**.
- Stop and restart after changing server settings. Keep `.env`, database files, private keys and session tokens out of source control. Never add secrets to a `VITE_` variable. Never expose the ZIP's credentials on a public host.

## Optional providers

For independent integration trials, use a dedicated non-production account, explicit test destinations and synthetic data. Never point a new test instance at an active control room. When actual providers are configured, requests can incur charges and transmit data. The text path works without them.

| Capability | Server settings | Behavior and evidence |
| --- | --- | --- |
| Telegram | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `NYAYAFLOW_TELEGRAM_MODE`, `TELEGRAM_WEBHOOK_SECRET` | Operator alerting needs a bot and a valid destination. For inbound messages, a valid token with `enabled` and no webhook secret selects polling. Run only one poller per bot. Webhook mode requires a secret and a configured HTTPS callback. `disabled` stops inbound polling. |
| Resend | `RESEND_API_KEY`, `NOTIFY_EMAIL_TO`, `NOTIFY_EMAIL_FROM` | Use a controlled inbox and an authorized sender. If the destination is blank, the operator email can be used; `.invalid` addresses are blocked. Case mail also needs a verified public trail. |
| WhatsApp | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_FROM`, `TWILIO_WHATSAPP_TO` | Requires approved Twilio sender and recipient settings. Absent from the judging profile. |
| Text, decisions and speech | `GEMINI_API_KEY`, `GEMINI_*_MODEL`, `DECIDER_MODEL`, `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL`, `AGENTROUTER_BASE_URL`, `INCEPTION_API_KEY`, `INCEPTION_BASE_URL`, `INCEPTION_TEXT_MODEL` | Use models available to the account. Text has a deterministic fallback. Speech, live sessions and voice output depend on browser permissions and service support. |
| Avatar | `ANAM_API_KEY`, `ANAM_PERSONA_ID` or `ANAM_AVATAR_ID`, `ANAM_AVATAR_MODEL` | Optional hosted avatar. The regular citizen form remains available. |
| Observability | `LANGSMITH_API_KEY`, `LANGSMITH_PROJECT`, `LANGSMITH_ENDPOINT`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL` | Server-side exports. A successful export can remain private; provider links appear only after public ownership checks. |
| Shared storage | `PGBOUNCER_URL`, `DATABASE_URL` or `SUPABASE_DB_URL`; `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` for REST | See [database notes](../01_Source_Code/Database/README.md). REST credentials alone can select local transactions plus sync. A direct PostgreSQL connection is needed for shared atomic policy changes. |
| Scaling and media | `REDIS_URL`; `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_REGION`, `R2_PUBLIC_URL` | Optional Redis coordination and object storage. Review media access and retention before allowing uploads. Leave blank for judging. |

## Alert delivery and public traces

1. The signed-in officer can inspect `GET /api/v1/officer/notifications/status`. Expect `live_delivery_enabled: true`, `any_live_configured: false` and `manual_alerts_enabled: false` on the clean writable profile. A real destination would change this. To pause outbound delivery explicitly set `NYAYAFLOW_ENABLE_LIVE_ALERTS=false` and restart.
2. A case alert requires the current case version, access to the ticket, a writable desk and eligible content. An officer must select a case. Only an administrator may send a general announcement. Seed examples and protected cases stay internal. The server rejects an arbitrary email override. A citizen Telegram message requires that ticket's own private chat.
3. Case email is held when the signed-out trail cannot be verified. An operator-configured public origin must serve the matching trace and case with redacted metadata and a reachable HTML page, or an eligible public LangSmith run must match both identifiers. Telegram can omit an unavailable link. `APP_URL` alone cannot authorize a case-mail link. Never set `PUBLIC_APP_URL` to an unrelated deployment.
4. Review per-channel receipts. An acceptance is a provider response; it cannot prove that a person read the message. After a partial failure review only the failed channels. Never use **Test** or **Send** in a live environment as a substitute for `npm run test:alerts`.

The application can use external fonts, the optional p5 script and browser services. Cached draft recovery covers an interrupted submission after review; initial analysis still requires the API. Configured voice and image integrations can receive raw media. Use only the [synthetic samples](../04_Test_Cases/Sample_Test_Data/README.md) for judging.
