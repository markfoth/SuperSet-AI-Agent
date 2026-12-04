# PAYGATE

PAYGATE is a local treasury review desk for synthetic payments. Review a supplier, see what evidence supports the decision, and record the next step in the simulation.

## Run locally

Use Node.js 24 or newer. From this folder:

```sh
npm ci
npm run dev
```

Open `http://127.0.0.1:3000`. Use `npm test` for the acceptance checks, or `npm run build` and `npm start` for a warm production-mode rehearsal. SQLite state lives in `.paygate/desk.sqlite`. **Reset demo** restores the original cases and clears local versions, reviews and actions.

To enable live Claude, copy `.env.example` to `.env.local`, set `ANTHROPIC_API_KEY` and an `ANTHROPIC_MODEL` available to that key, then restart. With these values missing or Claude unavailable, PAYGATE uses verified facts and labels the result **Rules only · Claude unavailable**. The inspector compares actual Claude requests. The automated tests exercise that comparison with a controlled Messages API transport.

The Colorado case checks Park Reservoir Company (`18961000001`) against the [Business Entities in Colorado dataset](https://data.colorado.gov/Business/Business-Entities-in-Colorado/4ykn-tg5h). The app saves successful live responses locally and ships a dated seed snapshot in `lib/colorado-snapshot.json`. If the live lookup fails, it can use the last available snapshot within 24 hours of the actual UTC retrieval time. The associated invoice and bank record are synthetic.

## Rehearse the 90-second demo

1. Open Acme’s original $2.3m version and click **Verify recipient**. Open the `ID-ALIAS` evidence. The approved trading name resolves identity and the changed account puts the payment on hold.
2. Inspect **What left treasury?**. With Claude online, open the case payload and a follow-up request to see exactly what was dispatched.
3. In **Demo controls**, change the amount to `4600000` and leave the destination alone. Apply and verify. The hold persists and the first Claude payload shows **0 case fields changed**.
4. Keep that amount, switch to **Account on file**, apply and verify. The inspector highlights `destination_check` and the result becomes **Ready for normal approval**.
5. Reopen **Version 1** from version history and create the callback task. The task stays on that version. Use **Open recorded Acme replay** in version history to show a captured rules-only run during an outage.

The local app and SQLite store form the treasury boundary. The server builds outbound requests from approved fields, sends only redacted evidence to Claude, and validates alias citations before applying the decision rules. A Colorado filing supports registration. The stored-account comparison checks continuity with the treasury record. The simulated queue leaves approval with the authorised approver.

[Claude tool use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview) · [FBI guidance on business email compromise](https://www.fbi.gov/how-we-can-help-you/common-frauds-and-scams/business-email-compromise)
