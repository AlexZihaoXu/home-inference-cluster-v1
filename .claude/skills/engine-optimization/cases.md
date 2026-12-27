# What was really done, as examples

A model of 95 billion parameters (mixture of experts, 53 GB file) on a mini PC: RX 7900 XTX with 24 GB, connected by OCuLink, Ryzen 7 6800H with 8 cores and AVX2, 48 GB of RAM. Most of it on one day, 2026-12-20. R = tokens read a second, W = written a second. Each case says **why** it worked, so that you can judge whether it fits where you are.

## From search to engine

| Step | R | W |
|---|---:|---:|
| Engine as downloaded | 123 | 36 |
| Best settings | 131 | 36 |
| Own build after the first day | about 3,400 | 75 to 85 |

- **Search.** Someone with the same card and file reported R 730 to 830 and W 70 to 77; ours was at 123 and 36, so something had to be switched off. The code said what: the path that copies experts to the card was disabled for AMD cards.
- **Check the claim.** The best-known benchmark of that engine repeated the word "hello". That always hits the same few experts, so it was no target.
- **Settings.** Piece sizes from 256 to 4,096, 8 to 16 threads, less VRAM left free: 6% at most. The processor's share of the work was the limit, and no setting changes that.
- **Ruled out and forgotten.** The same search found a small unofficial engine at W 146. It needed Windows and AVX-512, so it was dropped, and not noted. A day later it ran on Linux with AVX2. Six days later we tried it: W 125 to 137, against 58 to 86 for ours after 71 rounds. The list with reasons in step 2 exists because of this.

## Work in the wrong place

- **Experts in RAM were calculated by the processor while reading.** Copying them to the card, with an own kernel for its matrix units (4 times faster than the engine's), and pieces of 2,048 to 4,096 tokens: R 121 to 515 to 775. A large piece needs each expert once for many tokens, so the copy pays off.
- **The other way round too:** an expert that only one or two tokens need isn't worth a copy. Those went back to the processor, which works at the same time.

## Waiting

- **Copy ahead.** The link stood still while the card worked, and the card while the link did. A thread that copies the next layers in advance: R up to 1,370.
- **Small things behind big ones.** Router results of a few KB waited behind 64 MB of experts in the same queue. An own stream for them: R +8 to 10% for a small change.
- **Swapping after a prompt blocked everything** for 0.5 to 1.5 s, a fifth of a short prompt. Now it happens between written tokens, in the background.

## What is in VRAM

- **A fixed list of popular experts failed.** It looked good on the sample, because the sample was 99% Python. On other text only 28% of the needed experts were on the card.
- **Swapping by what this text uses** worked: hits 28% to about 65%, W from about 33 to between 53 and 62.
- **Find memory nobody needs.** Scratch areas were three times what this card needs, and layers that never run at the same time each had their own work area. One shared area made room for pieces of 12,288 tokens: R 2,670 to 3,030.
- **The bill for a feature.** Two conversations of 300,000 tokens left 3,864 experts on the card; four slots with a million tokens in all left 2,884. The other engine takes context memory only when it's used and had 5,038.

## Work that isn't needed

- **87% of the middle values of an expert are zero.** The idea came from an issue on the engine's page. With the matrix stored by column, the processor skips them: 1.45 times faster on its part, stories from W 51 to 67.
- **The same trick on the card** brought only 1.5 to 3%, half of what the test of a single layer promised. The same idea has a different worth in a different place.

## Kernels for this card

- **A library reached 45 to 71 TFLOPS** on this model's sizes, the matrix units can do 115. An own kernel got up to 90. In the whole engine that was a few percent: by then it wasn't the limit any more.
- **The first test of it was empty:** the new code was never reached, both runs used the library. Since then every new path has a line in the log and a test that fails when it doesn't run.
- **A kernel that read past its buffer** hung the card, because a step size was written in as a fixed number in one place. The unit test ran without the model loaded, so nothing else was harmed.

- **How far down it went.** The processor's part: the inner loop in AVX2 by hand, the matrix turned to columns so that zeros cost nothing, each thread taking a block that fits its cache: 96 to 75 to 51 µs for one expert. Eight threads were as fast as thirteen, so by then the RAM was the limit.
- **Looking for microseconds.** An empty step on the card costs 4 µs through the driver's library. A small program that wrote the packets into the card's queue itself showed 2 µs as the least the card can do. Half a day would have saved 0.3 ms of 12, so it stayed an experiment, but now the number is known.
- **A guess about the hardware, corrected.** Loads from addresses that weren't aligned looked like the brake. The compiler had already merged them, and the "better" layout was slower.
- **The profile of the other engine** (on the same machine): the card waits for the processor 28 to 33% of the time while it reads; one expert takes 82 µs where our loop took 51, each by its own engine's timer, so that has to be checked side by side first. And a pass with everything on the card takes 8.3 ms, while its kernels alone add up to 5.7. Two clear targets, found in six minutes.

## Several at once

- **One pass for two writers:** they share matrices, router and experts. Together 71 to 96.
- **Guess from earlier text:** when the last 6 tokens appeared before, guess that the same words follow. Edits of code +80%, everything else within 2%. After 3 tokens it guessed too often and stories got slower.
- **The draft head was dropped:** +4% at best, below the 10% set beforehand. A guess cost 1.6 ms, and a pass with two tokens half as much again as one with one. In the other engine guessing brings about 20% with the same model. So it was the version, not the idea.

## Quality

- **6 bits instead of 8 for the layers that are always used:** 9% faster for one writer. Accepted after a text score, 240 problems, hidden codes and two conversations at once, with the marks set before. 5 bits and lower: no, the person's decision.
- **Predicting which experts come next** and running those instead of the right ones was ruled out from the paper alone: 14% faster, and one model fell from 0.95 to 0.58 on a maths test.

## Under the engine

- **A link that says x16 and is x4.** The card reports the link to its own bridge. Measured: 7.1 GB/s. The first estimate of the ceiling was void, and it changed the plan: everything after was about sending less.
- **A pause of one second in some runs.** It wasn't the engine: Linux moved memory around in the background, and the driver stopped the card meanwhile. Two workarounds in the engine cost as much as they brought; one system setting solved it, after the person agreed.
- **The walls and the guard both earned their place.** The memory limit ended a run that wanted more RAM than there was, and the guard stopped a test that had hung the card. The machine stayed reachable each time.
- **Heat** wasn't the limit, but the memory of the card came close to its limit. The watchdog watches it apart from the hotspot.

## Bugs that speed brought

- **Two conversations and one flag.** "A prompt is being read" was a yes or no. With two prompts taking turns, the first to finish cleared it, and a background swap wrote over the other's buffers. Every part had passed its tests alone. Hence the check with two at once, and a mode that compares every swapped expert with the file.

## Rounds that weren't worth it

Fewer launches per layer: 2.4%. Columns in VRAM: 1.5 to 3%. Own packets in the card's queue: 0.3 ms of 12, not built. Lending buffers to experts: nothing for one writer, +6% for two. Each was right by itself. But meanwhile nobody looked around, and another design was already half as fast again.
