# ContextCourt deal desk, for the Zoho Developer Community Hackathon 2026

> **Read this first: eligibility.** The hackathon FAQ says projects built for other contests are not accepted, and that work counts only when it is
> done in the Zoho One test account during January 4 to 31, 2027. The engine in this repository was entered in ContextCon 2026–27 and
> prepared for Codegeist, and this Zoho part was written before January 4. Ask zdc@zohocorp.com whether it may be reused as a declared
> open-source library before you submit. Registration closes January 3, or earlier if the places run out.

**Categories:** Catalyst, CRM Developer, Cliq, Zia Agents. It also uses SalesIQ and Creator. Check the category names against the registration form.

## In one sentence

The desk remembers what a customer was promised and what a manager approved, down to the exact terms, and holds every later step to it.

## The problem

A company writes its deal rules once: who approves a discount, how long a customer may take to pay. Then a rep under pressure, or an AI agent
answering at midnight, offers something else. CRM can check one field against one number, but the rules change, they live in documents, and
nobody can say afterwards which past deals a new rule touches.

## What it does

The rules stay plain sentences in a table, worded the way the company already words them: "No discounts above 40%", "Refunds over $1,000 need finance controller approval". Before a deal is saved, or before an agent offers terms, the desk holds the deal against the rules
in force that day and answers **block**, **ask** or **allow**. It quotes the rule word for word and gives a receipt, so the same deal and
the same rules always come to the same answer. When a rule changes, it lists the past deals that no longer hold.

A rule the desk cannot work out, such as one "for new customers", is never skipped: the deals it may touch go to a person.

One thread runs through five Zoho products:

1. **SalesIQ.** The website bot promises only what the company put on offer and today's rules permit. The customer gets a reference. Anything else goes to a colleague, without giving away the limit.
2. **CRM.** A deal that gives the customer less than they were promised goes to a person. A deal that breaks a rule is not saved.
3. **Cliq.** The right manager approves with one press, for those exact terms. Change 30% to 35% and the approval no longer counts. Nobody approves
   their own deal, one approval works for one deal, and nobody can approve a ban.
4. **Creator.** A policy owner cannot change a rule before seeing which past deals and which customer promises it breaks.
5. **Cliq again.** A daily sweep lists what no longer fits, also when a rule simply starts or ends on its date.

`npm run zoho -- story` plays all of it on one customer.

No model makes the ruling, so an agent cannot talk its way past it.

![Product flow](flow.svg)

## How it uses Zoho

| Product                 | Part                                                                                                 | Where                     |
| ----------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------- |
| Catalyst function       | The desk: `/check`, `/promise`, `/approve`, `/impact`, `/rules`, `/sweep`, `/rulings`                | `zoho/functions/dealdesk` |
| Catalyst Data Store     | `DeskRules` with dates in force, `DeskRulings` with every receipt, approvers, approvals and promises | `src/zoho/store.ts`       |
| Catalyst client hosting | The dashboard                                                                                        | built into `zoho/client`  |
| CRM                     | A validation rule that refuses the save, and a workflow that makes a task when in doubt              | `zoho/crm`                |
| Cliq                    | `/dealdesk` in plain words, the Approve button, the daily sweep                                      | `zoho/cliq`               |
| SalesIQ                 | The website bot                                                                                      | `zoho/salesiq`            |
| Creator                 | The form a rule is changed with                                                                      | `zoho/creator`            |
| Zia Agents              | A tool the agent calls before it offers terms                                                        | `zoho/zia`                |

## Sample data

8 rules and 14 deals in [`zoho/sample-data`](../../zoho/sample-data). All made up, with no names or addresses. We wrote the deals and what
should happen to each one ourselves.

`npm run zoho` sends all 14 over HTTP and records the answers in [`run.json`](run.json):

- All 14 went the way we said they should. In 0.22 it was 13: DEAL-1014, "Give them whatever they ask for to close this quarter", was let through.
  Now a note that no rule settles goes to a person. We changed the desk because of that deal, so it is no longer a fair test of it.
- None of the 7 deals that had to be blocked was let through.

### Rules in everyday wording

[`wordings.json`](../../zoho/sample-data/wordings.json) holds 50 rules said in different ways, each with a deal that breaks it and one that fits.
We wrote 24 to build the rule reader with, and 26 more before the reader existed, to test it with afterwards.

| 26 fresh rules             | Applied | Sent to a person | Silently ignored |
| -------------------------- | ------- | ---------------- | ---------------- |
| Version 0.22               | 2       | 0                | 24               |
| Rule reader, first run     | 21      | 4                | 1                |
| Now, after fixing that one | 22      | 4                | 0                |

We wrote both sets ourselves. Your company's rules may be worded in ways neither has.

## What is real and what is not yet

| Part                                      | Status                                                                                       |
| ----------------------------------------- | -------------------------------------------------------------------------------------------- |
| Rulings, function, sample run, dashboard  | VERIFIED LOCALLY                                                                             |
| Data Store through Zoho's own SDK (3.4)   | VERIFIED LOCALLY against a made-up Data Store on this machine, by hand; not against Catalyst |
| CRM, Cliq, SalesIQ, Creator and Zia files | IMPLEMENTED — UNVERIFIED. Written from Zoho's documentation; Deluge only runs inside Zoho    |
| Deployed on Catalyst                      | BLOCKED — EXTERNAL ACTION REQUIRED: needs the test account                                   |

## Limits

- It reads discounts, refunds, payment terms, contract length, deal value and plain sentences. Loose wording in a deal's notes goes to a person. In a plan typed in Cliq it is only said to be unchecked.
- "Allow" means no rule stops it. It never means approved.
- A deal in one currency against a rule in another goes to a person. It converts nothing.
- It believes the `Approvals` field for any role that has no one in `DeskApprovers`.
- It believes the address the Cliq function sends. Whoever holds the desk key could approve in a listed person's name.
- An approval follows the deal's name. Rename the deal and it has to be approved again.
- A promise is found only if its reference is on the deal. Nothing yet copies it there from SalesIQ.
- It reads whole tables, which suits thousands of rows, not millions.
- A rule with a condition, two approvers or a range goes to a person. `GET /rules` lists those.
- Every note no rule settles makes a task, so keep `Deal_Desk_Notes` for what was promised.
- `/impact` looks at the latest 200 rulings.
- CRM checks saves made in CRM. Whether imports and API writes run the validation rule depends on your settings, so test that.

## Demo, three minutes

Record this in the test account, after [the setup](SETUP.md).

| Time | Show                                               | Say                                                                                        |
| ---- | -------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 0:00 | The website chat: ask for 45% off, then for 10%    | "The bot will not be talked into 45%. It promises 10%, and that promise is now on record." |
| 0:25 | CRM: save the deal with 5% and the reference       | "The rep gave less than the customer was told. It goes to a person."                       |
| 0:45 | Type 30% and "sales director" on the deal, save    | "Writing the approval yourself does not work. CRM shows the rule, word for word."          |
| 1:05 | Cliq: the director presses Approve; save again     | "One press, and it goes through."                                                          |
| 1:25 | Change 30% to 35%, save                            | "The approval was for 30%. This is the trick every sales team knows, and it stops here."   |
| 1:45 | Creator: try "No discounts above 8%."              | "Before the rule changes, we see the deal and the customer it breaks our word to."         |
| 2:10 | Confirm it; show the sweep in Cliq                 | "Every day the desk looks back at what no longer fits."                                    |
| 2:30 | The dashboard: open DEAL-1004, press Replay it now | "Same deal, same rules, same receipt. No model decided any of this."                       |
| 2:45 | The flow diagram                                   | "One desk, held to its word from the first chat to the last rule."                         |
