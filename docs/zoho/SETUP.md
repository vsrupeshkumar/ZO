# Set up the deal desk in Zoho

Do this in the Zoho One test account you get after registering. Status of each part is in
[SUBMISSION.md](SUBMISSION.md#what-is-real-and-what-is-not-yet). Nothing here has been installed in a Zoho account yet, so expect to adjust a step.

## 1. Try it without Zoho

```bash
npm ci
```

```bash
npm run zoho -- serve
```

It starts the desk with the sample rules and prints a `curl` line to try.

## 2. Catalyst: the tables

Create a project in the Catalyst console. In the Data Store, make two tables. Leave out columns not listed; Catalyst adds its own.

| Table         | Column                                                 | Type                                  |
| ------------- | ------------------------------------------------------ | ------------------------------------- |
| `DeskRules`   | `Rule_ID`                                              | Var Char (64), unique, mandatory      |
|               | `Rule_Text`                                            | Text, mandatory                       |
|               | `In_Force_From`, `In_Force_Until`                      | Date                                  |
|               | `Source_Note`                                          | Var Char (255)                        |
| `DeskRulings` | `Receipt`, `Record_ID`, `Asker`, `Verdict`, `Ruled_At` | Var Char (64)                         |
|               | `Message`, `Plan_Text`, `Deal_JSON`                    | Text                                  |

See how the desk reads your own rules before you import them. It takes a CSV with the columns of `DeskRules`:

```bash
npm run zoho -- rules my-rules.csv
```

Reword any it says go to a person, if you want them applied. Then import that file, or the sample `zoho/sample-data/rules.csv`, into `DeskRules`. Give the App User role no permission on either table: the function reads them as admin.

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
everything but `/health`. The page is at `/app/`, the function at `/server/dealdesk`.

Check the deployed desk with every sample deal. This also rewrites `docs/zoho/run.json`, and the page then says the run was made on Catalyst:

```bash
DESK_URL=https://YOUR-PROJECT-DOMAIN/server/dealdesk DESK_KEY=YOUR-KEY npm run zoho
```

## 4. CRM

1. On Deals, add `Discount_Percent` (percent), `Refund_Amount` (currency), `Payment_Terms_Days` and `Contract_Months` (number), `Approvals`
   (multi-select: sales director, finance controller, legal team, revenue head) and `Deal_Desk_Notes` (multi-line). Use it only for what was promised: a note that no rule settles makes a task for a person.
2. **Make `Approvals` read-only for sales profiles**, and let your approval process fill it in. The desk believes this field.
3. Add the CRM variables `desk_url`, `desk_key` and `desk_currency`.
4. Add a validation rule on Deals, "Using function", with `zoho/crm/deal_desk_check.dg`. Function rules need the Enterprise edition or above.
   Make it run whenever a term or the approvals change, not only the discount.
5. Add a workflow rule on create and edit with `zoho/crm/deal_desk_followup.dg`.
6. Import `zoho/sample-data/deals.csv` and leave out its last two columns, `Asker` and `Expected_Action`.
   Import before step 4, or the deals that break a rule may be refused.

If the desk cannot be reached, the deal is **not** saved. That is on purpose; switch the validation rule off if you need to sell through an outage.

## 5. Cliq and Zia Agents

- **Cliq:** make a slash command `dealdesk` with `zoho/cliq/dealdesk.dg` as its execution handler, and put the URL and key in there.
- **Zia Agents:** add `zoho/zia/dealdesk-openapi.yaml` as a custom service, with a connection that sends the key in the `x-desk-key` header.
  We have not confirmed how that connection is made. If the form only offers OAuth, call the desk from a Deluge function instead.
