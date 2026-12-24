# Set up the lab and the deal desk in Zoho

Do this in the Zoho One test account you get after registering. Status of each part is in
[SUBMISSION.md](SUBMISSION.md#what-is-real-and-what-is-not-yet). Nothing here has been installed in a Zoho account yet, so expect to adjust a step.

## 1. Try it without Zoho

```bash
npm ci
```

```bash
npm run zoho -- serve
```

It starts the desk with the sample rules and prints a `curl` line to try. It also prints the address of the lab: open it, enter the key and press **Break it**.

Follow one customer through the whole chain:

```bash
npm run zoho -- story
```

## 2. Catalyst: the tables

Create a project in the Catalyst console. In the Data Store, make five tables. Leave out columns not listed; Catalyst adds its own.

| Table           | Column                                                                                            | Type                             |
| --------------- | ------------------------------------------------------------------------------------------------- | -------------------------------- |
| `DeskRules`     | `Rule_ID`                                                                                         | Var Char (64), unique, mandatory |
|                 | `Rule_Text`                                                                                       | Text, mandatory                  |
|                 | `In_Force_From`, `In_Force_Until`                                                                 | Date                             |
|                 | `Source_Note`                                                                                     | Var Char (255)                   |
| `DeskRulings`   | `Receipt`, `Record_ID`, `Asker`, `Verdict`, `Action`, `Seal`, `Deal_Key`, `Owner_Key`, `Ruled_At` | Var Char (64)                    |
|                 | `Message`, `Plan_Text`, `Deal_JSON`                                                               | Text                             |
| `DeskApprovers` | `Email`, `Role`: one row per person and role, such as `sales director`                            | Var Char (255), mandatory        |
| `DeskApprovals` | `Seal`, `Deal_Key`, `Approved_At`                                                                 | Var Char (64)                    |
|                 | `Role`, `Approved_By`                                                                             | Var Char (255)                   |
|                 | `Terms`                                                                                           | Text                             |
| `DeskPromises`  | `Promise_ID`                                                                                      | Var Char (64), unique, mandatory |
|                 | `Receipt`, `Promised_At`, `Valid_Until`                                                           | Var Char (64)                    |
|                 | `Deal_JSON`                                                                                       | Text                             |

See how the desk reads your own rules before you import them. It takes a CSV with the columns of `DeskRules`:

```bash
npm run zoho -- rules my-rules.csv
```

Reword any it says go to a person, if you want them applied. Then import that file, or the sample `zoho/sample-data/rules.csv`, into `DeskRules`. Give the App User role no permission on any of them: the function reads them as admin.

## 3. Catalyst: the function and the page

```bash
npm run build:zoho
```

```bash
cd zoho/functions/dealdesk && npm install
```

From the `zoho` folder, link the project with the Catalyst CLI (`catalyst init`, keeping the files that are there), then:

```bash
catalyst deploy
```

In the console, set the environment variable `DESK_KEY` on the function to a long random value. Until it is set, the desk answers 503 to
everything but `/health`. Two more are optional:

- `DESK_OFFERS`: the most the website bot may promise, such as `10% off, net 30`. Without it, the bot promises nothing.
- `DESK_OWNER_KEY`: another long random value, for whoever may change rules. Without it, rules change only in the Data Store.

The page is at `/app/`, the function at `/server/dealdesk` and the lab at `/server/dealdesk/lab`. Anyone can open the lab's page, but it runs nothing without the key.

Check the deployed desk with every sample deal, before you fill `DeskApprovers`: the samples carry typed approvals. This also rewrites `docs/zoho/run.json`, and the page then says the run was made on Catalyst:

```bash
DESK_URL=https://YOUR-PROJECT-DOMAIN/server/dealdesk DESK_KEY=YOUR-KEY npm run zoho
```

## 4. CRM

1. On Deals, add `Discount_Percent` (percent), `Refund_Amount` (currency), `Payment_Terms_Days` and `Contract_Months` (number), `Approvals`
   (multi-select: sales director, finance controller, legal team, revenue head) and `Deal_Desk_Notes` (multi-line). Use it only for what was promised: a note that no rule settles makes a task for a person.
   Add `Customer_Promises` (single line) too, for the reference the bot gave the customer.
2. **Fill `DeskApprovers`.** A role listed there counts only when that person approved in Cliq, whatever the deal says. For any role
   you leave out, make `Approvals` read-only for sales profiles, and let your approval process fill it in. The desk believes the field for those.
3. Add the CRM variables `desk_url`, `desk_key`, `desk_cliq_owner` and `desk_currency`.
4. Add a validation rule on Deals, "Using function", with `zoho/crm/deal_desk_check.dg`. Function rules need the Enterprise edition or above.
   Make it run whenever a term or the approvals change, not only the discount.
5. On Tasks, add a single-line field `Once_Key` and tick "Do not allow duplicate values". It keeps an edited deal from getting the same task again.
   We have not confirmed that Tasks offers that tick box. If it does not, make the reminder in a custom module that does.
   Then add a workflow rule on create and edit with `zoho/crm/deal_desk_followup.dg`.
6. Import `zoho/sample-data/deals.csv` and leave out its last two columns, `Asker` and `Expected_Action`.
   Import before step 4, or the deals that break a rule may be refused.

If the desk cannot be reached, the deal is **not** saved. That is on purpose; switch the validation rule off if you need to sell through an outage.

## 5. Cliq, SalesIQ, Creator and Zia Agents

- **Cliq:** make a slash command `dealdesk` with `zoho/cliq/dealdesk.dg` as its execution handler, and put the URL and key in there.
- **Approvals in Cliq:** make a channel `dealapprovals` and a button function `approvedeal` with `zoho/cliq/approve_deal.dg`. CRM posts the card there.
  Check that `user.get("email")` holds the address of whoever pressed the button; the docs we read do not show that field for button functions.
  Only let trusted people edit this function: the desk believes the address it sends.
- **Daily sweep:** make a Cliq scheduler with `zoho/cliq/daily_sweep.dg`.
- **SalesIQ:** make a Zobot on SalesIQ Scripts with `zoho/salesiq/message_handler.dg` as its Message Handler. SalesIQ also asks for a trigger handler; use a plain greeting.
- **Creator:** make a form `Rule_Change` with the fields named in `zoho/creator/rule_change.dg`, and use that file as its On Validate workflow.
  Share the form with policy owners only.
- **Zia Agents:** add `zoho/zia/dealdesk-openapi.yaml` as a custom service, with a connection that sends the key in the `x-desk-key` header.
  We have not confirmed how that connection is made. If the form only offers OAuth, call the desk from a Deluge function instead.
