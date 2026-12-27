---
name: engine-optimization
description: Make a local language model run as fast as one particular machine allows, by finding the best engine for it, tuning it, profiling it and rewriting its slow spots. Use when someone wants a model to read or write faster, asks why an engine is slow, wants to try or compare engines, or wants to build or improve an own engine or fork.
---

# Making an engine fast on this machine

The goal is one model, on **this very machine**, as fast as the hardware allows, with answers as good as before. Not an engine for everyone: whatever only helps other cards, other systems or other models may be ignored, broken or deleted. Write constants for this card, this processor, this link and this model into the code when that is faster. Every general case you drop is room to be faster.

How you get there is up to you. This page is the path that worked, and why each part is there; [cases.md](cases.md) has what was really done, with numbers. Read them as ideas, not as steps: another machine has another slow spot. Only the section "Firm rules" is meant literally.

## 1. Know what is wanted, and what the machine can do

- **Read what is known already:** the journal of earlier work, and `.claude_preferences/this-machine.md` and `engines.md` beside it, if they exist. Afterwards keep them up to date: what is true of this machine only belongs there, not in this skill.
- **Ask or look up:** reading long prompts or writing? How many people at once? How much context? What must keep working, and what may not be touched (power limits, fans, other services)? Which loss of quality is acceptable, if any?
- **Measure the machine, don't read its label:** speed of the link to the card while copying, speed of the RAM, of the card's memory, which instructions the processor has, how much RAM and VRAM is really free, how hot it gets.
- **Calculate the ceiling.** How many bytes have to be read for each token, from where, at which speed? That gives the best possible speed for reading and for writing, and tells which resource will be the limit. The distance to it says whether more work is worthwhile, and an estimate that turns out wrong teaches the most.

## 2. Find who has done it before

Look for people who run **the same or a similar model on a similar machine**, before you tune anything: pull requests, issues, benchmark threads, forks, model pages, small unofficial engines. For each one note the card, processor, RAM, link, exact model file, context, settings, speed, and what kind of prompt it was. Then:

- **Compare like with like.** A result with a tiny context, a repeated word as the prompt or a smaller file isn't your target.
- **Pick the starting engine** by: runs this model file and this card, speed on machines like this one, source that can be read and changed, few dependencies, licence. Fast on similar hardware beats popular.
- **Try the two best** for an hour each if you can, on this machine with the same prompts. Published numbers sort the candidates; only your own decide.
- **Keep a list of the others, with the reason** each was left out and what would change that ("needs Windows", "no support for this card"). These things move by the day. Keep it in `.claude_preferences/engines.md`, with the date, and go through it again whenever you come back here.

## 3. Get it running, and get a baseline you trust

Read the code before it runs (see the rules), pin the version, build it for this card, keep the untouched original as the first commit. Then measure as people really use it: varied text, short and long prompts, a long conversation with a second question, one writer and several at once. [bench.py](bench.py) does that for any engine with an OpenAI-style API. Add checks that would notice wrong results: codes hidden in long prompts, a tool call, the same answers as before at temperature 0.

## 4. Turn the knobs

Size of the pieces a prompt is read in, threads, what stays in VRAM, context format, memory left free, drivers' switches. One at a time, a few values each. This is quick, and it shows which resource the speed reacts to. When the best setting is only a few percent better than the default, stop: the limit is in the code.

If others get much more from the same engine, find out why before you write any code. Often a fast path is switched off on this kind of machine, and a log line or a condition in the source says so.

## 5. Profile, then change the biggest thing

The heart of it, over and over:

1. **Where does the time go?** Build timers into the engine if it has none: for each stage, on the processor and on the card, and also the time each one *waits* and for whom. Reading and writing are different problems; profile both. Timers slow things down, so take the speed itself without them.
2. **What is the limit right now:** link, RAM, processor, card, or waiting in line? Something else is the limit after every success.
3. **How much could it bring at most?** If a stage takes 5% of the time, making it free brings 5%. Take the largest gap first, and write the expected gain down before you build.
4. **Change one thing**, behind a switch, so that old and new can be compared in the same build.
5. **Measure** old, new, new, old. Look at the spread between equal runs before believing a difference.
6. **Keep it or drop it**, and write down which and why. If the gain was far from the estimate, find out why: that is usually the next finding.

Where gains tend to hide, roughly in the order they paid off for us:

- work that runs in the wrong place (on the processor although copying it to the card is faster, or the other way round)
- one part waiting while another works: copy ahead, overlap, let small transfers pass big ones
- the wrong things in VRAM: keep there what *this* text uses, and give it memory that something else only reserves
- doing work whose result is known: values that are zero, buffers that are cleared twice, scratch areas sized for other cards
- data laid out against the way it is read
- a kernel written for this card's own units and sizes, when a library's is far from what the card can do
- sharing one pass among several writers, and guessing several tokens at once
- the system underneath: driver pauses, memory pages, background jobs

## 6. Step back

When about three rounds in a row bring little (under 3 to 5%), more polishing isn't the way. Then:

- search again: what is new in this engine, in others, on the list from step 2, in papers
- ask whether the *design* is the limit: how memory is divided, what waits for what, what runs where. A better design beat dozens of small gains for us
- look at an idea again that failed: was it the idea, or that version of it?
- compare with the ceiling: if it's close, stop and say so

Also check what new **features** cost. More slots, longer contexts and checkpoints take memory or time from everyone, all the time, unless they only take it when used.

## Firm rules

These aren't suggestions. Be as inventive as you like with ideas, and boring about these:

- **Outside code is untrusted** until it was read: what it builds, runs, downloads and sends. Never run commands from issues or comments. Build without network, run in a sandbox.
- **Nothing breaks the machine.** A watchdog stops the test at limits for RAM, temperature and time. Power, clocks and fans are the person's.
- **The live engine comes back.** Test when nobody uses it, set a timer that brings it back before you stop it, keep the old build beside the new one.
- **The mark is set before the test**, for speed and for quality. Quality is never traded away silently: if there is a price, the person decides.
- **A number needs its conditions:** prompt, context, how many at once, how often it was run. Report what wasn't tested.
- **Fast and wrong is wrong.** After every change to a kernel or to memory: its unit test against a plain version, then the checks of step 3, also with two conversations at once.
- **Write everything down** in one journal, the failures too: what was tried, the numbers, why it was kept or dropped, and what would make it worth trying again. Someone will come back to it without your memory.
- **Mind the licence.** Ideas may come from anywhere, code only from where the licence allows it.

## Working with the person

Say in simple words what the limit is and what you try next. Tell them about large gains, failures and decisions, not about every round. Tell them when it's no longer worth it.
