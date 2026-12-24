# ContextCourt deal desk, for the Zoho Developer Community Hackathon 2026

> **Read this first: eligibility.** The hackathon FAQ says projects built for other contests are not accepted, and that work counts only when it is
> done in the Zoho One test account during January 4 to 31, 2027. The engine in this repository was entered in ContextCon 2026–27 and
> prepared for Codegeist, and this Zoho part was written before January 4. Ask zdc@zohocorp.com whether it may be reused as a declared
> open-source library before you submit. Registration closes January 3, or earlier if the places run out.

**Categories:** Catalyst, CRM Developer, Cliq, Zia Agents.

## The problem

A company writes its deal rules once: who approves a discount, how long a customer may take to pay. Then a rep under pressure, or an AI agent
answering at midnight, offers something else. CRM can check one field against one number, but the rules change, they live in documents, and
nobody can say afterwards which past deals a new rule touches.

## What it does

The rules stay plain sentences in a table, worded the way the company already words them: "No discounts above 40%", "Refunds over $1,000 need finance controller approval". Before a deal is saved, or before an agent offers terms, the desk holds the deal against the rules
in force that day and answers **block**, **ask** or **allow**. It quotes the rule word for word and gives a receipt, so the same deal and
the same rules always come to the same answer. When a rule changes, it lists the past deals that no longer hold.

A rule the desk cannot work out, such as one "for new customers", is never skipped: the deals it may touch go to a person.

No model makes the ruling, so an agent cannot talk its way past it.

![Product flow](flow.svg)

## How it uses Zoho

| Product                 | Part                                                                                   | Where                        |
| ----------------------- | -------------------------------------------------------------------------------------- | ---------------------------- |
| Catalyst function       | The desk: `/check`, `/rules`, `/impact`, `/rulings`                                              | `zoho/functions/dealdesk`    |
| Catalyst Data Store     | `DeskRules` with dates in force, `DeskRulings` with every receipt                      | `src/zoho/store.ts`          |
| Catalyst client hosting | The dashboard                                                                          | built into `zoho/client`     |
| CRM                     | A validation rule that refuses the save, and a workflow that makes a task when in doubt | `zoho/crm`                   |
| Cliq                    | `/dealdesk` in plain words                                                             | `zoho/cliq`                  |
| Zia Agents              | A tool the agent calls before it offers terms                                          | `zoho/zia`                   |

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

| Part                                           | Status                                                                                                    |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Rulings, function, sample run, dashboard        | VERIFIED LOCALLY                                                                                          |
| Data Store through Zoho's own SDK (3.4)        | VERIFIED LOCALLY against a made-up Data Store on this machine, by hand; not against Catalyst              |
| CRM, Cliq and Zia Agents files                 | IMPLEMENTED — UNVERIFIED. Written from Zoho's documentation; Deluge only runs inside Zoho                 |
| Deployed on Catalyst                           | BLOCKED — EXTERNAL ACTION REQUIRED: needs the test account                                                |

## Limits

- It reads discounts, refunds, payment terms, contract length, deal value and plain sentences. Loose wording in a deal's notes goes to a person. In a plan typed in Cliq it is only said to be unchecked.
- "Allow" means no rule stops it. It never means approved.
- A deal in one currency against a rule in another goes to a person. It converts nothing.
- It believes the `Approvals` field, so only the approval process should be able to write it.
- A rule with a condition, two approvers or a range goes to a person. `GET /rules` lists those.
- Every note no rule settles makes a task, so keep `Deal_Desk_Notes` for what was promised.
- `/impact` looks at the latest 200 rulings.
- CRM checks saves made in CRM. Whether imports and API writes run the validation rule depends on your settings, so test that.

## Demo, three minutes

Record this in the test account, after [the setup](SETUP.md).

| Time | Show                                                                          | Say                                                                      |
| ---- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 0:00 | A CRM deal with a 30% discount                                                | "The rule says the sales director approves 20% or more. Nobody asked."   |
| 0:20 | Save it; CRM refuses and quotes RULE-102                                      | "It is stopped before it is saved, with the rule word for word."         |
| 0:45 | Add the approval as a manager and save                                        | "With the approval on the deal, it goes through."                        |
| 1:05 | Ask the Zia agent for 45% off                                                 | "The agent checks first. This one is a ban, so no approval helps."       |
| 1:35 | `/dealdesk 30% off, net 90` in Cliq                                           | "Anyone can ask before they promise."                                    |
| 1:55 | The dashboard: open DEAL-1004, press Replay it now                            | "Same deal, same rules, same receipt."                                   |
| 2:20 | Reword RULE-102 to 12% and press See what flips                               | "The rule changes, and we see that DEAL-1003 no longer holds."           |
| 2:45 | The flow diagram                                                              | "Catalyst, CRM, Cliq and Zia Agents, one desk."                          |
