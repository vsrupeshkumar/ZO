# ContextCourt lab and deal desk, for the Zoho Developer Community Hackathon 2026

> **Read this first: eligibility.** The hackathon FAQ says projects built for other contests are not accepted, and that work counts only when it is
> done in the Zoho One test account during January 4 to 31, 2027. The engine in this repository was entered in ContextCon 2026–27 and
> prepared for Codegeist, and this Zoho part, the lab included, was written before January 4. Ask zdc@zohocorp.com whether it may be reused as a declared
> open-source library before you submit. Registration closes January 3, or earlier if the places run out.

**Categories:** Catalyst, CRM Developer, Cliq, Zia Agents. It also uses SalesIQ and Creator. Check the category names against the registration form.

## In one sentence

The lab breaks a Zoho automation in every way a network can, before it goes live, and hands back a version it has shown to be safer.

## The problem

A Deluge function reads a deal, makes an invoice in Books, adds tasks and posts in Cliq. Each is a separate call, and any of them can fail.
Zoho will not run a failed workflow function again by itself, so [somebody runs it again by hand](https://help.zoho.com/portal/en/community/topic/automatic-retry-mechanism-for-failed-workflows-in-zoho-crm),
and the steps that did work happen twice: two invoices, two tasks, two messages. If nobody runs it again, half the work is missing.

You cannot see this by testing. The function works when nothing fails. Developers have [asked Zoho for a local test kit with mocks](https://help.zoho.com/portal/en/community/topic/deluge-needs-update),
and [not every service has a sandbox](https://help.zoho.com/portal/en-gb/community/topic/what-is-the-best-way-to-develop-in-deluge). AI now writes these functions quickly, which makes more of them to check.

## What the lab does

![Product flow of the lab](lab-flow.svg)

1. **It runs the function** in memory, in a model of CRM, Books, Desk, Creator, Projects, People and Cliq, plus e-mail and web calls.
2. **It breaks it at every call**, four ways: Zoho refuses, the request never arrives, the work is done but the answer is lost, the function is stopped right after. Then it runs the event again.
3. **It runs it twice at once**, with the second run cutting in at every possible point, and again before CRM's search has caught up. Zoho says [that takes 2 to 3 minutes](https://help.zoho.com/portal/en/community/topic/zoho-caching-issue), so "search first, then create" does not stop duplicates.
4. **It compares the records** with those of a run where nothing failed, and tells the shortest story for each thing that goes wrong.
5. **It repairs the function**: a key in a field CRM keeps unique, a lookup in Books, a check on an answer nobody looked at. Each change stays only if the normal result
   is unchanged and the same tests go better.

Use it as a page (`/lab` on the Catalyst function), a command (`rehearse`, with exit codes for a build), or a tool for Zia Agents (`POST /rehearse`).
No model is asked, so the same script always gets the same answer.

## What it found

| Function                                                                                                                                                          | As written | With the lab's fix |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------ |
| Our sample, `zoho/lab/won_deal.dg`: invoice a won deal of 18,000                                                                                                  | 66 of 79   | 8 of 99            |
| [Function #50, published by Zoho](https://help.zoho.com/portal/en/community/topic/function-50-schedule-calls-to-records): schedule a call                         | 10 of 19   | 0 of 19            |
| [Invoice code posted by Zoho staff](https://help.zoho.com/portal/en/community/topic/do-you-have-deluge-code-to-create-books-invoice-directly-from-data-in-a-deal) | 24 of 45   | 6 of 61            |
| Our own CRM follow-up, before we fixed it                                                                                                                         | 19 of 31   | 0 of 31            |

The cells are failures that left records wrong, out of failures tried. In our sample, wrong records went from 66 of 79 to 8 of 99.
What is left in rows 1 and 3 is two runs at the same moment making two Books invoices. A lookup cannot stop that, and the lab says so. We wrote the sample to be unsafe. The two
community functions are examples that keep the code short, tested on records the lab guessed; in the second we changed the spelling of one variable.

We also tried the reader on 138 examples from 22 pages of Zoho's Deluge documentation. It read 94. Of the other 44, 35 come from the page on Creator criteria, which it does not support.

## The deal desk beside it

The lab checks that an automation does what it says. The desk checks that what it says is allowed.

A company writes its deal rules once: who approves a discount, how long a customer may take to pay. Then a rep under pressure, or an AI agent
answering at midnight, offers something else. CRM can check one field against one number, but the rules change, they live in documents, and
nobody can say afterwards which past deals a new rule touches.

### What the desk does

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

![Product flow of the desk](flow.svg)

## How it uses Zoho

| Product                 | Part                                                                                                                | Where                     |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| Catalyst function       | The lab: `/lab`, `/rehearse`. The desk: `/check`, `/promise`, `/approve`, `/impact`, `/rules`, `/sweep`, `/rulings` | `zoho/functions/dealdesk` |
| Catalyst Data Store     | `DeskRules` with dates in force, `DeskRulings` with every receipt, approvers, approvals and promises                | `src/zoho/store.ts`       |
| Catalyst client hosting | The dashboard                                                                                                       | built into `zoho/client`  |
| CRM                     | A validation rule that refuses the save, and a workflow that makes a task when in doubt                             | `zoho/crm`                |
| Cliq                    | `/dealdesk` in plain words, the Approve button, the daily sweep                                                     | `zoho/cliq`               |
| SalesIQ                 | The website bot                                                                                                     | `zoho/salesiq`            |
| Creator                 | The form a rule is changed with                                                                                     | `zoho/creator`            |
| Zia Agents              | Tools the agent calls before it offers terms or hands over a Deluge function                                        | `zoho/zia`                |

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
| The lab: page, command, function route    | VERIFIED LOCALLY, against our model of Zoho. Not compared with real Zoho                     |
| Rulings, function, sample run, dashboard  | VERIFIED LOCALLY                                                                             |
| Data Store through Zoho's own SDK (3.4)   | VERIFIED LOCALLY against a made-up Data Store on this machine, by hand; not against Catalyst |
| CRM, Cliq, SalesIQ, Creator and Zia files | IMPLEMENTED — UNVERIFIED. Written from Zoho's documentation; Deluge only runs inside Zoho    |
| Deployed on Catalyst                      | BLOCKED — EXTERNAL ACTION REQUIRED: needs the test account                                   |

## Limits of the lab

- Its Zoho is a model built from public documentation. A function that passes here can still fail in Zoho, on permissions, field types, API limits or anything the model leaves out.
- It tests one set of records at a time. A branch those records do not reach is not tested.
- It stops at a task, method or bit of Deluge it does not know, and names the line. It does not guess. Creator's `Form[criteria]` is one of those.
- It treats one failure at a time, or two overlapping runs. It does not combine them.
- The repair knows three changes. Books lookups assume a new invoice shows up at once, which we have not confirmed.
- Whether CRM lets you tick "Do not allow duplicate values" on a field in Tasks or Calls is not confirmed.
- A local Deluge interpreter is not new: [deluge-compat](https://github.com/jctosta/deluge-compat) translates Deluge to Python. We found none that rehearses failures, reruns and overlaps, but we may have missed one.

## Limits of the desk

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

| Time | Show                                                            | Say                                                                                         |
| ---- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 0:00 | Two invoices for one deal in Books                              | "One deal was won. The function was run again, and the customer was billed twice."          |
| 0:15 | The function in CRM, then paste it at `/lab` and press Break it | "It works when you test it. The lab breaks it at every call, and most of the map is red."   |
| 0:45 | The first story in the report                                   | "Here is how it happens, step by step, with the amount on it."                              |
| 1:05 | The map with the fix; the marked lines                          | "The lab wrote this version, and ran the same tests again before offering it."              |
| 1:25 | The part "Still open"                                           | "Two runs at the same moment can still make two invoices. It says so instead of hiding it." |
| 1:40 | Install the fixed function, run it twice in CRM                 | "In Zoho itself: run twice, one invoice, one set of tasks."                                 |
| 2:05 | A Zia agent writes a function and calls the lab                 | "An agent that writes Deluge tests it before anyone gets it."                               |
| 2:30 | CRM refuses a 30% deal; one approval in Cliq                    | "And the desk makes sure that what gets written follows the company's rules."               |
| 2:50 | The flow diagram                                                | "Break it here, so it does not break in Zoho."                                              |

Film the step at 1:40 only if it really happens that way in the test account. It is also the first real test of the lab's model.
