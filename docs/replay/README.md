# Replay

An automation can finish without an error, make the right number of records, and still get the work wrong. Replay takes such an incident,
finds the few messages that cause it, and turns it into a test.

![Four messages across midnight. Order O-41, parcel 01 was dispatched twice, and parcel 02 not at all](../images/replay/board.webp)

Three dispatches were expected and three were made, so a count sees nothing. But parcel 01 was dispatched twice and parcel 02 never.
The automation kept one dispatch for each order **and day**, and midnight fell between a message and its repeat.

Everything here is made up. Nothing in Replay needs an account, a key or a language model.

## Try it

```bash
npm ci
```

```bash
npm run replay
```

Open <http://localhost:4180>. The page starts inside the incident.

| Do this                  | You see                                                                                                  |
| ------------------------ | -------------------------------------------------------------------------------------------------------- |
| **Reproduce it**         | The messages handled one by one, and the moment it goes wrong                                            |
| Switch a field           | What another key would have made of the same messages, at once                                           |
| **Smallest example**     | The fewest messages that still go wrong, and whether every smaller set was tried                         |
| **Compare a correction** | Questions about pairs of messages. Your answers find the key, which is then compared with the old one    |
| **Other orders**         | The same messages in every order. The old key is wrong in 12 of 24, and a count misses all 12            |
| **Save as test**         | A test that fails with the old key, passes with the new one, and fails again when the old one comes back |
| Change the messages      | New results for your own times, orders, parcels and requests                                             |

Eleven more incidents are in the list, among them a clean one, one that nobody can decide yet, one with 35 messages, and the same mistake in service visits.

## The test it makes

One file, no dependencies. [This one](example/dispatch.test.mjs) is kept in the repository, with [its case](example/dispatch.case.json):

```bash
node --test docs/replay/example/dispatch.test.mjs
```

Put the old key back and it fails:

```bash
REPLAY_KEY=order,day node --test docs/replay/example/dispatch.test.mjs
```

`AUTOMATION=./my-automation.mjs` tests your own code instead: a module whose default export takes the messages and returns the records.

The next developer who changes this automation gets the exact incident as a test.

## Test the Deluge itself

`--dg` runs a real Deluge function, not a model of its key. It goes through the [lab's](../zoho/SUBMISSION.md) interpreter, one run for each message:

```bash
npm run replay:case -- check warehouse --dg zoho/replay/dispatch_by_day.dg
```

```bash
npm run replay:case -- orders warehouse --dg zoho/replay/dispatch_by_parcel.dg
```

`check` exits with 1 when the records are wrong, so it can guard a pull request. `shrink` and `export` work too; the top of `scripts/replay.ts` lists them all.

## With a run from Zoho CRM

```mermaid
flowchart LR
  A[Test messages<br>Replay_Messages] -->|workflow rule| B[Function under test<br>dispatch_by_….dg]
  B --> C[Replay_Dispatches]
  A --> D[send_run.dg]
  C --> D
  D -->|POST /run| E[Catalyst function]
  E --> F[(ReplayRuns)]
  E -->|right, wrong, or still waiting,<br>and which key was used| D
  F -->|open the file| G[Replay page]
```

The function compares what CRM holds with what was asked for. It also works out **which key the automation must be using**, from the records alone:
only sets of fields that would have made exactly those records are left. [SETUP.md](SETUP.md) has the steps.

## How it works

- **What was asked for** comes from a person, who says which messages belong to one request. No automation under test ever sees that. While a message is
  undecided, the result is "not verified", never "right".
- **Judging** lines up records by their identity and then compares what they say. "01" and "1" are different parcels.
- **Smallest example** tries every smaller set, up to 12 messages. Above that it removes messages until none can go, and says so. What is expected is worked
  out again for each set, so leaving a request out does not count as losing it.
- **Finding the key** keeps every set of fields that fits your answers and asks about the pair that rules out the most. If no real pair helps, it makes one up and says so.
  Answers that cannot all be true are shown as a chain. If nothing tells two requests apart, it says that the sender must add something that does.
- **Other orders** are all orders for up to 6 messages, and the same 500 shuffles above that. They are not runs in Zoho, and 12 of 24 is not a probability.

## What Zoho has already

| Tool                                                                                                                            | What it is for                                              | What Replay adds                                      |
| ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------- |
| [Unique fields and upsert in CRM](https://www.zoho.com/crm/developer/docs/api/v8/upsert-records.html)                           | Refuse or update a record whose unique value exists already | Which fields that value has to be made of             |
| [CRM Sandbox](https://help.zoho.com/portal/en/kb/crm/data-administration/sandbox/articles/sandbox-overview)                     | Try a change away from live data                            | What to try there, in which orders, and what is right |
| [Rerunning failed runs in Zoho RPA](https://help.zoho.com/portal/en/kb/zohorpa/user-guide/troubleshooting/articles/rerun-flows) | Run something again that failed                             | Runs that did not fail and were still wrong           |
| [QEngine](https://www.zoho.com/qengine/)                                                                                        | Automated tests of web, mobile and APIs                     | A small test made from one incident in an automation  |

Use them together: Replay finds the key, and a unique field in CRM enforces it.

## What is not proven yet

- Nothing here has run inside a Zoho account. The Deluge functions were run in the lab's model of CRM, and the Catalyst function on a local server.
- The model handles messages one at a time. Two at the same moment depend on CRM's unique field, which the model believes and does not prove.
- A key is made of whole fields. An automation that decides in another way, such as "within ten minutes", can be tested with `--dg` or `AUTOMATION=`, but not found from its records.
- `--dg` knows the two modules in this folder. For others, write an `Adapter` in `src/replay/deluge.ts`.
- With few messages, several keys can fit the same records. The page says how many.

## Show it in two minutes

1. "Three expected, three created. Every run succeeded." Point at the gap: parcel 02 was never sent.
2. Press **Reproduce it** and stop at midnight. The repeat gets a new day, so it gets a new key, and that key then swallows parcel 02.
3. **Smallest example**: two messages for each half of the problem.
4. **Compare a correction**: answer three questions. After two, the parcel alone looks like enough. O-42 / 01 shows that it is not. Use the key.
5. **Other orders**: right in all 24. Switch the day back on: wrong in 12, and the count is right every time.
6. **Save as test**, then run it in a terminal, once as it is and once with `REPLAY_KEY=order,day`.
7. "The next developer who changes this automation gets the exact incident as a test."
