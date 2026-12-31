# NyayaFlow · HackFusion 4.0

**Live application: [https://nyayaflow.cloud.run/](https://nyayaflow.cloud.run/)**
## LIVE DEPLOY LINK : https://nyayaflow.cloud.run/
## DEMO VIDEO LINK : https://drive.google.com/file/d/1e2OaJfb9CJCvVqnKcCah02jrxOTPGMvU/view?usp=sharing

**[Watch the demo · Google Drive](https://drive.google.com/file/d/1e2OaJfb9CJCvVqnKcCah02jrxOTPGMvU/view?usp=sharing)** · **[Full submission ZIP](https://github.com/Deep-ai5/nyayaflow-hackfusion-submission/releases/download/hackfusion-4.0/NyayaFlow_HackFusion_4.0.zip)** · [Codebase ZIP](https://github.com/Deep-ai5/nyayaflow-hackfusion-submission/releases/download/hackfusion-4.0/NyayaFlow_Source_Code.zip) · [Captioned cut · 4:40 MP4](https://github.com/Deep-ai5/nyayaflow-hackfusion-submission/releases/download/hackfusion-4.0/nyayaflow_demo_video.mp4) · [PowerPoint](https://github.com/Deep-ai5/nyayaflow-hackfusion-submission/releases/download/hackfusion-4.0/Project_Presentation.pptx) · [Slides PDF](https://github.com/Deep-ai5/nyayaflow-hackfusion-submission/releases/download/hackfusion-4.0/Project_Presentation.pdf)

[Live public traces](https://nyayaflow.cloud.run/traces) · [Citizen portal](https://nyayaflow.cloud.run/citizen) · [Officer desk](https://nyayaflow.cloud.run/officer) · [All release files](https://github.com/Deep-ai5/nyayaflow-hackfusion-submission/releases/tag/hackfusion-4.0) · [Repository](https://github.com/Deep-ai5/nyayaflow-hackfusion-submission)

[Project overview](02_Documentation/Project_Overview.pdf) · [Eight innovations](02_Documentation/Innovations.md) · [Evidence index · JSON](02_Documentation/Project_Evidence.json) · [Architecture](02_Documentation/Architecture_Diagram.png) · [REST and mocks](02_Documentation/README.md#rest-and-mock-services) · [Demo chapters](03_Demo/README.md#video-chapters) · [17 screenshots](03_Demo/README.md#screenshots) · [Test cases](04_Test_Cases/Test_Cases.pdf) · [Installation](06_Setup_Instructions/Installation_Guide.md) · [Environment](06_Setup_Instructions/Environment_Configuration.md)

**Access:** GitHub downloads require access to the private repository. The full ZIP includes all six folders. The smaller codebase ZIP includes the application, sample inputs and setup guides. Both include a disposable local `.env`. The public trace dashboard opens without signing in.

**Team NyayaFlow** · AI for Governance & Public Services · [Agentic AI System for Intelligent Grievance Redressal](https://hackfusion.in/problem-statement)

## Why did a water complaint stop at 83%?

A resident reports a water outage near SGGS College in Nanded. NyayaFlow identifies the issue, proposes the Water Supply Department and gives the resident a QR receipt. Then it pauses. **The model scored the classification at 83%. District policy required 85% for automatic dispatch.** At **01:03** in the [recording](03_Demo/nyayaflow_demo_video.mp4), anyone can see the reason for human review without seeing the resident’s private complaint.

That decision illustrates how NyayaFlow works. AI drafts a case, retrieves similar reports and proposes action. The server checks authority, policy and the current case version. Residents can follow the decision, challenge an ineffective repair and keep their original ticket.

| What makes the workflow different | Verify it |
| --- | --- |
| **A transfer cannot restart the clock.** In the Station Road exercise, V3 gives the new department two days from filing. If the change happens 36 hours in, 12 hours remain. | [Activate V2–V4 on one ticket](03_Demo/README.md#change-the-rule-while-the-ticket-is-open) |
| **A crew cannot approve its own repeated photo.** The same image in both evidence slots blocks closure until a different authorized reviewer records an assessment. The resident can still reopen the case. | [Try the repeated-photo exercise](03_Demo/README.md#verify-the-repair-and-reopen-the-ticket) |
| **A burst of reports and a failed repair trigger different responses.** Staff can group simultaneous reports while each resident keeps a reference. A third qualifying episode after two repairs can prompt preventive inspection. | [Grouping in the recording](03_Demo/Screenshots/D11_Grouped_tickets.png) · [Recurrence tests](01_Source_Code/Backend/src/workflow/recurrence.test.ts) |
| **Each delivery has its own outcome.** At 00:11 Telegram accepts an alert while email is held because the public trail cannot be verified. A separate simulation retries only the failed channel. | [Alert controls](06_Setup_Instructions/Environment_Configuration.md#alert-delivery-and-public-traces) · [Desk simulation](01_Source_Code/Other_Files/evals/desk.py) |
| **One decision has two views.** A resident can read why a case paused. Engineers can inspect the agent handoffs, retrieval and policy decisions for that reference. | [Public trace](03_Demo/Screenshots/D17_Signed_out_trace.png) · [LangSmith](03_Demo/Screenshots/D04_LangSmith.png) · [Langfuse](03_Demo/Screenshots/D05_Langfuse.png) |

The [engineering guide](02_Documentation/Innovations.md) connects these behaviors to implementation files and repeatable tests. The [structured evidence index](02_Documentation/Project_Evidence.json) maps all seven extension workflows to source, checks, results and limits.

## Run locally

Use **Node.js 24** and npm. From the extracted `NyayaFlow` directory or the root of the Git clone:

```sh
cd 01_Source_Code
npm ci
npm start -- --port 3100
```

Open **[http://127.0.0.1:3100/login](http://127.0.0.1:3100/login)**. The first start builds both the web client and API. Omit `-- --port 3100` for the default port of 3000.

- **Administrator:** Sign in as `judge@example.invalid`. Open `01_Source_Code/.env` in a text editor and copy the value of `NYAYAFLOW_ADMIN_PASSCODE` without its quotation marks. The ZIP includes this disposable local profile. A fresh Git clone creates its own credentials on `npm ci`.
- **Citizen:** In a second browser profile select **Citizen Sign Up** and create a synthetic account. Choose **English → Type instead**, enter *Potholes by the station in Nanded*, then **Next: Check**. Add *Station Road* if prompted and confirm. Keep the ticket number.
- **Officer:** In the administrator session open **Officer Desk** and find that ticket. On V1 the responsible department is Public Works. With local classification, the work order waits for human review. The [guided demonstration](03_Demo/README.md) continues through policy changes and reopening.

The judge profile uses one worker and SQLite, with 800 synthetic cases in the initial staff queue. The typed workflow runs without cloud keys. Use only synthetic data on this machine. **Anyone with the ZIP can read its local credentials. Keep this instance on loopback.**

## Check the submission

From `01_Source_Code`, run `npm run judge:check`. This starts a separate server, signs in using the local profile, registers a resident, files [a sample complaint](04_Test_Cases/Sample_Test_Data/station-road.json), repeats it with the same submission key and checks the public trace. It runs the ten sandbox checks, removes the temporary database and runs the alert tests with mock providers. The interactive database stays intact.

| What to verify | Command | Result on the submission build |
| --- | --- | --- |
| Application regression tests | `npm test` | 295 passed, including 51 alert and public-link tests |
| Rules for supplied categories, locations and answers | `npm run policy:check` | 8,000 rows each on V2, V3 and V4 |
| Fallback classification on separate synthetic reports | `npm run holdout:check` | 22/36 correct; 14 misses, including 2 above 0.85 confidence. All 36 work orders were denied or held for review. |
| TypeScript and production build | `npm run lint` and `npm run build` | Both completed |

Both local alert flags are enabled. The distribution contains no provider credentials or real destinations. `npm run smoke -- --desk` simulates a Telegram acceptance, a temporary email failure and an email-only retry. Live delivery requires separate operator configuration.

## Submission contents

| Folder | Start here |
| --- | --- |
| [01_Source_Code](01_Source_Code/) | [Frontend](01_Source_Code/Frontend/), [Backend](01_Source_Code/Backend/), [Database](01_Source_Code/Database/), [shared types, adapters and tests](01_Source_Code/Other_Files/). One npm project serves the client and API. |
| [02_Documentation](02_Documentation/README.md) | Agent decisions, authorization, REST and mock services, extension coverage and limits |
| [03_Demo](03_Demo/README.md) | [Team recording](03_Demo/nyayaflow_demo_video.mp4), 17 frames from that recording and a [supplemental scenario walkthrough](03_Demo/NyayaFlow-walkthrough.mp4) |
| [04_Test_Cases](04_Test_Cases/Test_Cases.pdf) | Procedures, expected and observed outcomes, [sample inputs](04_Test_Cases/Sample_Test_Data/README.md) |
| [05_Presentation](05_Presentation/) | Six-slide HackFusion [PowerPoint](05_Presentation/Project_Presentation.pptx) and [PDF](05_Presentation/Project_Presentation.pdf) |
| [06_Setup_Instructions](06_Setup_Instructions/Installation_Guide.md) | [Requirements](06_Setup_Instructions/Requirements.txt), installation, troubleshooting and [environment settings](06_Setup_Instructions/Environment_Configuration.md) |

The [hosted dashboard](https://nyayaflow.cloud.run/traces) has its own records. A ticket filed on your laptop stays in your local database. Use the local **Public Traces** page to inspect it. No live departmental work orders, field repairs or delivery rates are claimed. See [known limits](02_Documentation/README.md#known-limits) and [license](LICENSE).
