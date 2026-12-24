# Run Replay against Zoho CRM

Use a test account or a CRM Sandbox, and made-up codes only. These steps have not been done in a real account yet, so expect to adjust one.
The scripts write to the two modules below and to nothing else.

## 1. Two modules in CRM

| `Replay_Messages` | Type        | Holds                                                                                                    |
| ----------------- | ----------- | -------------------------------------------------------------------------------------------------------- |
| `Run_ID`          | Single line | One id for each test run, such as `RUN-1`                                                                |
| `Message_ID`      | Single line | The transport's id: `M-01`                                                                               |
| `Received_At`     | Single line | Time with its offset: `2027-01-12T23:59:58+05:30`                                                        |
| `Account_Code`    | Single line | `AC-7`                                                                                                   |
| `Order_Code`      | Single line | `O-41`                                                                                                   |
| `Parcel_No`       | Single line | `01`. Not a number field: that would drop the zero                                                       |
| `Service_Level`   | Single line | `STANDARD`                                                                                               |
| `Repeats`         | Single line | The message this one repeats, if you know it                                                             |
| `Request_Code`    | Single line | Filled by a person: messages for one request get the same code. No script that makes dispatches reads it |
| `Dispatch_Key`    | Single line | Written by the script                                                                                    |
| `Handled`         | Checkbox    | Written by the script                                                                                    |

`Replay_Dispatches` has `Run_ID`, `Account_Code`, `Order_Code`, `Parcel_No`, `Service_Level`, `Source_Message` and `Dispatch_Key`, all single line.
Tick **Do not allow duplicate values** on its `Dispatch_Key`. Without it, two messages handled at the same moment can both make a dispatch.

The API names must be exactly these. CRM may add something to the name of a custom module; if so, change it at the top of the scripts.

## 2. The function under test

Add a workflow rule on `Replay_Messages`, on create, with `zoho/replay/dispatch_by_day.dg` as its function. Its argument is the record id.
For the second run, use `zoho/replay/dispatch_by_parcel.dg` instead, and a new `Run_ID`. The run id is part of the key, so runs do not get in each other's way.

## 3. The Catalyst function

In the Data Store, make the table `ReplayRuns` with `Run_ID` and `Read_At` (Var Char, 64) and `Run_JSON` (Text). Give the App User role no permission on it.

```bash
npm run build:replay
```

```bash
cd zoho/functions/replay && npm install
```

Add `"replay"` to `functions.targets` in `zoho/catalyst.json`, then from the `zoho` folder:

```bash
catalyst deploy --only functions:replay
```

In the console, set `REPLAY_KEY` on the function to a long random value. Until then it answers 503 to everything but `/health`.

## 4. Read a run back

1. Add the CRM variables `replay_url` (`https://YOUR-PROJECT-DOMAIN/server/replay`) and `replay_key`.
2. Add a button on `Replay_Messages` with `zoho/replay/send_run.dg`. Its argument is the `Run_ID`.
3. Import or type the four messages of the incident, in order, with their request codes P, P, Q and R.
4. Press the button. With the first script it should say:
   `WRONG: 3 expected. 3 created. 1 repeated. 1 missing. The records fit one dispatch for each: Order and day received.`

CRM's search can lag behind new records. The answer is then `INCOMPLETE` with the messages it still waits for. Press again after a moment.
A run of more than 400 rows in either module is reported as incomplete too, because the script reads two pages.

To see a run on the page, save it and choose **Open a file**:

```bash
curl -s "https://YOUR-PROJECT-DOMAIN/server/replay/run?id=RUN-1" -H "x-replay-key: YOUR-KEY" -o run-1.json
```

The page marks it "Observed in CRM". Whatever it computes from there is marked as computed.
Runs too long for one text column (10,000 characters) are judged but not kept.
