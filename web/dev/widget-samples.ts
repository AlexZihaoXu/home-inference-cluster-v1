// Sample answers with widgets for the mock node (INF-5). The ones marked "real" were written by the real
// model with an early version of the widget prompt (2026-12-22) and are kept word for word.

import type { Sample } from "./samples.ts";

const sample = (key: string, about: string, titles: string[], answer: string): Sample => ({ key, about, titles, think: ["A widget helps here."], answer, rotate: false });

export const WIDGET_SAMPLES: Sample[] = [
  sample("/widget", "a planner with a stepper, rows and a checklist (the real model's answer)", ["Sunday lamb roast"], `Use the counter to size it; I’d plan a bone-in leg at **400 g raw per person**, with dinner at 19:30.

<widget title="Sunday lamb roast">
  <stepper name="guests" label="People" value={6} min={1} max={20}/>
  <row label="Leg of lamb" value={num(guests * 0.4, 1) + " kg"}/>
  <row label="Potatoes" value={num(guests * 0.25, 1) + " kg"}/>
  <row label="Carrots" value={num(guests * 0.2, 1) + " kg"}/>
  <checklist>
    <item time="15:45" title="Prep the lamb">Rub with olive oil, garlic, rosemary, salt and pepper. Leave while you get organised.</item>
    <item time="16:15" title="Roast the lamb">Cook at 160°C/140°C fan, roughly 2½–3 hours for a 2 kg leg. Aim for 63°C in the thickest part for medium, then rest loosely covered for 30–45 minutes.</item>
    <item time="17:45" title="Prep the vegetables">Parboil and roughly up the potatoes; peel and chop the carrots.</item>
    <item time="18:30" title="Roast the vegetables">Potatoes at 200°C for 50–60 minutes; add the carrots for the final 35 minutes.</item>
    <item time="19:15" title="Gravy, carve, serve">Make gravy with the resting juices, stock and a splash of wine. Carve the lamb.</item>
  </checklist>
  <note>Assumes a bone-in leg and generous portions. The thermometer beats the clock—shift the vegetables if the lamb needs longer.</note>
</widget>`),
  sample("/calculator", "a retirement calculator with sliders (real)", ["Roth IRA growth"], `A **Roth IRA is a retirement account funded with after-tax money**. If you follow the withdrawal rules, your investments can grow **tax-free**, and qualified withdrawals are also **tax-free**.

The IRA itself isn’t an investment—you choose what to hold inside it, such as stock or bond funds.

## The basic process

1. **Contribute after-tax dollars.** You must have sufficient earned income, and income limits and the annual IRS contribution limit apply.
2. **Invest the money.** Dividends, interest, and capital gains grow without annual taxation inside the account.
3. **Take a qualified withdrawal later.** Generally, this requires being **59½ or older** and satisfying a separate **five-tax-year rule**.
4. **Owe no owner required minimum distributions.** The original account holder isn’t forced to take RMDs.

The five-year clock begins with the first tax year for which you contributed to **any Roth IRA**, even if that contribution was for a prior year.

## A simple example

Suppose you invest **$7,000 at the end of every year for 30 years**, earning an assumed **7% annually**:

- **Your contributions:** $210,000
- **Projected balance:** $661,226
- **Investment growth:** $451,226
- **Tax on a qualified withdrawal:** $0

<widget title="Roth IRA growth illustration">
  <stepper name="years" label="Years" value={30} min={1} max={50}/>
  <input type="number" name="annual" label="Annual contribution" value={7000}/>
  <slider name="returns" label="Annual return" value={7} min={0} max={12} step={0.5} unit="%"/>

  {@const r = returns / 100}
  {@const balance = r === 0 ? annual * years : annual * ((Math.pow(1 + r, years) - 1) / r)}

  <stat label="Projected balance" value={money(balance, 0)}/>
  <row label="Your contributions" value={money(annual * years, 0)}/>
  <row label="Investment growth" value={money(balance - annual * years, 0)}/>

  <note>Assumes end-of-year deposits and a constant annual return. Actual returns vary; taxes and fees are excluded.</note>
</widget>

## What you can withdraw early

- **Your own contributions:** Generally withdrawable anytime without tax or the early-withdrawal penalty.
- **Investment earnings:** A withdrawal before the qualified-withdrawal requirements are met may be **taxable**, and the **10% early-distribution additional tax** may also apply, subject to exceptions.
- Withdrawals follow special ordering rules; contributions are generally treated as withdrawn before earnings.

## Roth versus traditional IRA

| Feature | Roth IRA | Traditional IRA |
|---|---|---|
| Funding | After-tax money | Contributions may be tax-deductible |
| Qualified withdrawals | Tax-free | Usually taxed as ordinary income |
| Owner RMDs | None | Generally required when applicable rules begin |
| Main attraction | Tax-free growth and withdrawals | Potential tax deduction now |

High earners may be unable to contribute directly. A **backdoor Roth IRA** can sometimes work, but existing pre-tax IRA balances can trigger the pro-rata rule and create unexpected taxes.`),
  sample("/checklist", "a packing list to tick off (real)", ["October hiking kit"], `Assuming **cool, possibly wet October weather in the Northern Hemisphere**, with camping along the way:

<widget title="5-day October hiking kit">
  <checklist title="">
    <item title="20–30 L pack + rain cover">Carry only what you need.</item>
    <item title="Map, compass, offline map/GPS">Plus a written route plan.</item>
    <item title="Headlamp + spare batteries">Don’t rely on your phone.</item>
    <item title="First-aid kit, medications, blister care">Include any personal essentials.</item>
    <item title="Power bank + charging cable">Keep electronics dry.</item>
    <item title="Emergency bivy, whistle, fire starter">Compact backup safety gear.</item>
    <item title="Broken-in boots or trail shoes">Avoid testing new footwear.</item>
    <item title="Quick-dry hiking clothes">Bring hiking base layers.</item>
    <item title="Fleece or insulated jacket">For cold mornings and evenings.</item>
    <item title="Waterproof jacket and pants">Preferably with sealed seams.</item>
    <item title="Warm hat, gloves, extra socks">Add dry sleep clothes.</item>
    <item title="Sleeping bag + insulated pad">Rate the bag below the expected overnight low.</item>
    <item title="Tent, footprint, stakes">Omit if staying in huts or shelters.</item>
    <item title="Water bottles + filter/tablets">Carry enough capacity between sources.</item>
    <item title="Five days’ food + one emergency day">Choose high-energy, easy meals.</item>
    <item title="Stove, fuel, pot, lighter">Only if you’ll cook; know local fire restrictions.</item>
    <item title="Sunscreen, sunglasses, lip balm">October sun can still be strong.</item>
    <item title="Hygiene kit, trowel, sanitizer">Follow local toilet rules.</item>
    <item title="Trash bag">Pack out all waste.</item>
    <item title="Trekking poles — optional">Useful on steep or uneven terrain.</item>
    <item title="Food-storage equipment">Bear canister or hang where required.</item>
  </checklist>
</widget>

October conditions vary widely, so adjust the sleep system and layers to the **forecast overnight low**, and check local fire, weather, and food-storage rules.

Tell me your **region and camping vs. huts**, and I’ll tailor the quantities.`),
  sample("/grade", "an exam estimator: many sliders, derived values, a progress bar", ["Exam grade estimator"], `Set what you expect in each section; the grade follows.

<widget title="ECE 351 final exam">
  {@const s = [[mc, 17], [gp, 15], [ra, 13], [ll, 13], [od, 29], [gc, 13]]}
  {@const grade = sum(s.map(([p, w]) => p * w / 100))}
  <stat label="Predicted final exam grade" value={num(grade, 1) + "%"} tone={grade >= 70 ? "good" : grade >= 50 ? "warn" : "bad"}/>
  <progress value={grade} tone={grade >= 70 ? "good" : grade >= 50 ? "warn" : "bad"}/>
  <slider name="mc" label="Multiple choice" note="20 questions, concepts and labs" value={50} min={0} max={100} step={5} unit="%" detail={num(mc * 0.17, 1) + " / 17 pts"}/>
  <slider name="gp" label="Grammars and parsing" note="Grammar design, parse trees" value={50} min={0} max={100} step={5} unit="%" detail={num(gp * 0.15, 1) + " / 15 pts"}/>
  <slider name="ra" label="Regex and automata" note="NFA, DFA, minimization" value={50} min={0} max={100} step={5} unit="%" detail={num(ra * 0.13, 1) + " / 13 pts"}/>
  <slider name="ll" label="LL(1) proof" note="BNF, nullable, first, follow, predict" value={50} min={0} max={100} step={5} unit="%" detail={num(ll * 0.13, 1) + " / 13 pts"}/>
  <slider name="od" label="Optimization and dataflow" note="3AC, dataflow analyses" value={50} min={0} max={100} step={5} unit="%" detail={num(od * 0.29, 1) + " / 29 pts"}/>
  <slider name="gc" label="GC and visitor" note="Mark and sweep, visitor tracing" value={50} min={0} max={100} step={5} unit="%" detail={num(gc * 0.13, 1) + " / 13 pts"}/>
  <progress label="LL(1) proof" value={ll} target={100} note={"+" + num((100 - ll) * 0.13, 1) + " pts"}/>
  <note>The exam is 50% of the course mark.</note>
</widget>`),
  sample("/chart", "line, column and pie charts, parts, tabs, a table", ["Compounding, drawn"], `Compounding is slow at first and steep later. With $200 a month at 6%:

<widget title="Paid in and grown">
  <slider name="rate" label="Yearly return" value={6} min={0} max={12} step={0.5} unit="%"/>
  <choice name="years" label="Time" options={[10, 20, 30]} value={20}/>
  {@const m = rate / 1200}
  {@const after = y => m === 0 ? 2400 * y : 200 * ((1 + m) ** (12 * y) - 1) / m}
  <chart type="line" labels={range(0, years)} series={{"Balance": range(0, years).map(after), "Paid in": range(0, years).map(y => 2400 * y)}} unit="$"/>
  <split unit="$" parts={[{label: "Paid in", value: 2400 * years}, {label: "Growth", value: after(years) - 2400 * years}]}/>
</widget>

The same as columns, and as parts of a whole:

<widget title="Where a month goes">
  <tabs>
    <tab title="Columns">
      <chart type="bar" labels={["Rent","Food","Transport","Fun","Saved"]} series={{"This month": [1450, 520, 180, 260, 390], "Last month": [1450, 610, 150, 340, 250]}} unit="$"/>
    </tab>
    <tab title="Parts">
      <chart type="pie" labels={["Rent","Food","Transport","Fun","Saved"]} series={[1450, 520, 180, 260, 390]} unit="$"/>
    </tab>
    <tab title="Table">
      <table columns={["What","Cost","Verdict"]} rows={[["Rent", "$1,450", {text: "Fixed", tone: "muted"}], ["Food", "$520", {text: "Down", tone: "good"}], ["Fun", "$260", {text: "Down", tone: "good"}], ["Transport", "$180", {text: "Up", tone: "bad"}]]}/>
    </tab>
  </tabs>
</widget>`),
  sample("/bars", "comparison bars, ranges and pairs of numbers, without a card", ["Strata vs llama.cpp"], `Strata, for that machine: it's about **4.6× faster** at writing, because it keeps the busy experts in VRAM.

<widget>
  <bars title="Token generation (tokens/s)" data={[{label: "Strata", value: 41.6, tone: "good"}, {label: "llama.cpp", value: 9.1}]}/>
  <bars title="Prompt processing (tokens/s)" data={[{label: "Strata", value: 915.7, tone: "good"}, {label: "llama.cpp", value: 328}]}/>
  <stat label="Generation speedup" value={num(41.6 / 9.1, 2) + "×"} tone="good"/>
  <stat label="Prefill speedup" value={num(915.7 / 328, 2) + "×"} tone="good"/>
</widget>

A price range works the same way:

<widget>
  <bars unit="$" data={[{label: "Summer 2025", value: [100, 130], tone: "good"}, {label: "December 2026", value: [550, 750], tone: "bad"}]}/>
  <stat label="Approximate increase" value="+465%" tone="bad"/>
  <stat label="Midpoint" value="5.65×"/>
  <note>Before tax, from a few listings.</note>
</widget>

I'd still use llama.cpp for dense models or an odd GPU.`),
  sample("/diagram", "boxes in boxes with an arrow", ["Expert offloading"], `Layer offloading moves whole layers to the CPU. Expert offloading keeps attention on the GPU and only parks the experts that are rarely used.

<widget>
  <diagram caption="Expert-level placement, simplified.">
    <box title="System RAM: expert weights" count={24}/>
    <arrow label="Dynamic expert cache, CPU fallback" both tone="good"/>
    <box title="GPU / VRAM" tone="good" items={["Attention","Router","KV cache"]}>
      <box title="Frequently used experts" tone="good" count={8}/>
    </box>
  </diagram>
</widget>

That's why the PCIe link hurts less: small pieces cross it, and not often.`),
  sample("/machine", "two state machines to run, and TCP's (real)", ["Automata"], `This NFA accepts exactly the strings ending in **abb**. The loop handles \`(a|b)*\`, while the \`a\` transition to q1 nondeterministically starts the final **abb**.

<widget>
  <machine start="q0" accept="q3" input="aab">
q0 -> q0: a, b
q0 -> q1: a
q1 -> q2: b
q2 -> q3: b
  </machine>
</widget>

Assuming bits are read **left to right (most significant first)**, use three states tracking the remainder modulo 3. **q0 is the only accepting state.**

<widget title="DFA for binary numbers divisible by 3">
  <machine start="q0" accept="q0" input="1100">
    q0 -> q0: 0
    q0 -> q1: 1
    q1 -> q2: 0
    q1 -> q0: 1
    q2 -> q1: 0
    q2 -> q2: 1
  </machine>
</widget>

Here q0, q1, and q2 mean remainder **0, 1, or 2**. On input bit \`b\`, update the remainder as \`r = (2r + b) mod 3\`. Thus \`11\`, \`110\`, and \`1001\` are accepted; \`0\` and strings with leading zeros are also accepted.

Here’s the normal TCP lifecycle—three-way handshake, data transfer, then either active or passive close. RST and retransmission paths are omitted.

<widget title="TCP connection state machine">
  <machine start="CLOSED" accept="CLOSED">
CLOSED -> LISTEN: passive open
CLOSED -> SYN_SENT: active open
LISTEN -> SYN_RECEIVED: SYN
SYN_SENT -> SYN_RECEIVED: SYN
SYN_SENT -> ESTABLISHED: SYN + ACK
SYN_RECEIVED -> ESTABLISHED: ACK
ESTABLISHED -> ESTABLISHED: data
ESTABLISHED -> CLOSE_WAIT: FIN
CLOSE_WAIT -> LAST_ACK: FIN
LAST_ACK -> CLOSED: ACK
ESTABLISHED -> FIN_WAIT_1: FIN
FIN_WAIT_1 -> FIN_WAIT_2: ACK
FIN_WAIT_1 -> CLOSING: FIN
CLOSING -> TIME_WAIT: ACK
FIN_WAIT_1 -> TIME_WAIT: FIN + ACK
FIN_WAIT_2 -> TIME_WAIT: FIN
TIME_WAIT -> CLOSED: 2MSL timeout
  </machine>
</widget>`),
  sample("/graph", "a flowchart and a parse tree (real)", ["Binary search"], `For a sorted array, binary search works like this:

<widget>
<graph>
A[Start] --> B{low ≤ high?}
B -->|yes| C[mid = (low + high) / 2]
C --> D{arr[mid] = target?}
D -->|yes| E([Return mid])
D -->|no| F{target < arr[mid]?}
F -->|yes| G[high = mid - 1]
F -->|no| H[low = mid + 1]
G --> B
H --> B
B -->|no| I([Return -1])
</graph>
</widget>

With standard precedence, \`b * c\` groups first:

<widget>
  <tree>
    +
      a
      *
        b
        c
  </tree>
</widget>`),
  sample("/parts", "every widget part once", ["Every part"], `Every part once, for looking at them side by side.

<widget title="Inputs">
  <stepper name="n" label="People" note="Including you" value={4} min={1} max={12}/>
  <slider name="price" label="Budget" value={300} min={0} max={600} step={20} unit="$"/>
  <input type="number" name="bill" label="Bill" value={86.4} unit="$"/>
  <input type="date" name="day" label="Day" value="2026-12-31"/>
  <input name="who" label="Who's cooking?" placeholder="A name"/>
  <select name="room" label="Room" options={["Kitchen", "Garden", "Living room"]}/>
  <choice name="size" label="Size" options={["Small", "Medium", "Large"]} value="Medium"/>
  <switch name="veg" label="Vegetarian" value={true}/>
  <choice name="quiz" label="Which one holds the call stack?" options={["The heap, together with everything else", "The stack, one frame for each call", "The text segment"]}/>
  {#if quiz}
    <note tone={quiz.startsWith("The stack") ? "good" : "bad"}>{quiz.startsWith("The stack") ? "Right: a frame per call." : "Not quite: think of frames."}</note>
  {:else}
    <note>Pick one.</note>
  {/if}
  <row label="Each pays" value={money(bill / n, 2)}/>
  <row label="Day" value={date(day)}/>
  <row label="Order" value={size + (veg ? ", vegetarian" : "")} note={room}/>
  <button ask="Write an invitation for {n} people on {date(day)} in the {room}.">Write the invitation</button>
</widget>

<widget title="Results and lists">
  <grid columns={2}>
    <stat label="Current" value="37.3%"/>
    <stat label="After" value="74.5%" tone="good"/>
  </grid>
  <progress label="Storage" value={182} max={256} unit="GB"/>
  <note tone="warn">Nearly full: about two weeks at this pace.</note>
  <divider/>
  <section title="What happens when">
    <timeline>
      <item time="Mon" title="Order the parts">Two days with **normal** shipping.</item>
      <item time="Wed" title="Build it"/>
      <item time="Fri" title="Test and pack">Run it over night.</item>
    </timeline>
  </section>
  {#each ["Milk", "Bread", "Eggs"] as item, i}
    <row label="{i + 1}. {item}" value={["$2.10", "$3.50", "$4.20"][i]}/>
  {/each}
</widget>`),
  sample("/game", "an app: a playable console (real)", ["Retro console"], `<app title="Pixel Snake">
<style>
  .console {
    width: 100%;
    max-width: 400px;
    margin: 0 auto;
    padding: 16px;
    box-sizing: border-box;
    border: 2px solid var(--border);
    border-radius: 26px 26px 64px 26px;
    background: linear-gradient(145deg, #d8d4ca, #aaa79f);
    box-shadow: 0 12px 30px rgba(0,0,0,.28), inset 0 2px 2px rgba(255,255,255,.65);
    color: #292b2c;
    user-select: none;
    -webkit-user-select: none;
  }
  .brand {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin: 0 4px 12px;
    font: 900 15px/1 monospace;
    letter-spacing: 2px;
  }
  .brand small {
    color: #66645f;
    font-size: 8px;
    letter-spacing: 1px;
  }
  .power {
    display: inline-block;
    width: 7px;
    height: 7px;
    margin-right: 5px;
    border-radius: 50%;
    background: var(--good);
    box-shadow: 0 0 8px var(--good);
    vertical-align: 1px;
  }
  .bezel {
    padding: 10px;
    border: 2px solid #292b2c;
    border-radius: 12px 12px 30px 12px;
    background: #34373a;
    box-shadow: inset 0 2px 8px #17191a;
  }
  canvas {
    display: block;
    width: 100%;
    aspect-ratio: 1;
    border: 2px solid #11150f;
    border-radius: 4px;
    background: #07150f;
    image-rendering: pixelated;
  }
  .controls {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 116px;
    padding: 12px 4px 4px;
  }
  button {
    font: inherit;
    color: inherit;
    cursor: pointer;
    touch-action: none;
    -webkit-tap-highlight-color: transparent;
  }
  .dpad {
    display: grid;
    grid-template-columns: repeat(3, 34px);
    grid-template-rows: repeat(3, 34px);
    filter: drop-shadow(2px 3px 1px rgba(0,0,0,.35));
  }
  .dpad button {
    border: 1px solid #17191b;
    background: #35383b;
    color: #b9bdc0;
    font-size: 15px;
    line-height: 1;
    padding: 0;
  }
  .dpad button:active { background: #555a5e; }
  .dpad .up { grid-area: 1 / 2; border-radius: 5px 5px 0 0; }
  .dpad .left { grid-area: 2 / 1; border-radius: 5px 0 0 5px; }
  .dpad .center { grid-area: 2 / 2; background: #26282a; }
  .dpad .right { grid-area: 2 / 3; border-radius: 0 5px 5px 0; }
  .dpad .down { grid-area: 3 / 2; border-radius: 0 0 5px 5px; }
  .face {
    position: relative;
    width: 126px;
    height: 96px;
    transform: rotate(-16deg);
  }
  .round {
    position: absolute;
    width: 48px;
    height: 48px;
    border: 2px solid #63272d;
    border-radius: 50%;
    background: radial-gradient(circle at 35% 25%, #e66a70, #9d303b 70%);
    box-shadow: 2px 4px 0 #5c5b57;
    color: #fff1e8;
    font: 900 19px/1 monospace;
  }
  .round:active { transform: translateY(3px); box-shadow: 0 1px 0 #5c5b57; }
  .round.b { left: 4px; bottom: 0; }
  .round.a { right: 4px; top: 0; }
  .meta {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 2px 8px 8px;
  }
  .pill {
    padding: 5px 10px;
    border: 1px solid #77756f;
    border-radius: 10px;
    background: #66645f;
    box-shadow: 1px 2px 0 #444;
    color: #eeeae0;
    font: 700 8px/1 monospace;
    letter-spacing: 1px;
  }
  .pill:active { transform: translateY(2px); box-shadow: none; }
  .speaker {
    margin-left: auto;
    width: 66px;
    height: 14px;
    opacity: .45;
    background: repeating-linear-gradient(90deg, #383838 0 3px, transparent 3px 7px);
  }
  .help {
    margin-top: 8px;
    text-align: center;
    color: #55534f;
    font: 700 8px/1.5 monospace;
    letter-spacing: .4px;
  }
  @media (max-width: 350px) {
    .console { padding: 12px; }
    .controls { padding-left: 0; padding-right: 0; }
    .face { width: 112px; }
    .round { width: 43px; height: 43px; }
  }
</style>

<div class="console">
  <div class="brand">
    <span><span class="power"></span>PIXEL BOY</span>
    <small>8-BIT SYSTEM</small>
  </div>
  <div class="bezel">
    <canvas id="game" width="240" height="240" aria-label="Pixel Snake game screen"></canvas>
  </div>
  <div class="controls">
    <div class="dpad" aria-label="Direction pad">
      <button class="up" data-x="0" data-y="-1" aria-label="Up">↑</button>
      <button class="left" data-x="-1" data-y="0" aria-label="Left">←</button>
      <div class="center"></div>
      <button class="right" data-x="1" data-y="0" aria-label="Right">→</button>
      <button class="down" data-x="0" data-y="1" aria-label="Down">↓</button>
    </div>
    <div class="face">
      <button class="round b" id="bBtn" aria-label="B reset">B</button>
      <button class="round a" id="aBtn" aria-label="A start or pause">A</button>
    </div>
  </div>
  <div class="meta">
    <button class="pill" id="startBtn">START</button>
    <button class="pill" id="resetBtn">RESET</button>
    <div class="speaker"></div>
  </div>
  <div class="help">ARROWS / WASD TO MOVE · Z / SPACE TO START<br>X TO RESET</div>
</div>

<script>
(() => {
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const C = 12, N = 20;
  let snake, dir, queued, food, score, best = 0;
  let state = 'title', accumulator = 0, last = performance.now();
  let audio;

  function tone(freq, duration, type = 'square') {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = type;
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(.025, audio.currentTime);
      gain.gain.exponentialRampToValueAtTime(.0001, audio.currentTime + duration);
      osc.connect(gain);
      gain.connect(audio.destination);
      osc.start();
      osc.stop(audio.currentTime + duration);
    } catch (_) {}
  }

  function placeFood() {
    const free = [];
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        if (!snake.some(p => p.x === x && p.y === y)) free.push({x, y});
      }
    }
    food = free[Math.floor(Math.random() * free.length)] || {x: 0, y: 0};
  }

  function resetGame() {
    snake = [{x: 10, y: 10}, {x: 9, y: 10}, {x: 8, y: 10}];
    dir = {x: 1, y: 0};
    queued = {x: 1, y: 0};
    score = 0;
    accumulator = 0;
    placeFood();
  }

  function startGame() {
    resetGame();
    state = 'playing';
    tone(520, .08);
  }

  function showTitle() {
    resetGame();
    state = 'title';
  }

  function pressA() {
    if (state === 'title' || state === 'over') startGame();
    else if (state === 'playing') {
      state = 'paused';
      tone(260, .06);
    } else if (state === 'paused') {
      state = 'playing';
      last = performance.now();
      tone(520, .06);
    }
  }

  function turn(x, y) {
    if (state !== 'playing') return;
    if (x === -dir.x && y === -dir.y) return;
    if (x === dir.x && y === dir.y) return;
    queued = {x, y};
    tone(330, .025);
  }

  function endGame() {
    state = 'over';
    best = Math.max(best, score);
    tone(110, .25, 'sawtooth');
  }

  function step() {
    dir = queued;
    const head = {x: snake[0].x + dir.x, y: snake[0].y + dir.y};
    const eating = head.x === food.x && head.y === food.y;
    const outside = head.x < 0 || head.x >= N || head.y < 0 || head.y >= N;
    const body = eating ? snake : snake.slice(0, -1);
    if (outside || body.some(p => p.x === head.x && p.y === head.y)) {
      endGame();
      return;
    }
    snake.unshift(head);
    if (eating) {
      score++;
      tone(660 + Math.min(score * 8, 300), .05);
      placeFood();
    } else {
      snake.pop();
    }
  }

  function text(value, x, y, size, color, align = 'center') {
    ctx.fillStyle = color;
    ctx.font = \`bold \${size}px monospace\`;
    ctx.textAlign = align;
    ctx.fillText(value, x, y);
  }

  function draw() {
    ctx.fillStyle = '#07150f';
    ctx.fillRect(0, 0, 240, 240);
    ctx.strokeStyle = 'rgba(90,180,120,.07)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= N; i++) {
      ctx.beginPath(); ctx.moveTo(i * C, 0); ctx.lineTo(i * C, 240); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i * C); ctx.lineTo(240, i * C); ctx.stroke();
    }

    ctx.fillStyle = '#ff625f';
    ctx.fillRect(food.x * C + 2, food.y * C + 2, C - 4, C - 4);
    ctx.fillStyle = '#ffc0a8';
    ctx.fillRect(food.x * C + 3, food.y * C + 3, 3, 3);

    snake.forEach((p, i) => {
      ctx.fillStyle = i === 0 ? '#c4ff72' : '#55d68a';
      ctx.fillRect(p.x * C + 1, p.y * C + 1, C - 2, C - 2);
      if (i > 0) {
        ctx.fillStyle = 'rgba(5,60,35,.35)';
        ctx.fillRect(p.x * C + 4, p.y * C + 4, C - 8, C - 8);
      }
    });

    const h = snake[0], hx = h.x * C, hy = h.y * C;
    ctx.fillStyle = '#07150f';
    if (dir.x) {
      const ex = dir.x > 0 ? hx + C - 4 : hx + 2;
      ctx.fillRect(ex, hy + 3, 2, 2);
      ctx.fillRect(ex, hy + C - 5, 2, 2);
    } else {
      const ey = dir.y > 0 ? hy + C - 4 : hy + 2;
      ctx.fillRect(hx + 3, ey, 2, 2);
      ctx.fillRect(hx + C - 5, ey, 2, 2);
    }

    ctx.fillStyle = 'rgba(7,21,15,.88)';
    ctx.fillRect(3, 3, 76, 17);
    ctx.fillRect(164, 3, 73, 17);
    text('SCORE ' + String(score).padStart(2, '0'), 7, 15, 10, '#c4ff72', 'left');
    text('BEST ' + String(best).padStart(2, '0'), 237, 15, 10, '#c4ff72', 'right');

    if (state !== 'playing') {
      ctx.fillStyle = 'rgba(3,12,8,.76)';
      ctx.fillRect(0, 0, 240, 240);
      if (state === 'title') {
        text('PIXEL', 120, 76, 24, '#c4ff72');
        text('SNAKE', 120, 104, 30, '#c4ff72');
        text('A / SPACE TO START', 120, 145, 11, '#ffffff');
        text('ARROWS / WASD TO MOVE', 120, 166, 9, '#8fbca0');
        text('EAT · GROW · DON’T CRASH', 120, 187, 8, '#8fbca0');
      } else if (state === 'paused') {
        text('PAUSED', 120, 112, 25, '#c4ff72');
        text('A / SPACE TO RESUME', 120, 143, 10, '#ffffff');
      } else {
        text('GAME OVER', 120, 103, 23, '#ff8278');
        text('SCORE ' + score, 120, 133, 14, '#ffffff');
        text('A / SPACE TO RETRY', 120, 160, 10, '#c4ff72');
      }
    }
  }

  function loop(now) {
    const dt = Math.min(now - last, 100);
    last = now;
    if (state === 'playing') {
      accumulator += dt;
      const interval = Math.max(65, 130 - score * 2);
      while (accumulator >= interval && state === 'playing') {
        accumulator -= interval;
        step();
      }
    }
    draw();
    requestAnimationFrame(loop);
  }

  document.querySelectorAll('[data-x]').forEach(button => {
    button.addEventListener('pointerdown', e => {
      e.preventDefault();
      turn(Number(button.dataset.x), Number(button.dataset.y));
    });
  });
  document.getElementById('aBtn').addEventListener('pointerdown', e => { e.preventDefault(); pressA(); });
  document.getElementById('startBtn').addEventListener('pointerdown', e => { e.preventDefault(); pressA(); });
  const reset = e => { if (e) e.preventDefault(); showTitle(); };
  document.getElementById('bBtn').addEventListener('pointerdown', reset);
  document.getElementById('resetBtn').addEventListener('pointerdown', reset);

  window.addEventListener('keydown', e => {
    const k = e.key.toLowerCase();
    const directions = {
      arrowup: [0,-1], w: [0,-1],
      arrowdown: [0,1], s: [0,1],
      arrowleft: [-1,0], a: [-1,0],
      arrowright: [1,0], d: [1,0]
    };
    if (directions[k]) {
      e.preventDefault();
      turn(...directions[k]);
    } else if (k === ' ' || k === 'enter' || k === 'z') {
      e.preventDefault();
      if (!e.repeat) pressA();
    } else if (k === 'x' || k === 'b' || k === 'backspace') {
      e.preventDefault();
      if (!e.repeat) showTitle();
    }
  });

  resetGame();
  requestAnimationFrame(loop);
})();
</script>
</app>`),
  sample("/clipboard", "an app with a look of its own (real)", ["Bill splitter"], `Here’s a clipboard-style splitter—edit the names and prices, then tap initials to assign each item.

<app title="Party bill clipboard">
<style>
  .board{position:relative;padding:30px 9px 12px;background:var(--accent);border-radius:14px;box-shadow:0 8px 24px rgba(0,0,0,.25)}
  .clip{position:absolute;z-index:2;top:7px;left:50%;transform:translateX(-50%);width:116px;height:31px;border:2px solid var(--border);border-radius:8px 8px 5px 5px;background:var(--muted);box-shadow:inset 0 3px 0 rgba(255,255,255,.25)}
  .clip:after{content:"";position:absolute;top:5px;left:50%;transform:translateX(-50%);width:52px;height:8px;border-radius:5px;background:var(--border)}
  .paper{position:relative;padding:20px 15px 15px;background:var(--card);color:var(--text);border-radius:3px;transform:rotate(-.35deg);box-shadow:0 3px 8px rgba(0,0,0,.18)}
  header{text-align:center;border-bottom:2px dashed var(--border);padding-bottom:10px;margin-bottom:12px}
  .kicker{font-size:10px;letter-spacing:2px;font-weight:800;color:var(--muted)}
  h2{margin:3px 0;font-size:23px;line-height:1.1}
  header p{margin:4px 0 0;font-size:12px;color:var(--muted)}
  .label{display:flex;justify-content:space-between;gap:8px;margin:12px 0 6px;font-size:10px;font-weight:800;letter-spacing:1px;color:var(--muted)}
  .people{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:5px}
  .person input{width:100%;min-width:0;padding:5px 2px;text-align:center;font:inherit;font-size:11px;color:var(--text);background:transparent;border:0;border-bottom:1px dashed var(--border);outline:none}
  .item{padding:8px 0;border-top:1px dashed var(--border)}
  .item-top{display:flex;align-items:center;gap:6px}
  .item-name{flex:1;min-width:0;padding:4px 2px;font:inherit;font-size:14px;font-weight:700;color:var(--text);background:transparent;border:0;border-bottom:1px dashed var(--border);outline:none}
  .price{width:72px;padding:4px 2px;font:inherit;font-size:13px;text-align:right;color:var(--text);background:transparent;border:0;border-bottom:1px dashed var(--border);outline:none}
  .remove{width:26px;height:26px;padding:0;border:0;background:transparent;color:var(--muted);font-size:20px;cursor:pointer}
  .assign{display:flex;align-items:center;gap:5px;margin-top:7px}
  .assign>span{font-size:10px;color:var(--muted)}
  .person-toggle{width:34px;height:28px;margin-left:auto;padding:0;border:1px solid var(--border);border-radius:50%;background:var(--card);color:var(--muted);font-size:10px;font-weight:800;cursor:pointer}
  .person-toggle+.person-toggle{margin-left:0}
  .person-toggle[aria-pressed="true"]{background:var(--accent);border-color:var(--accent);color:var(--card)}
  .tip{margin:12px 0;padding:10px;background:var(--card);border:1px solid var(--border);border-radius:7px}
  .tip label{display:flex;justify-content:space-between;font-size:12px;font-weight:700}
  .tip input{width:100%;accent-color:var(--accent)}
  .totals{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:5px}
  .total{min-width:0;padding:7px 3px;text-align:center;border:1px solid var(--border);border-radius:6px}
  .total span{display:block;overflow:hidden;text-overflow:ellipsis;font-size:10px;color:var(--muted);white-space:nowrap}
  .total strong{display:block;margin-top:3px;font-size:13px}
  .math{margin:10px 0 2px;text-align:center;font-size:11px;color:var(--muted)}
  .grand{display:flex;justify-content:space-between;align-items:center;margin-top:5px;padding:10px 0;border-top:2px solid var(--text);border-bottom:2px solid var(--text);font-weight:800}
  .grand strong{font-size:22px}
  .add{width:100%;margin-top:12px;padding:9px;border:1px dashed var(--border);border-radius:6px;background:transparent;color:var(--text);font:inherit;font-size:12px;font-weight:700;cursor:pointer}
  .fine{margin:9px 0 0;text-align:center;font-size:10px;line-height:1.4;color:var(--muted)}
  input:focus-visible,button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
  @media(max-width:480px){
    .people{grid-template-columns:repeat(3,minmax(0,1fr))}
    .totals{grid-template-columns:repeat(2,minmax(0,1fr))}
    .paper{padding-left:12px;padding-right:12px}
  }
</style>
<div class="board">
  <div class="clip" aria-hidden="true"></div>
  <section class="paper" id="party">
    <header>
      <div class="kicker">PARTY TAB</div>
      <h2>Who had what?</h2>
      <p>Five people · one clipboard</p>
    </header>
    <div class="label"><span>THE FIVE</span><span>editable</span></div>
    <div class="people" id="people"></div>
    <div class="label"><span>DISHES & DRINKS</span><span>tap initials to split</span></div>
    <div id="items"></div>
    <div class="tip">
      <label for="tip">Tip <output id="tipOut">15%</output></label>
      <input id="tip" type="range" min="0" max="30" step="1" value="15">
    </div>
    <div class="totals" id="totals"></div>
    <div class="math" id="math"></div>
    <div class="grand"><span>Grand total</span><strong id="grand"></strong></div>
    <button class="add" id="add" type="button">+ Add dish or drink</button>
    <p class="fine">Each item is split equally among selected people. Tip follows each person’s subtotal.</p>
  </section>
</div>
<script>
  const names = ["Alex", "Blake", "Casey", "Devon", "Ellis"];
  let items = [
    {name:"Pizza", cents:1800, selected:[0,1,2,3,4]},
    {name:"Pasta", cents:1600, selected:[0,1,2]},
    {name:"Drinks", cents:1000, selected:[0,1,2,3,4]}
  ];
  let tip = 15;
  const esc = s => String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const money = cents => "$" + (cents / 100).toFixed(2);
  const initial = i => (names[i].trim()[0] || "P" + (i + 1)).toUpperCase();
  const peopleEl = document.getElementById("people");
  const itemsEl = document.getElementById("items");

  function renderPeople(){
    peopleEl.innerHTML = names.map((name,i) =>
      \`<div class="person"><input data-person="\${i}" aria-label="Person \${i+1} name" value="\${esc(name)}"></div>\`
    ).join("");
  }

  function renderItems(){
    itemsEl.innerHTML = items.map((item,row) => \`
      <div class="item" data-row="\${row}">
        <div class="item-top">
          <input class="item-name" aria-label="Item name" value="\${esc(item.name)}">
          <input class="price" aria-label="Item price" inputmode="decimal" value="\${(item.cents/100).toFixed(2)}">
          <button class="remove" type="button" aria-label="Remove \${esc(item.name)}">×</button>
        </div>
        <div class="assign">
          <span>Split with</span>
          \${names.map((_,i) => \`<button type="button" class="person-toggle" data-person="\${i}" aria-pressed="\${item.selected.includes(i)}" aria-label="Split with \${esc(names[i])}">\${initial(i)}</button>\`).join("")}
        </div>
      </div>\`).join("");
  }

  function calculate(){
    const subtotal = Array(5).fill(0);
    items.forEach(item => {
      const count = item.selected.length;
      const base = Math.floor(item.cents / count);
      const remainder = item.cents % count;
      item.selected.forEach((person,j) => subtotal[person] += base + (j < remainder ? 1 : 0));
    });
    const rawTips = subtotal.map(value => value * tip / 100);
    const tipParts = rawTips.map(value => Math.floor(value));
    const targetTip = Math.round(rawTips.reduce((a,b) => a+b, 0));
    let remainder = targetTip - tipParts.reduce((a,b) => a+b, 0);
    const order = rawTips.map((value,i) => ({i, fraction:value-Math.floor(value)})).sort((a,b) => b.fraction-a.fraction);
    for(let j=0; remainder>0; j++,remainder--){
      tipParts[order[j % 5].i]++;
    }
    return {subtotal, tipParts, totals:subtotal.map((value,i) => value+tipParts[i])};
  }

  function renderTotals(){
    const result = calculate();
    document.getElementById("totals").innerHTML = result.totals.map((total,i) =>
      \`<div class="total"><span>\${esc(names[i] || "Person "+(i+1))}</span><strong>\${money(total)}</strong></div>\`
    ).join("");
    const subtotal = result.subtotal.reduce((a,b) => a+b, 0);
    const tipTotal = result.tipParts.reduce((a,b) => a+b, 0);
    document.getElementById("math").textContent = \`Subtotal \${money(subtotal)} · \${tip}% tip \${money(tipTotal)}\`;
    document.getElementById("grand").textContent = money(subtotal + tipTotal);
  }

  function render(){ renderPeople(); renderItems(); renderTotals(); }

  peopleEl.addEventListener("input", event => {
    if(event.target.dataset.person === undefined) return;
    names[Number(event.target.dataset.person)] = event.target.value;
    renderTotals();
  });
  peopleEl.addEventListener("change", render);

  itemsEl.addEventListener("input", event => {
    const row = event.target.closest("[data-row]");
    if(!row) return;
    const item = items[Number(row.dataset.row)];
    if(event.target.classList.contains("item-name")) item.name = event.target.value;
    if(event.target.classList.contains("price")){
      const value = parseFloat(event.target.value);
      if(Number.isFinite(value) && value >= 0) item.cents = Math.round(value * 100);
    }
    renderTotals();
  });
  itemsEl.addEventListener("change", event => {
    if(event.target.classList.contains("price") || event.target.classList.contains("item-name")) render();
  });
  itemsEl.addEventListener("click", event => {
    const row = event.target.closest("[data-row]");
    if(!row) return;
    const index = Number(row.dataset.row);
    if(event.target.classList.contains("remove")){
      items.splice(index,1);
      render();
      return;
    }
    const toggle = event.target.closest(".person-toggle");
    if(toggle){
      const person = Number(toggle.dataset.person);
      const selected = items[index].selected;
      if(selected.includes(person)){
        if(selected.length === 1) return;
        items[index].selected = selected.filter(p => p !== person);
      }else{
        items[index].selected = [...selected,person].sort();
      }
      render();
    }
  });

  document.getElementById("tip").addEventListener("input", event => {
    tip = Number(event.target.value);
    document.getElementById("tipOut").textContent = tip + "%";
    renderTotals();
  });
  document.getElementById("add").addEventListener("click", () => {
    items.push({name:"New item",cents:0,selected:[0]});
    render();
    const inputs = itemsEl.querySelectorAll(".item-name");
    inputs[inputs.length-1].focus();
  });

  render();
</script>
</app>`),
  sample("/plot", "a parabola with sliders, its turning point and roots", ["Quadratic function"], `The three numbers do different jobs: **a** opens or closes the curve, **b** shifts it sideways, **c** moves it up and down.

<widget title="Play with the parabola">
  <slider name="a" label="a" value={1} min={-3} max={3} step={0.1}/>
  <slider name="b" label="b" value={-2} min={-5} max={5} step={0.5}/>
  <slider name="c" label="c" value={-3} min={-6} max={6} step={0.5}/>
  <formula>y = \${a}x^2 + \${b}x + \${c}</formula>
  <plot x={[-5, 5]} y={[-8, 8]}>
  f(x) = a*x^2 + b*x + c
  roots f
  extrema f
  </plot>
</widget>

It crosses the x-axis where y is 0.`),
  sample("/calculus", "a tangent at a point to drag, an area, poles", ["Derivative and integral"], `Drag the point along the curve: the slope of the line is the derivative there.

<widget title="Slope at a point">
  <plot x={[-4, 4]} y={[-5, 9]}>
  f(x) = x^3/3 - x + 1
  drag P = (1.5, f(1.5)) on f
  tangent f at P.x
  </plot>
  <row label="Slope at P" value={num(P.x^2 - 1, 2)}/>
</widget>

The area under it is the integral:

<widget>
  <plot x={[-1, 4]} y={[-1, 10]}>
  y = x^2 "y = x²"
  area x^2 from 0 to 3
  </plot>
</widget>

And between two curves:

<widget>
  <plot>
  f(x) = x + 2
  g(x) = x^2
  area f, g from -1 to 2
  intersections
  </plot>
</widget>`),
  sample("/poles", "curves with poles, jumps and pieces", ["Where functions break"], `Near 0 the curve runs off in both directions:

<widget>
  <plot x={[-5, 5]} y={[-5, 5]}>
  y = 1/x
  asymptote x = 0 "asymptote"
  </plot>
</widget>

The tangent does it again and again:

<widget>
  <plot x={[-2*pi, 2*pi]} y={[-4, 4]}>
  y = tan(x)
  y = sin(x) dashed
  </plot>
</widget>

And one in pieces:

<widget>
  <plot x={[-4, 5]} y={[-2, 6]}>
  y = {x < 0: -x, x < 2: x^2, 1}
  y = floor(x) - 1 for 3 <= x < 5
  </plot>
</widget>`),
  sample("/regions", "a system of inequalities, circles, a polar rose, a vector field", ["Curves of all kinds"], `Every point that fits all three lies where the colors overlap.

<widget title="System of inequalities">
  <plot x={[-2, 8]} y={[-2, 8]}>
  y <= -x + 6
  y > x/2 - 1
  x >= 0
  </plot>
</widget>

<widget>
  <plot>
  x^2/9 + y^2/4 = 1 "ellipse"
  (x - 1)^2 + y^2 < 1 "inside the circle"
  y = x/2 + 1
  intersections
  </plot>
</widget>

<widget title="Rose">
  <slider name="k" label="Petals" value={3} min={1} max={7} step={2}/>
  <plot>
  r = 3cos(k*theta)
  </plot>
</widget>

<widget>
  <plot x={[-4, 4]} y={[-3, 3]}>
  field (y, -x) "rotation"
  (2cos(t), 2sin(t)) for 0 <= t <= pi
  </plot>
</widget>`),
  sample("/circle", "the unit circle with a point to drag", ["Unit circle"], `Drag P around: its x is the cosine of the angle, its y the sine.

<widget title="Unit circle">
  <plot x={[-1.5, 1.5]} y={[-1.5, 1.5]}>
  circle (0, 0) 1
  drag P = (0.8, 0.6) on x^2 + y^2 = 1
  segment (0, 0) P "1"
  segment (P.x, 0) P "sin θ"
  segment (0, 0) (P.x, 0) "cos θ"
  angle (1, 0) (0, 0) P "θ"
  </plot>
  <stat label="cos θ" value={num(P.x, 3)}/>
  <stat label="sin θ" value={num(P.y, 3)}/>
</widget>`),
  sample("/geometry", "a right triangle with sliders, and angles", ["Pythagoras"], `In a right triangle the squares over the short sides add up to the square over the long one.

<widget title="Right triangle">
  <slider name="a" label="Side a" value={4} min={1} max={8} step={0.5}/>
  <slider name="b" label="Side b" value={3} min={1} max={8} step={0.5}/>
  <geometry>
  polygon A(0, 0) B(a, 0) C(0, b)
  angle B A C
  angle A B C
  angle A C B
  segment A B "a = {a}"
  segment A C "b = {b}"
  segment B C "c = {num(sqrt(a^2 + b^2), 2)}"
  </geometry>
  <formula>c = \\sqrt{\${a}^2 + \${b}^2} = \${num(sqrt(a^2 + b^2), 2)}</formula>
</widget>`),
  sample("/stats", "a bell curve, a scatter plot with a trend, a histogram", ["Distributions"], `About two thirds of all values lie within one standard deviation.

<widget title="IQ scores">
  <slider name="s" label="Standard deviations" value={1} min={0.5} max={3} step={0.5}/>
  <plot xlabel="IQ">
  f(x) = normal(x, 100, 15)
  area f from 100 - 15s to 100 + 15s "Share within {s}σ"
  </plot>
</widget>

<widget title="Hours studied and score">
  <plot x={[0, 9]} y={[40, 100]} xlabel="Hours" ylabel="Score">
  points (1, 52) (2, 55) (2.5, 61) (3, 58) (4, 68) (5, 71) (6, 74) (6.5, 83) (7, 80) (8, 91)
  trend
  </plot>
</widget>

<widget>
  <chart type="histogram" title="Heights in cm" series={[158, 162, 164, 165, 167, 168, 169, 170, 170, 171, 172, 172, 173, 174, 175, 176, 178, 180, 183, 188]}/>
</widget>`),
  sample("/numberline", "sets on a number line", ["Inequalities"], `Solving 2x + 1 > 5 gives x > 2, so everything to the right of 2, without 2 itself:

<widget>
  <numberline>
  x > 2
  -1 <= x < 1 "half open"
  x < -3 or x = 0
  </numberline>
</widget>`),
  sample("/decay", "applied graphs with units: decay and Ohm's law", ["Decay"], `Each half-life leaves half of what was there.

<widget title="Radioactive decay">
  <slider name="T" label="Half-life" value={5} min={1} max={12} unit="years"/>
  <formula>N(t) = 100 \\cdot 0.5^{t/\${T}}</formula>
  <plot x={[0, 30]} y={[0, 110]} xlabel="Years" ylabel="% left">
  N(t) = 100 * 0.5^(t/T)
  point (T, 50) "one half-life"
  point (2T, 25) "two"
  </plot>
</widget>

<widget title="Ohm's law">
  <slider name="V" label="Voltage" value={12} min={0} max={24} unit="V"/>
  <slider name="R" label="Resistance" value={4} min={1} max={20} unit="Ω"/>
  <formula>I = \\frac{V}{R} = \\frac{\${V}\\,\\text{V}}{\${R}\\,\\Omega} = \${num(V / R, 2)}\\,\\text{A}</formula>
</widget>`),
  sample("/quiz", "a quiz and flashcards", ["Photosynthesis quiz"], `Four questions, no rush.

<widget title="Photosynthesis">
  <quiz>
    <question ask="Where in the cell does photosynthesis happen?" options={["In the mitochondria", "In the chloroplasts", "In the nucleus"]} answer="In the chloroplasts">Chloroplasts hold the chlorophyll that catches the light.</question>
    <question ask="Which gas does a plant take in for it?" options={["Oxygen", "Nitrogen", "Carbon dioxide", "Hydrogen"]} answer="Carbon dioxide">It enters through the stomata, small openings in the leaf.</question>
    <question ask="What is $6 \\cdot 7$, the number of atoms it moves around, by the way?" options={["$36$", "$42$"]} answer="$42$">$6 \\cdot 7 = 42$.</question>
    <question ask="What does it release?" options={["Oxygen", "Methane"]} answer="Oxygen">It comes from splitting water.</question>
  </quiz>
</widget>

And three words to learn:

<widget title="Spanish">
  <flashcards>
    <card front="la manzana" back="the apple"/>
    <card front="el perro" back="the dog"/>
    <card front="la biblioteca" back="the library (not the bookshop, that's *la librería*)"/>
  </flashcards>
</widget>`),
  sample("/curves", "four curves that follow two sliders, for speed", ["Four curves"], `Move a slider and all four follow.

<widget title="Four curves">
  <slider name="a" label="a" value={1} min={-3} max={3} step={0.01}/>
  <slider name="k" label="k" value={2} min={0.5} max={6} step={0.01}/>
  <plot x={[-6, 6]} y={[-4, 4]}>
  f(x) = a*sin(k*x)
  g(x) = a*x^2/4 - k
  y = tan(k*x/2) "tan"
  x^2/k + y^2 = 4*abs(a) + 1
  area f, g from -1 to 1
  intersections f g
  </plot>
</widget>`),
  sample("/brokenplot", "a graph with lines that can't be read", ["Partly broken"], `<widget>
  <plot x="-5..5" y="-4 to 6">
  y = x^2 - 2
  y = +* x
  circle (0, 0)
  y = q*x
  point (1, -1) "A"
  </plot>
</widget>

<widget>
<graph>
y = 2x + 1
</graph>
</widget>`),
  sample("/brokenwidget", "mistakes of every kind; must stay readable", ["Broken widget"], `This one is full of mistakes, and should still be readable.

<widget title="Broken on purpose" color="red">
  <slidr name="x" value={3}/>
  <slider name="a" label="Amount" value="lots" min={0} max={10}/>
  <row label="No such name" value={nothing * 2}/>
  <row label="Bad expression" value={1 +* 2}/>
  <row label="Still fine" value={a + 1}/>
  <chart type="line"/>
  <stat label="Escape" value={"".constructor.constructor("return 1")()}/>
  {#if a >}
    <note>Never shown.</note>
  {/if}
  <marquee>Text in an unknown tag stays.</marquee>
  <note tone="loud">A tone that doesn't exist.</note>

After the widget that was never closed.`),
  sample("/hangwidget", "tags in code stay code; an app that freezes when asked to", ["Endless loop"], `A widget in a code block is code:

\`\`\`html
<widget title="Not drawn">
  <slider name="x" value={3}/>
</widget>
\`\`\`

And in the middle of a line, <widget> is just a word. This one hangs:

<app title="Endless loop">
<p>Press the button and it never comes back.</p>
<button class="primary" onclick="for(;;){}">Freeze</button>
</app>`),
  sample("/map", "a day in Lisbon on a map that an input changes, and maps with places that aren't any", ["A day in Lisbon"], `Two short walks, both downhill. Take tram 28 up first.

<widget title="Two walks in Lisbon">
  <choice name="walk" label="Walk" options={["Alfama","Belém"]} value="Alfama"/>
  {@const stops = walk === "Alfama"
    ? [{at: [38.7139, -9.1335], label: "Castelo de São Jorge", tone: "good"}, {at: [38.7119, -9.1300], label: "Portas do Sol"}, {at: [38.7098, -9.1326], label: "Sé de Lisboa"}, {at: [38.7075, -9.1364], label: "Praça do Comércio"}]
    : [{at: [38.6979, -9.2068], label: "Jerónimos Monastery", tone: "good"}, {at: [38.6936, -9.2057], label: "Padrão dos Descobrimentos"}, {at: [38.6916, -9.2160], label: "Belém Tower"}]}
  <map caption="Straight lines between the stops, not the streets." markers={stops} line/>
  <row label="Stops" value={stops.length}/>
</widget>

The whole town with a circle, longitude first by mistake, and one stop without a place:

<widget>
  <map markers={[{at: [139.7671, 35.6812], label: "Tokyo Station", tone: "bad"}, {label: "Hotel", at: "near the station"}]} circles={[{at: [139.7671, 35.6812], km: 5, tone: "info"}]}/>
</widget>

And one with nothing that can be shown:

<widget>
  <map markers={[{label: "Atlantis", at: [512, 900]}]}/>
</widget>`),
  sample("/manymaps", "fourteen maps in one answer, also across the edge of the world", ["Cities of the world"], `Fourteen places, one map each.

${([["Paris", 48.8584, 2.2945], ["Rome", 41.8902, 12.4922], ["Cairo", 29.9792, 31.1342], ["Sydney", -33.8568, 151.2153], ["Rio de Janeiro", -22.9519, -43.2105], ["Athens", 37.9715, 23.7257], ["Istanbul", 41.0086, 28.9802], ["Agra", 27.1751, 78.0421], ["Beijing", 39.9163, 116.3972], ["Cusco", -13.1631, -72.545], ["Reykjavík", 64.1417, -21.9267], ["Cape Town", -33.9628, 18.4098]] as const).map(([name, lat, lon]) => `### ${name}\n\n<widget>\n  <map markers={[{at: [${lat}, ${lon}], label: "${name}"}]} zoom={${lat > 40 ? 11 : 6}}/>\n</widget>`).join("\n\n")}

### Over the date line

<widget>
  <map markers={[{at: [-18.1416, 178.4419], label: "Suva"}, {at: [-13.8333, -171.7667], label: "Apia"}, {at: [-21.1394, -175.2018], label: "Nukuʻalofa"}]} line/>
</widget>

### Around the world

<widget>
  <map markers={[{at: [51.5007, -0.1246], label: "London"}, {at: [40.6892, -74.0445], label: "New York"}, {at: [35.6595, 139.7005], label: "Tokyo"}, {at: [-33.8568, 151.2153], label: "Sydney"}, {at: [-33.9628, 18.4098], label: "Cape Town"}]}/>
</widget>`),
];
