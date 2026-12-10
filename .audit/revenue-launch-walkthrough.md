# First launch and customer work, button by button

This is the proposed guide and QA script. Bold text names a planned Archipelago control unless marked as an external control. The product is for an owner authorized to do business. A child or a person without an account can use the sample without entering details, accepting terms on behalf of a business, or moving money.

## Open the app

1. On the download page, choose **Download for Mac**. The page lists supported macOS versions and explains how to choose the right Mac build if there is more than one.
2. In Finder, open **Downloads**. Double-click **Archipelago.dmg**.
3. Drag **Archipelago** onto **Applications**. Open **Applications**. Double-click **Archipelago**. If macOS shows its usual confirmation for a signed and notarized app, choose **Open**. If macOS blocks the app, use the published recovery steps for the supported download. The guide never asks the user to disable Gatekeeper.
4. Archipelago opens the dashboard. On a fresh workspace, the heading is **See what changed in a supplier price list**. Under it: “Start with two example files. You won’t need an account or a payment.” The large button is **Try a sample**. Smaller links are **Start with my files** and **Open dashboard**.
5. On a returning workspace, open the dashboard directly. Show **Continue audit** or the next available action with a short reason. **Help → Show me what to click** reopens the guide from any supported task. **Help → Practice with sample files** always starts in practice mode.

Source-checkout testers continue to double-click **Start Archipelago.command**. The launcher opens **Setup Help.html** at the relevant problem when it cannot start. The packaged download has a clean-machine test gate and must not depend on Homebrew, Terminal, a separate Node installer, or live package downloads.

## Try the sample

| Screen | Exact action | What the user should see |
|---|---|---|
| Welcome | **Try a sample** | Two example files labeled **Old prices** and **New prices**. A persistent “Sample only” label. |
| Example files | **Compare prices** | A verified example report showing a cost increase, an added item, and an item missing from the new file. “Missing from this file” does not mean discontinued. |
| Example report | **See where this came from** | The matching rows and old and new prices. **Download sample report** saves a file marked as sample. |
| What next | **Start a real audit**, **Practice receiving payment**, or **Done** | Real audit opens a new blank draft. Practice payment runs through a fictional receipt in the sample workspace. Done leads to Home. |

Keep **Back**, **Exit practice**, and **Show me what to click** available in the same places. Each prompt names the real control and one result, for example: “Click **Compare prices**. You’ll see the items whose costs changed.” Put the prompt next to the control and use a visible outline. On a narrow screen, put the prompt above the button. A keyboard user can reach the control in normal tab order. Closing a guide leaves the form usable.

## Create the first real audit

1. Choose **Work → New audit** or **Start a real audit** after the sample. If you have no buyer, choose **Find a buyer**. Select **Copy introduction request** or **Open sample offer** to review a draft. The app does not send the message. Use **Add buyer** after you have permission to proceed.
2. Under **Who is this for?**, select an existing buyer or choose **Add buyer**. Fill in the display name or reference, who introduced them if applicable, and the next update date if known. Choose **Continue**. Contact details and the original conversation can stay in the owner's existing system.
3. Choose **Download CSV template** to see the two required headings, `sku` and `unit_price`, and an example row, `ABC-1,12.50`. If the buyer uses NetSuite, choose **Show NetSuite steps**: open the approved saved search, run it, and choose **Export - CSV** on the results page. If **Export - CSV** is missing, ask the buyer's NetSuite administrator to confirm the required search/export permissions or send the approved export. Archipelago does not ask for an ERP password.
4. Choose **Add old file** and **Add new file**. Check the supplier, file dates, currency, and price unit. Choose **Check files**. If a file contains headings such as `Vendor SKU,Cost,Currency`, choose **See how to fix this file**. Copy the verified vendor SKU and USD price per agreed unit into the template, omit the other columns after confirming the currency, and save or export as CSV. If some rows use cases and others use individual items, ask the buyer to provide a comparable export. Use **Replace old file** or **Replace new file** as instructed. Show a success label beside the good file so the user knows it stayed attached. An invalid row shows its file, number, field, and accepted format.
5. Choose **Review quote**. Check one supplier, the test price of **USD $299**, the delivery date, the correction terms, and the cost allowance. Choose **Change** next to an item to correct it. Choose **Save quote** to pin the terms and accepted inputs. The audit report stays locked. The user sees **Send an invoice** or **Save and finish later**.
6. Choose **Send an invoice** and select **Card invoice** or **Bank transfer invoice** available for this quote's currency. For card, choose **Open Stripe Invoices**. In Stripe, follow **Create Invoice → select customer or Add new customer → Add one-time item → Review invoice**. Use **Send invoice or payment page link manually** or **Email invoice with link**, according to what the owner approved. Do not choose automatic charging in the first-order guide. Back in Archipelago choose **Record invoice reference**. For bank, choose **Use my invoice system**, issue the invoice outside Archipelago, and record its reference. The existing AUD bank tools remain under **Money** and are separate from a USD quote.
7. While waiting, the screen says “Waiting for payment. You can close Archipelago and come back later.” After money arrives, choose **Record received payment**, open the approved provider or bank activity, and match the buyer, service amount, currency, and transaction reference. Choose **Review payment** then **Confirm received payment** after checking the review screen. Pending, partial, test, or unmatched evidence displays **Check payment details** and leaves the report locked. If the save result is uncertain, choose **Check status** before any retry.
8. Choose **Prepare report**, then **Review report**. Inspect the changes, excluded items, source rows, and brief. If a file changed, stop and open the matching correction or new-quote path. Choose **Download verified report** when it is ready. There is no automatic send on the first version.
9. Send the artifact using the channel agreed with the buyer. Return and choose **Record delivery**. Enter the message or submission reference. Use **Record correction request** if the buyer asks for a correction. Use **Record final buyer response** to record whether the buyer accepted or declined the final delivery. Choose **Add costs** to record time and other direct costs or **Review missing costs** if the result is incomplete.
10. Choose **Set next update date** or **Record follow-up**. After a paid and accepted audit with a recorded follow-up, choose **Create repeat quote**. Check the prefilled buyer and mapping, attach new exports, and review the **USD $199** test price. The repeat has its own payment and delivery. The original record remains available under **Open earlier audit**.

## Handle a correction or refund

- For the current pilot's supported correction, open the delivered audit. Choose **Prepare correction**. Record buyer approval and attach corrected inputs under the same mapping. Choose **Review correction**, deliver it, then choose **Record corrected delivery**. Record final acceptance after the corrected delivery. A different scope or a second correction goes to the owner for resolution instead of overwriting evidence.
- For an expired or abandoned unpaid audit or repeat quote, choose **Void and replace quote**. Review the original invoice reference and void it in the external invoice system where needed. Choose **Review replacement**. Confirm the new terms and issue the replacement with a new reference. Choose **Open old quote** to see the history. If money arrives against the old reference, use **Review payment issue**. Do not record it against the replacement.
- If the provider shows a dispute or the owner cannot prove a receipt, choose **Pause report release → Review payment issue**. Choose **Record payment resolution** only after checking the source. If a reversal completed, choose **Record reversal**. The status distinguishes cash reversed from cash under review. **Check status** confirms the result if a save was interrupted.
- Open the payment in the approved provider or bank. Complete the refund outside Archipelago. In the audit choose **Record refund → Review refund → Confirm recorded refund**. This records completed money movement. It does not send money. If a dispute or reversal is unresolved, show **Review payment issue**. If the report has already been sent, show the delivery history and resolution task. If it has not, block release.
- If external delivery timed out, choose **Check delivery status**. The app explains where to check the sent message or platform submission. Record the existing receipt or explicitly resume an approved send. Do not auto-resend after an ambiguous result.

## Run a funded implementation

1. Choose **Work → New implementation**. Pick **NetSuite export setup**. Check the buyer, supplier filter, price unit, two-file handoff, due date, one correction, and **USD $750** test price. Choose **Review milestone** and **Save milestone draft**.
2. In the agreed workroom, confirm the specific milestone displays **Funded** at the quoted amount. Choose **Record funded milestone** in Archipelago. A verbal commitment or pending funding leaves **Prepare handoff** unavailable.
3. Choose **Prepare handoff → Review handoff → Download handoff** after the scope, files, and verified result are ready. In Upwork choose **Deliver work → Your active contracts → Submit work** for the correct contract. Record the submission with **Record delivery**. If asked to correct it, use the approved correction flow.
4. Choose **Record final buyer response** when appropriate. After the platform lists releasable proceeds under **Available**, choose **Record released payment** with the milestone and release references. Funding, delivery, and released cash appear as different entries.

## Connect optional features only when needed

| Feature | Owner clicks | Confirmation and recovery |
|---|---|---|
| AI drafts | **Settings → AI drafts → Set up AI drafts → Open OpenRouter keys**. On the provider page, create a standard key, name it, enter the displayed approved USD cap, and select no reset. Return to **Paste key → Check key**. | **Check key** validates metadata without a model request. **Try one paid draft** is a separate confirmation and uses only approved data. Keep **Not now** available. Do not store the key in a draft or the browser. Confirm exact external key-form labels in a current test account before shipping screenshots or copy. |
| Monitoring after paid repeats | **Work → Open buyer → Offer monitoring → Review plan → Save plan**. Select supplier, allowed comparisons, cadence, due dates, service terms, and how they want to pay. | Show **Waiting for first period payment**. If a file is late, show **Request new file**. For no change, show **Review no-change result**. Analytics distinguish invoices, paid periods, and churn. Cancellation and plan changes show their effective date. |
| Add a supplier or location | **Open buyer → Add supplier or location → Review scope**. Choose an existing approved mapping or add a new one. | Show scope, price, capacity, and any setup fee before **Approve quote**. Keep the earlier plan intact until the approved change takes effect. |
| Partner setup | **Work → Partners → Add partner → Copy referral packet**. | Review terms, referral attribution, and permission outside the app. **Record opt-in introduction** is separate from **Record referral fee**. |
| Later billing sync | **Settings → Payments → Set up payment sync → Try with test data → Review live setup**. | Show account, mode, currencies, and permissions. Keep manual confirmation available. **Disconnect** disables sync without removing history. Customer billing edits use the provider portal. |
| Later customer portal or API | **Open buyer → Set up customer access → Preview invitation → Approve invitation**. For a paid integration use **Add read-only integration**. | Show buyer, supplier scope, and expiry or revocation controls. **Revoke access** takes effect before the next request. Never share local owner URLs or secrets with customers. |

## Explore another way to earn

From **Work**, choose **More ways to earn**. Choose a method card to see its payer, delivery scope, likely cost, and evidence needed before spending. For methods without software support, **Open manual checklist** opens a written experiment. Show **Not available yet** for deferred integrations and why. No card automatically creates a live offer.

If the owner has already run an approved Chief of Staff job, open its completed result through **Agents → Chief of Staff → Recent jobs → View result**. Choose **Review worker setup**. Under **Choose a business plan**, review the eligible plan, its buyer evidence, estimates, and stop conditions. Check only the lessons the owner wants to include under **Lessons from earlier agents using this method**. If the wizard shows **No plan is currently eligible**, read the reason and choose **Cancel** or return to discovery. If the owner proceeds, follow the optional AI connection and approval sequence as needed. Choose **Create agent** after reviewing the worker. The worker starts idle; dispatch or spending requires its own approved action.

## When something goes wrong

| Situation | Show this next action |
|---|---|
| Dashboard already running | **Open dashboard**. A packaged launcher reuses the verified instance in the same workspace. |
| Port occupied by something else | The packaged launcher chooses a safe loopback port and opens the new instance. If it cannot, show **Open setup help** and a short error code. |
| Storage not writable or disk full | **Open setup help** with the specific storage check, **Open data folder** when available, and **Try again**. Do not create an empty replacement workspace silently. |
| Uncertain save or interrupted load | **Check status** or **Continue draft**. Preserve completed steps. Never ask the user to record the same payment again as a new transaction. |
| Not ready to connect payments or AI | **Save and finish later** and **Return to sample**. The rest of the local app stays available. |
| Existing user opens an upgrade | Open Home with their existing records. Offer **See what’s new** or start the guide from Help. |

External services can change labels and vary by account, region, or permissions. Keep a reviewed link and a text alternative for each supported guide. When a service differs from the guide, show **I don’t see that button** with a specific recovery action. Archipelago's own labels come from one versioned guide definition and are checked against the real rendered controls.
