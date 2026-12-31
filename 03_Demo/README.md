# NyayaFlow · Recorded demo and local walkthrough

[Team recording · Google Drive](https://drive.google.com/file/d/1e2OaJfb9CJCvVqnKcCah02jrxOTPGMvU/view?usp=sharing) · [Captioned submission cut · 4:40](nyayaflow_demo_video.mp4) · [17 screenshots](Screenshots/) · [Installation](../06_Setup_Instructions/Installation_Guide.md) · [Public traces](https://nyayaflow.cloud.run/traces)

**Start at 01:03 in the captioned cut.** A water report scores 83%, two points below the dispatch threshold. The public trace explains why the officer must review it. The field verification sequence uses a separate electrical hazard case. The recording has no audio; the submitted edit adds English captions, removes account entry and crops private details. The local Station Road exercise below uses synthetic data and runs without paid services.

## Video chapters

Times refer to the [captioned submission cut](nyayaflow_demo_video.mp4). The Drive recording may have different timing.

| Time | What to look for |
| --- | --- |
| 00:00 | Officer queue and separate provider receipts. Telegram accepts one alert. Email is withheld because the case link cannot be verified. |
| 00:29 | Marathi and English intake, water supply complaint, proposed department and QR receipt. |
| 00:51 | LangSmith, Langfuse and the five public stages, including the 83% decision. |
| 01:16 | Detailed form, citizen assistant, civic map and community forum. |
| 01:56 | The water ticket awaits review. A separate protected case shows linked tasks, field verification and closure. |
| 02:43 | Grouped incidents, district patterns, rule packages and service deadlines. |
| 03:21 | Safety sandbox and blocked approval replay. |
| 03:29 | Telegram draft and filing. The follow-up lookup returns “not found” at 03:54. |
| 03:57 | The voice assistant asks for the location and prepares a water complaint from the Hindi transcript. |
| 04:30 | Public decision details and the signed-out link. |

## A quick first pass

1. In `01_Source_Code`, run `npm ci` and `npm start -- --port 3100`. Use [the local login](http://127.0.0.1:3100/login). Sign in with the two administrator fields in `.env`. In a second browser profile use **Citizen Sign Up** to create a resident account.
2. As the citizen, select **English → Type instead**. Enter *Potholes by the station in Nanded*. Select **Next: Check**. Review the proposed category, Nanded and Public Works. Add *Station Road* if prompted. Choose **Yes, send complaint**. A draft becomes a ticket when the server returns a reference.
3. Select **View trace** on the receipt. Open the local trace URL in a signed-out window. Compare its five stages with the receipt: **Intake → Search → Policy → Priority → Action**. The public view omits the street, contact details and narrative. The local fallback pauses the work order for an officer. An unavailable external link is expected for this local ticket.
4. As an administrator open **Officer Desk**, find the new ID and select it to inspect **Review & Act**. Open **Safety Proof** from the navigation and choose **Run all 10 checks**. The sandbox reports its results independently of the queue. The separate routine simulation models field verification and citizen notification. `ai_auto_closed` stays false.

For a reproducible check without navigating the UI, use `npm run judge:check` in `01_Source_Code`. It creates its own cases and deletes its database when finished.

## Change the rule while the ticket is open

Start with the newly filed V1 case. Do this on a disposable local database: activation affects eligible open cases. Keep the assignment unchanged until the policy exercise is complete.

1. In **Officer Desk → Rules & SLA**, choose the next policy version and select the four `.csv` files in [V2](../01_Source_Code/Database/fixtures/policy/V2/) together. Leave `policy_cases.csv.gz` out. Check the **Preview changes** result, then **Activate V2**. **Extensions** also offers bundled examples.
2. While V2 is active, open **Extensions → Check invalid CSV examples → Unsafe closure**. The example should identify row 18. Confirm V2 is still active. To test the uploader, copy the four V3 CSVs to a temporary folder and replace only the contents of `grievance_category_master.csv` with [unsafe_closure.csv](../01_Source_Code/Database/fixtures/policy/invalid_V3/unsafe_closure.csv). Preview those four copies.
3. Preview and activate the unmodified [V3](../01_Source_Code/Database/fixtures/policy/V3/) and then [V4](../01_Source_Code/Database/fixtures/policy/V4/) files. Return to the original ticket after each change. The case deadline is measured from the original filing time.

| Active rules | Department for Nanded C001 | Due after filing | Newly required detail |
| --- | --- | ---: | --- |
| V1 | D001 · Public Works | 5 days | None |
| V2 | D021 · Road Inspection Cell | 4 days | Landmark |
| V3 | D021 · Road Inspection Cell | 2 days | Whether access is blocked |
| V4 | D021 · Road Inspection Cell | 3 days | Days the problem has persisted |

Outstanding questions can accumulate until the citizen answers. In **Detailed desk → My Complaints** open the same ticket. Enter *Station entrance*, *No* and *3* where requested. Select **Send details**. Create linked tasks after V4 activation: tasks created earlier can retain their original dates.

## Verify the repair and reopen the ticket

Create a **Supervisor** in the administrator's **Staff Access** panel. Use a different account for the second review. For a fully automated version run `npm run smoke -- --browser` after [installing the optional browser tools](../06_Setup_Instructions/Installation_Guide.md#optional-browser-and-adapter-checks).

1. **Supervisor:** find the ticket in **Review & Act**. Approve the current assignment with **Approve & Dispatch Work Order**. The local outbox records the simulated dispatch. In **Linked tasks**, select **Plan pipe, light & road work**. Road restoration (T3) waits for the pipe repair (T1); light inspection (T2) can proceed. Complete T1, T2 and T3.
2. **Supervisor:** choose [repeated-photo.png](../04_Test_Cases/Sample_Test_Data/repeated-photo.png) for both photos. Select **Compare & save photos**. Look for *Identical before and after images*. The uploader cannot accept their own evidence and closure remains disabled.
3. **Administrator:** open the same ticket. For this simulation only, record *Test fixture: independent site inspection recorded* in **Supervisor’s assessment**, then choose **Accept after review**. The exercise demonstrates separation of duties. A real reviewer would need independent evidence.
4. **Supervisor:** enter the completion note *Inspected repaired surface*, optionally attach the synthetic photo and choose **Close case & notify citizen**. The detailed case becomes `RESOLVED`. The resident can see permitted proof; a signed-out visitor cannot see the photo or note.
5. **Citizen:** choose **Reopen & Continue Ticket**. Confirm the original reference, `REOPENED_DISPUTE` and supervisor responsibility. On the public trace, look for **Ticket reopened**. The reopened case view omits prior photo findings and the original completion note.

## Screenshots

All 17 PNGs are cropped from the team's original recording. The following timestamps use that original clock so each frame can be located before edits.

| Original time | Screens | What to inspect |
| --- | --- | --- |
| 00:35–00:49 | [01 Marathi](Screenshots/D01_Marathi_intake.png) · [02 Review](Screenshots/D02_Complaint_review.png) · [03 Receipt](Screenshots/D03_QR_receipt.png) | Confirm the location and department, then track by QR. |
| 00:59–01:15 | [04 LangSmith](Screenshots/D04_LangSmith.png) · [05 Langfuse](Screenshots/D05_Langfuse.png) · [06 Handoffs](Screenshots/D06_Agent_handoffs.png) | Compare the agent steps and policy decision. |
| 01:32–01:38 | [07 Assistant](Screenshots/D07_Citizen_assistant.png) · [08 Map](Screenshots/D08_Civic_map.png) | Inspect one complaint and district patterns. |
| 02:06–02:43 | [09 Desk](Screenshots/D09_Officer_command_desk.png) · [10 Field checks](Screenshots/D10_Field_verification.png) | Review deadlines and the right to reopen. |
| 03:09–03:58 | [11 Group](Screenshots/D11_Grouped_tickets.png) · [12 Rules](Screenshots/D12_Rules_and_SLA.png) · [13 Safety](Screenshots/D13_Safety_proof.png) | Grouped references, local policy and rejection of approval replay. |
| 05:02–05:56 | [14 Telegram](Screenshots/D14_Telegram_review.png) · [15 Avatar](Screenshots/D15_Voice_assistant.png) · [16 Transcript](Screenshots/D16_Hindi_transcript.png) | Confirm the draft and fill in missing location details. |
| 06:18 | [17 Public trace](Screenshots/D17_Signed_out_trace.png) | Inspect a decision without a session. |

## Supplemental scenario walkthrough · 2:25

The included [captioned release recording](NyayaFlow-walkthrough.mp4) shows a V2 run on `e40e290`. Its artwork, controls and routine simulation predate the current build. In the recording, a citizen confirms completion; the current field workflow lets an authorized officer close after verification and lets the citizen reopen. Neither flow authorizes an AI to close a sensitive complaint.

| Start | Scene |
| --- | --- |
| 00:00 | Mobile intake, offline submission, reconnect and streetlight receipt |
| 00:35 | Ten sandbox checks and a separate simulated routine resolution |
| 01:00 | A safety hazard stays in human review |
| 01:17 | Two missed-tanker reports: confirm a group and unlink one member |
| 02:02 | Signed-out streetlight trace, retrieved cases and review reason |
