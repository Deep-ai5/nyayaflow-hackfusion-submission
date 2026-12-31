# Installation guide

The application needs **Node.js 24**, npm and a writable directory. No separate database server, Python installation or paid account is required for the main demo. Keep all six submission folders together: the judge check reads a sample from `04_Test_Cases`.

## 1. Prepare a clean copy

Extract the ZIP completely, including dotfiles, or clone the private repository with an account that has access. In either case, open a terminal in the folder that contains `01_Source_Code`. Use a clean shell without exported database URLs, bot tokens or cloud settings: existing process variables can override `.env`.

```sh
cd 01_Source_Code
node --version
npm --version
npm ci
npm run env:check
```

Use a normal install with development dependencies; the first build uses Vite and esbuild. A registry connection or populated npm cache is required. In Windows PowerShell, `npm.cmd` also works if local script policy prevents the `npm` launcher from running.

The ZIP contains `.env` for local use. On a fresh clone, `npm ci` creates a new one from `.env.example`. If the file is missing after installation, run `npm run setup`. Setup leaves an existing file alone. The expected check reports **Local authentication: ready**, both alert flags `true`, and optional providers absent. It reads a file and makes no network calls.

## 2. Start the client and API

```sh
npm start -- --port 3100
```

The first run builds `dist/client` and `dist/server`. Wait for **NyayaFlow server running on http://127.0.0.1:3100**. Open the exact address shown in the terminal. One server handles the UI, REST API, live case updates and voice WebSocket. Leave this terminal running.

| Check | Expected on a fresh local profile |
| --- | --- |
| [Login](http://127.0.0.1:3100/login) | Sign In and Citizen Sign Up |
| [Health](http://127.0.0.1:3100/api/v1/health) | `status: ok`, `autonomy_mode: GUARDED`, `persistence: sqlite` |
| [Public traces](http://127.0.0.1:3100/traces) | Signed-out view. File a fresh report to create a trace with decision stages. |

Use `npm start` for port 3000 or set `PORT` in `.env`. A positive `--port` value takes priority. Change the example URLs throughout these instructions to match. Use the same host and port for drafts, retries and sign-in. Keep `NYAYAFLOW_HOST=127.0.0.1`; the shared ZIP login is for loopback use only.

## 3. Try both sides of a complaint

1. **Administrator:** open `.env` in a text editor. Enter the value of `NYAYAFLOW_ADMIN_EMAIL` (`judge@example.invalid`) and the value of `NYAYAFLOW_ADMIN_PASSCODE` as the password. Omit the surrounding quotes. `NYAYAFLOW_AUTH_SECRET` is a server setting. Never enter it in the login form.
2. **Staff:** the administrator can open **Officer Desk** directly. To try independent evidence review, open **Staff Access** in the developer workspace. Create a **Supervisor** with a different synthetic email and a unique password. Use a separate browser profile for this supervisor.
3. **Citizen:** in another profile open **Citizen Sign Up**, enter a synthetic name, a unique address such as `resident@example.invalid`, and a password of at least eight characters. Do not reuse real credentials. On a new profile the simple form opens in Marathi. Select **English → Type instead**.
4. Enter *Potholes by the station in Nanded*. Select **Next: Check**. If asked, specify Nanded and Station Road. Confirm with **Yes, send complaint**. Keep the receipt and open the ticket. **Officer Desk → Review & Act** shows the assignment. For the remaining steps, see [the demo guide](../03_Demo/README.md).

Refreshing the page can require a fresh sign-in. The server stores the ticket in `data/nyayaflow-latest.sqlite` under `01_Source_Code`. A new citizen sees only their own cases. A fresh administrator sees 800 seeded reports before any additional filing.

## 4. Reproduce the checks

In a second terminal opened in `01_Source_Code`:

```sh
npm run judge:check
npm run lint
npm test
npm run policy:check
npm run intake:check
npm run holdout:check
```

`judge:check` also works with the main server stopped. It uses a new temporary database and an available port. Expected results: administrator login, 800 initial reports, one new reference despite a replay, five public stages, ten isolated safety checks and 51 alert tests. Run `npm run test:alerts` for just the alert tests. The 51 form part of the 295 application tests. See [Test_Cases.pdf](../04_Test_Cases/Test_Cases.pdf) for coverage and measured classification errors.

### Optional browser and adapter checks

Use a Python 3.11+ environment for the smoke scripts. The Python command must be named `python` or selected with the `PYTHON` environment variable. Run these from `01_Source_Code`:

```sh
python -m pip install -r ../06_Setup_Instructions/Requirements.txt
python -m playwright install chromium
npm run build
npm run smoke
npm run smoke -- --queue --desk --browser --offline
npm run smoke -- --timers --variants --forum --repairs
```

The scripts use Microsoft Edge when installed at its standard Windows path, otherwise Playwright Chromium. The base `npm run smoke` exercises restart, concurrent retries, forum persistence and the local Hermes, OpenClaw and MCP bridges. Each named scenario runs on its own disposable database. `--desk` simulates channel responses; `--browser` uses the local workflow API for the repair and dispute. No Telegram account or email key is needed. The actual portal login and database remain separate.

## 5. Stop, reset or develop

- **Stop:** press `Ctrl+C` in the server terminal. Restart with the same profile to keep the data.
- **Fresh run without losing a previous case:** stop the server, change `NYAYAFLOW_SQLITE_PATH` to an unused filename under `data/` (for example `data/round-two.sqlite`) and restart. Use a new browser profile to isolate local drafts. Restore the previous path to return to the earlier database.
- **Edit source:** `npm run dev -- --port 3100` uses Vite middleware. For production-style testing after edits, stop the server, run `npm run build`, then start again. `npm start` rebuilds only when the client or server entry is missing. `npm run clean` removes build output only.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| Node reports missing SQLite or build features | Verify `node --version` is 24.x in the same terminal. Reinstall with `npm ci`, including optional platform dependencies. |
| `EADDRINUSE` | Run `npm start -- --port 3210` and use `http://127.0.0.1:3210/login`. |
| No local passcode | Check hidden files. If `.env` is an empty template, move it out of the project, then run `npm run setup` in a clean shell. Use a fresh local database for a fresh profile. |
| Installation retained an old profile | Stop before testing. Use a clean extraction and check [environment precedence](Environment_Configuration.md). |
| Browser cannot reach an external audit page | Search on the **local** Public Traces page. An external link requires a verified, signed-out copy of the same trace and case. |
| No channel available, speech or external model unavailable | Expected on a clean judge profile. Use typed intake and the simulated checks. See [optional providers](Environment_Configuration.md#optional-providers). |
| A case changed during editing | Refresh the case, read the new owner and version, then review the proposed action again. Keep the original submission key for an unchanged filing retry. |
