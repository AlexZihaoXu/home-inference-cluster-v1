# Models, thinking effort and limits
HIC's models, how to change the model, effort (thinking), context, longest answer, pictures, what it costs.

HIC (Home Inference Cluster) is a small AI platform that somebody runs at home, on their own graphics cards, for themselves and people they invite.
It has a web chat, a page to follow sessions of the coding agent pi (Code), and an API like OpenAI's for programs. It's open source (MIT): the README of its repository says how to install it on your own server.

## Which models there are, and changing the model

Everybody uses the same models. Which ones there are, and their limits, can change, so look them up:

| Where | How |
|---|---|
| Web chat | Settings > General > "Model" shows the one that writes the replies. Only an admin can change it, for everyone |
| pi | `/model`, or in `~/.pi/agent/models.json` the provider named after HIC's address: `id`, `name`, `contextWindow`, `maxTokens`, `input`, `cost`. `hic-core` keeps it up to date by itself (since 1.32.0): when pi starts, and every few minutes while it works. Before, the file was as old as the last run of the setup command |
| Programs | `GET /v1/models`: `id`, `name`, `available`, `context_length`, `images`, `tools`, `reasoning_efforts` |
| Admins | Settings > Models: name, id, context, what it takes, prices. "Model for replies" (with several models) chooses the web chat's model for everyone, and what `default` means |

**Default model** (id `default`, in pi and in the API) is whichever model the server uses for its chats at that moment. With it nothing has to be changed when an admin chooses another model. In pi: `/model`, then "Default model"; if it isn't in the list, run the setup command again (Update), then `/reload`. `stands_for` in `GET /v1/models/default` says which model it is now.

The id for programs is made from the name an admin gave: "NemoChonk Nano" is `nemochonk-nano`. An earlier id goes on working until another model gets that name.

## NemoChonk Nano

The model HIC was built around, in full NemoChonk Nano 95B A7B: 95 billion parameters, about 7 billion of them at work for each token ("mixture of experts"). It can think before it answers and use tools. It sees pictures only if the node is set up for that.

## Effort: how long it thinks before it answers

These are the levels of NemoChonk Nano. Another model may have others.

| Web chat ("Effort", beside the message box) | pi | API (`reasoning_effort`) | Good for |
|---|---|---|---|
| Instant | `off` | `none` | quick facts, rewriting |
| Minimal, if the model has it | `minimal` | `minimal` | small questions and simple steps, with a short wait |
| Low | `low` | `low` | everyday questions |
| High | `high` | `high` | code, planning, math |
| Max | `max` | `xhigh` or `max` | the hardest problems, slowest |

- **Minimal** thinks as on Low, but stops at a limit, at first about 1,000 tokens for each step. The model is told on the way how much is used, and these notes are part of its thinking: "My thinking budget is almost used up" is no error. Not every server offers Minimal. If it's missing in the web chat, the model there has none. pi shows it a few minutes after the server has it.
- A new chat begins with the model's default, which an admin sets on the node; the picker says "Default" there. The web chat remembers the effort for each chat, in this browser.
- On the Code page, `/thinking high` changes pi's level.
- In the API, a level the model doesn't have becomes the nearest one: `medium` becomes `high`, and `minimal` becomes `low` where there is no Minimal. Without the field, the model's default counts (`default_reasoning_effort` in `/v1/models`).
- Thinking counts as output, so more effort means a longer wait and more tokens.

## Limits

- **Context:** all that the model has in view at once: the conversation, files it read, and its answer. The size is that of the server's largest slot (`contextWindow`, `context_length`). An admin sets it. The example setup has 307,200 tokens.
- **Longest answer,** thinking included: 65,536 tokens unless the server is set up differently, or the whole context if that is less. pi is set to at most a quarter of the context. A program can ask for another number with `max_completion_tokens`.
- **Answer ended too early** ("the reply reached the length limit" in the web chat, `finish_reason: "length"` in the API): it reached that limit. Choose less effort, as thinking counts too, or ask for smaller parts.
- **Number of tokens a day:** no limit.
- **Context nearly full:** `/compact` in pi, or a new session. In the web chat, start a new chat.

## Pictures

- Only if the model takes them: `images` is true in `/v1/models`, or `input` has `image` in pi's `models.json`.
- Each picture is made smaller, to at most 1,540 pixels on its longest side. For small text in a large screenshot, cut out the part that matters.
- A picture takes up to 3,080 tokens of context. A 512 x 512 one takes 380.
- The API takes PNG, JPEG, GIF (first frame) and BMP, inside the request, not as links.

## What it costs

- HIC is free to use: nobody pays or is charged.
- Dollar amounts in Settings > Usage ("Would have cost about ... elsewhere") and in pi are estimates by prices an admin entered for the model. Without prices there are none.
- Electricity is counted separately: `account/usage-and-electricity.md`.
