# PAYGATE

PAYGATE is a local tracker for simulated supplier payments. Add your own example or select any of the included cases, then verify individually or in parallel. Each payment shows its checks in sequence with a demo-only randomized minimum of 1–2 seconds per check. Open the evidence as checks finish and click **View decision** when ready.

## Run locally

Use Node.js 24 or newer. From this folder:

```sh
npm ci
npm run dev
```

Open `http://127.0.0.1:3000`. Use `npm test` for the acceptance checks, or `npm run build` and `npm start` for a warm production-mode rehearsal. SQLite state lives in `.paygate/desk.sqlite`. **Presenter tools → Reset demo** restores the opening cases and clears local payment versions, reviews and actions.

To enable live Claude, copy `.env.example` to `.env.local`, set `ANTHROPIC_API_KEY` and an `ANTHROPIC_MODEL` available to that key (such as `claude-haiku-5-5`), then restart. With these values missing or Claude unavailable, PAYGATE uses verified facts and labels the result **Rules only · Claude unavailable**. The inspector compares the first Claude requests from two runs with the same evidence revision. A missing request or changed evidence makes the comparison unavailable. Automated tests exercise the comparison with a controlled Messages API transport.

The Denver Tent Company demo uses public Colorado records for Hummer Health Group, LLC (`20191312652`) and its trade-name filing (`20228280857`, effective December 28, 2022). The tracker also includes Park Reservoir Company (`18961000001`) as a separate registration check. The invoice, bank instructions, treasury onboarding and callback are simulated. The app saves live responses from both Colorado sources. When a source is unavailable, it can use a saved snapshot within 24 hours of the original retrieval. [Business entities dataset](https://data.colorado.gov/Business/Business-Entities-in-Colorado/4ykn-tg5h) · [Trade names dataset](https://data.colorado.gov/Business/Trade-Names-for-Businesses-in-Colorado/u7sb-g482)

Custom names, amounts and structured purchase orders or receipts stay local. Open a payment to read its document. Each flagged version is assigned to a simulated credit approver. In **Manual approval queue**, choose that approver’s demo account, open the payment and record a reason for approval or decline. A destination exception requires an independent-verification attestation before approval. Demo account switching does not provide production authentication.

**Find public website with Claude** is available in Decisions for the real registry examples. It sends only the reviewed public business name, records the lookup in the disclosure drawer, and only shows URLs supported by Claude’s search results. Treat any result as a research lead. It has no effect on the payment decision. [Claude web search](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool)

## Rehearse the 90-second demo

1. Open the original $2.3m Denver Tent Company payment from the tracker and click **Verify recipient**. Watch the **Checks** screen, then click **View decision** to reveal **Hold for callback**.
2. Open trade-name filing `20228280857`. The filing and simulated onboarding record resolve the mismatch with the legal name. The changed destination is what puts the payment on hold.
3. In **Presenter tools**, change the amount to `4600000` and leave the destination alone. Apply, verify and open the decision. The hold persists. With two comparable Claude requests, **What left treasury?** shows **0 case fields changed** and lets you expand the underlying requests.
4. Keep that amount, switch to **Account on file**, apply and verify. The inspector highlights `destination_check` and the result becomes **Ready for normal approval**.
5. Reopen **Version 1** in **Presenter tools** and create the callback task. That version stays held. During an outage, use **Open recorded rules-only replay** to show the original fictional Acme example.

The local app and SQLite store form the treasury boundary. The server builds outbound requests from approved fields, sends only redacted evidence to Claude, and validates alias citations before applying the decision rules. A Colorado filing supports registration. The stored-account comparison checks continuity with the treasury record. The simulated queue leaves approval with the authorised approver.

[Claude tool use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview) · [FBI guidance on business email compromise](https://www.fbi.gov/how-we-can-help-you/common-frauds-and-scams/business-email-compromise)
