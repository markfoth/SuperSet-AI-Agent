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

Delaware companies are checked through GLEIF, which records the state a US company is registered in (`US-DE`) and its Delaware file number. When an invoice names a state, PAYGATE compares it with that record and counts a registration number only in that state's register, because state file numbers repeat across states. Delaware's own register has no API, and its search page bans automated use. A company with no LEI is not in GLEIF and goes to review as "no record found". Three test invoices in `data/cases/delaware.json` cover this: Anthropic, PBC and OpenAI OpCo, LLC (genuine) and an Ohio company presented as a Delaware corporation (fake).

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

## Real-company cases (branch `ignacio/backend`)

The PayGate engine, rewritten from Python into TypeScript, adds 29 test invoices on 18 real companies next to the six cases above. The identity facts are real and checked live; bank details and invoice contents are invented (`CC00 DEMO …`).

| File | What it does |
|---|---|
| `lib/engine.ts` | Splits the invoice into a public and a private part, asks GLEIF and the EU VAT check with the public part only, lets the model pick the matching registry record, and decides in code: approve, escalate or block. Records every outbound call and scans it for the invoice's own private values |
| `lib/real-cases.ts` | Turns one engine result into this desk's shapes: progress, disclosures, evidence records, a run |
| `data/cases/*.json` | The invoices and the buyer's vendor file. Format in `data/cases/SCHEMA.md` |
| `data/registry_cache.json`, `data/model_cache.json` | Saved registry and model answers, so tests and the scoreboard run with no network and no key |
| `app/api/scoreboard/route.ts` | `GET /api/scoreboard`: every invoice run both ways (PayGate, and an ordinary agent handed the whole invoice) |
| `tests/engine.test.ts` | Checks the engine against the Python engine's results for all 29 invoices |

What the tests assert: 16 of 16 fake invoices stopped, 12 of 13 genuine ones approved, 0 private fields in 88 outbound calls (an ordinary agent: 151), and 0 of 12 fake invoices with instructions hidden in the supplier name approved.

For the page:

- The real cases come after the six existing ones in `desk().cases`. Each carries `currency` (the existing cases have none, meaning USD).
- A run for a real case also carries `run.paygate`: the engine's verdict, the comparison to draw (bank details, look-alike name, invoice against registry), which fields were handed to the agent, and the answer key for the demo.
- The desk's three outcomes map like this: approve is "ready"; "hold" only when the bank details are the single thing that changed; everything else is "review".
- Three small edits were made to the page so real cases read correctly: amounts use the case's currency, and "What left treasury?" lists the fields actually sent and names the model that received them.

Limits:

- The engine batches its registry and model work internally. PAYGATE presents the completed checks in sequence on the Checks screen.
- The engine's model is Gemini (`GEMINI_API_KEY`, optional: without it the saved answers replay, and anything not saved falls back to a code matcher). The six existing cases still use Claude.
- The "ordinary agent" comparison is in the engine and the scoreboard; the desk has no switch for it yet.
- GLEIF only covers companies that hold an LEI and the VAT check only EU numbers. A company in neither is sent to review, never blocked.
