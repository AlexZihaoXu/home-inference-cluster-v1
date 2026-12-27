# Electricity: what is used, and what it costs

Everyone sees how many kWh their own replies used, over time, in the settings under **Usage**. Admins also see that of everyone together and
of each person, and what it cost, under **Usage of everyone**. Nobody else sees the cost or the use of others. It counts from the day this version runs; what was before isn't known.

## Whose it is

- **Idle:** what the machine draws because it's on. Nobody caused it.
- **A person's:** what it draws above that while their replies are written. When several are written at the same time, each moment is shared equally:
  replies at the same time cost each person less. A reply that waits for its turn uses nothing. The titles of chats, and what someone's
  API keys ask for, are that person's too.
- **Other:** above idle, but nobody of ours: someone uses the node directly, or it's still cooling down. The first 6 seconds after a reply
  are its person's.

Together they are always all of the energy that was measured.

## How it's measured

Each node says by itself what its graphics cards draw ([node-api.md](node-api.md), `GET /v1/node/live`): 10 times a second while that changes fast and for 2 s after a
request begins or ends, once a second while replies are written evenly, and every 2 to 4 s after 5 and 10 minutes of quiet. An older node, or one whose stream just broke off, is
asked instead: every 2 seconds while something runs, else every 12. The rest of the machine has no meter, so an admin sets an estimate, for each node on its own page:

    power = (cards + processor + rest of the machine) / efficiency of the power supply

| On the page of a node | At first |
|---|---|
| The rest while nothing runs | 20 W |
| The rest while something runs | 45 W |
| Efficiency of the power supply | 90% |

These count from when they're changed. A power meter at the socket shows how well they fit.

- Between two answers the power is taken as the average of both. If they are more than a minute apart, that time isn't counted: better too little than made up.
- What an idle card draws is learned from the quiet times (at most 60 W). While nothing runs, all of it is idle.
- A node that doesn't say its power isn't counted.
- **The processor** is measured where it has a graphics chip of AMD's: that one's sensor covers the whole processor. So it isn't in the estimate for the rest. Where it doesn't say its power,
  add it to the two estimates.

## The price

Nodes can be in different locations, where electricity costs something else. So prices belong to a **place**, such as "Home", and each node is in one. Nodes in the
same place have the same prices. Places and their prices are in the settings of the server, and a node's place is on its own page, once there is more than one.

- At first there is one place, and every node is in it, also each new one.
- A node that goes to another place has that one's prices from the beginning of the day on, by the clock there. The days before keep theirs. Back on the same day: as if it never was.
- A place can go when no node is there and nothing was used there. Else the past would lose its price.
- All places have one currency, or there would be no sum. For a node in another country, enter its prices converted.

The price in a place is a function of the time in pieces. A **price sheet** has the prices of a weekday and of a weekend, each from a time of day on, and holds from its first day
until the next sheet begins. Holidays have the prices of a weekend. The times are those of the clock in that place.

    a kWh costs (price + added) x (1 + losses) x (1 + tax - rebate)

For example 10 cents, 2 added, 5% losses, 13% tax and 3% back: 12 x 1.05 x 1.10 = 13.86 cents.

Only the energy is stored. The cost is worked out each time it's shown, so a corrected price also corrects the past. What was used before the first sheet, or in a
place without prices, has no price, and the page says how much that is. With more than one node, admins also see the kWh and the cost of each.

## Efficiency and the price overall

- **Efficiency:** the tokens written for each kWh.
- **Price overall:** what the electricity for a million written tokens cost, by the prices above. Only admins see it.

Everyone's figures have the idle time in them, so they are what the bill says. A person's have only what their replies used, so they look better. Both are for the time
since measuring began. Reading a prompt uses electricity too: here it's in the price of the tokens that were written after it.

## What a token of each kind needs

Under the chart is a line for each model: what a million tokens of input, cached input and output need, in kWh or, for admins, in money. The numbers belong to
the model and come from everyone's replies in the period, so they are the same on each person's page.

- **Output:** what was drawn from a reply's first token to its end, by the tokens written.
- **Input:** what was drawn until the first token, by the tokens the model hadn't read before. The start of each request is in it.
- **Cached:** what the model had read before. It's drawn at the same time as the input, so it can't be measured alone. Many requests are compared instead: some have much
  new and little cached, others the other way round (weighted least squares, in `tokens.ts`). `<` means it's less than that, too little to tell how much.
- `–`: not known yet. It takes 20 finished requests for input, and they have to differ enough.

The three together are again what was drawn for these requests. Not in it: what the machine draws anyway, the 6 seconds after a reply, replies that were stopped or
broke off, and those whose time wasn't all measured. Several replies at the same time share the power, so then each token needs less.

The money is the energy times one price: that of an average kWh of this work in the period.

It's an estimate. On a recording of the card at 50 samples a second, a request's output came out 2% too low on average and never more than 7%. With a node that has to be asked every
2 seconds it was up to 13% for a long reply and 35% for one of 3 seconds, and a short prompt was read in between. So one request says little; it takes many.

## What is kept

One number for each quarter of an hour, node and person, and for each quarter of an hour, node and model the sums for the tokens, without whose they were. No chat, and not what was asked. When an account is deleted, its numbers are added to those of all deleted accounts,
and nothing leads to the person any more.

## How it works

| Where | What |
|---|---|
| `web/server/src/electricity/meter.ts` | asks the nodes, and splits the energy |
| `…/energy.ts`, `migration.ts` | what is stored, and the sums with their cost |
| `…/tokens.ts` | what a token of each kind needs |
| `…/price.ts` | the price at a moment, and which node has whose |
| `…/plan.ts` | what an admin sets (places, and each node's place and machine), and what is allowed there |
| `…/routes.ts` | the addresses for the page |

The queue of each node (`node-queue.ts`) tells the meter each time others hold the slots or a reply gets its first token, so the time is shared to the millisecond. Replies never wait for the meter. If a node doesn't
answer it, a sample is missing and nothing else. What was measured is stored every 30 seconds and when the server stops; if it's killed, up to 30 seconds are lost.

**The addresses:** `GET /api/electricity?period=30d&tz=Europe/Paris` is one's own, without the cost. `models` in each answer is what a million tokens need. The others, under `/api/admin/electricity`, are for admins only:

| | |
|---|---|
| `GET …/plan` | `{plan: {currency, places: [{id, name, price}]}, now: {watts, cents}, nodes}`. `now`: what all nodes draw, and what a kWh costs with everything, by place. `nodes`: the names of those in each place |
| `PUT …/plan` | all places; answers the same. Whoever adds one makes up its `id`. An error has the `field` that is wrong, such as `places.0.price.sheets.0.weekday.1.from` |
| `GET …?period=30d&tz=Europe/Paris` | the kWh and cost of a period, by person and over time. Periods as on the usage page |
| `GET …/ID` | the same for one person, or `removed` |

A node's own is `GET` and `PUT /api/admin/nodes/ID/electricity`: `{machine: {idleW, workingW, efficiency}, place}`, and in the answer also `places` and `watts`.

To try it without a real node: the mock node's power rises while it writes (`MOCK_POWER="12,280"`: exactly that), and `web/dev/seed-usage.ts` fills in some months.
