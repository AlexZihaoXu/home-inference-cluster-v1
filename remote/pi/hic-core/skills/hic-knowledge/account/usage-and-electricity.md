# Usage and electricity
Usage statistics: tokens, cache rate, first token, cost; power use and electricity in kWh, efficiency, who sees it.

Everyone sees their own numbers in Settings > Usage. Nobody is charged, and there is no limit on tokens.

## Choosing the days

The button at the top right: Today, Last 7 days, Last 30 days (at first), This month, All time, or own days from and to.

## Tokens and requests

| Number | Meaning |
|---|---|
| Tokens (the large number) | read and written together, with the change against the period before |
| In and out | "In" is what the model got: the message and the whole conversation before it, each time again. "Out" is what it wrote, thinking included |
| Cache rate | the part of the input the model had read before and didn't have to read again. High is good: answers begin sooner. The two small numbers: still in memory (hot), loaded from disk (cold) |
| Requests | how often the model was asked. One message in the web chat can take several, for example one after each tool. So can pi |
| Avg. first token | the average time until the first word, waiting included. Chat titles aren't counted |
| "Would have cost about $... elsewhere (estimated)" | tokens times prices an admin entered for the model. Without prices it isn't there. It's no bill |

- **By category:** Chat, Chat titles (the model writes them), and each API key by its name. pi counts under the key it uses. To see what one program uses, give it a key of its own.
- A deleted key keeps its past usage, marked as deleted. A renamed key has the new name for past usage too.
- After an answer was stopped or broke off, its tokens can be an estimate.
- **Why so many input tokens?** In a long conversation everything is sent again with each message. Most of it comes from the cache. A new chat, or `/compact` in pi, makes it less.

## Electricity

| Number | Meaning |
|---|---|
| Used | kWh for this person's own answers |
| Efficiency | tokens written for each kWh. Higher is better |
| Chart | kWh over time |
| kWh per million tokens | for each model: Input (read for the first time), Cached (known already), Output (written). Estimated from everyone's answers |

How a person's part is counted:

- It is what the machine draws **above idle** while their answers are written.
- Answers written at the same moment share it equally.
- Waiting for a turn uses nothing.
- What the machine draws anyway, when it only stands ready, isn't in it.
- The power is partly measured and partly estimated, so the numbers are close, not exact like a meter's.

A dash under "kWh per million tokens" means that it isn't known yet: it takes more answers of different lengths. Days before measuring began say "Not measured then". "Nothing measured yet" fills in while the nodes run.

**To use less:** choose less effort, stop answers that aren't needed, and keep conversations short.

## Who sees the numbers

- A person sees only their own usage and kWh. The cost of electricity isn't shown to them, only to admins.
- Admins see everyone's tokens, names of API keys, kWh and cost, and each request with its times and sizes. Numbers only, never what was written.
- When an account is deleted, its numbers stay in the totals under "Removed accounts", without the name.

## For admins: cost and everyone

- **Settings > Admin > Usage** ("Usage of everyone"): totals, electricity, and a table of people. "Idle" is what the machine always draws, "Direct use" is what didn't go through HIC's server.
- **"Cost", "Price overall" and "Price per million tokens"** appear once the price of a kWh is set in Settings > Server. There is none at first.
- **Nodes in different locations** have their own prices: add a place in Settings > Server > Places, then choose it on the node's page (Settings > Nodes > the node > Electricity). It counts from that day on. What the machine draws besides the graphics card and processor is an estimate on the same page: at first idle 20 W, working 45 W, power supply 90%.
- **By node:** with more than one node, the page also shows the kWh and cost of each.
- **Prices of a model** for the estimate "elsewhere" are in Settings > Models. There are none at first.
