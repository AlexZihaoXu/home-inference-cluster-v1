import { describe, expect, test } from "bun:test";
import { WIDGET_SAMPLES } from "../../../dev/widget-samples.ts";
import { canRun, run } from "./automaton";
import { describe as inWords, parseFlow, parseMachine, parseSequence, parseTree, splitLabels, type Graph } from "./graph";
import { layoutGraph, layoutSequence, layoutTree, type Layout, type Size } from "./layout";

const edges = (g: Graph) => g.edges.map((e) => `${g.nodes[e.from]!.id}>${g.nodes[e.to]!.id}${e.labels.length ? `:${e.labels.join("|")}` : ""}`);

describe("state machines", () => {
  test("states, several labels, start and accepting", () => {
    const g = parseMachine("q0 -> q0: a, b\nq0 -> q1: a\nq0 -> q1: c\n% no\n\nq1 → q2: eps", "q0", "q1, {q2}");
    expect(edges(g)).toEqual(["q0>q0:a|b", "q0>q1:a|c", "q1>q2:ε"]);
    expect(g.nodes.map((n) => [n.id, !!n.start, !!n.double])).toEqual([["q0", true, false], ["q1", false, true], ["q2", false, true]]);
  });
  test("other ways to write it", () => {
    expect(edges(parseMachine("A --> B: go\nB --> C\nC -> A : back;", "", ""))).toEqual(["A>B:go", "B>C", "C>A:back"]);
    const m = parseMachine("[*] --> Still\nStill --> Moving: push\nMoving --> [*]", "", "");
    expect(m.nodes.map((n) => [n.id, !!n.start, !!n.double])).toEqual([["Still", true, false], ["Moving", false, true]]);
    expect(edges(parseMachine("a -> b -> c: x", "", ""))).toEqual(["a>b:x", "b>c:x"]);
    expect(parseMachine('"start here" -> done: x', "", "").nodes.map((n) => n.label)).toEqual(["start here", "done"]);
  });
  test("labels", () => {
    expect(splitLabels("a, b")).toEqual(["a", "b"]);
    expect(splitLabels(",")).toEqual([","]);
    expect(splitLabels("epsilon")).toEqual(["ε"]);
    expect(splitLabels("SYN + ACK")).toEqual(["SYN + ACK"]);
    expect(splitLabels("0 | 1")).toEqual(["0", "1"]);
  });
  test("without a start the first state starts", () => expect(parseMachine("x -> y: a", "", "y").nodes[0]!.start).toBe(true));
});

describe("running them", () => {
  const nfa = parseMachine("q0 -> q0: a, b\nq0 -> q1: a\nq1 -> q2: b\nq2 -> q3: b", "q0", "q3");
  test("an NFA for (a|b)*abb agrees with the regular expression", () => {
    for (let n = 0; n < 1024; n++) {
      const s = n.toString(2).slice(1).replace(/0/g, "a").replace(/1/g, "b");
      expect(run(nfa, s).accepted).toBe(/^[ab]*abb$/.test(s));
    }
  });
  test("a DFA for multiples of three", () => {
    const g = parseMachine("q0 -> q0: 0\nq0 -> q1: 1\nq1 -> q2: 0\nq1 -> q0: 1\nq2 -> q1: 0\nq2 -> q2: 1", "q0", "q0");
    for (let n = 0; n < 500; n++) expect(run(g, n.toString(2)).accepted).toBe(n % 3 === 0);
  });
  test("ε-moves count before, between and after symbols", () => {
    const g = parseMachine("0 -> 1: ε\n1 -> 2: ε\n2 -> 2: a\n2 -> 3: ε", "0", "3");
    const t = run(g, "a");
    expect([...t.active[0]!].sort()).toEqual([0, 1, 2, 3]);
    expect([...t.active[1]!].sort()).toEqual([2, 3]);
    expect(t.accepted).toBe(true);
    expect(run(g, "").accepted).toBe(true);
    expect(run(g, "b").accepted).toBe(false);
    expect(run(g, "ba").active[2]!.size).toBe(0);
  });
  test("ε in a circle stops", () => expect(run(parseMachine("0 -> 1: ε\n1 -> 0: ε\n1 -> 2: a", "0", "2"), "a").accepted).toBe(true));
  test("ranges, any and other", () => {
    const g = parseMachine("s -> d: 0-9\nd -> d: [0-9]\nd -> x: other", "s", "d");
    expect(run(g, "42").accepted).toBe(true);
    expect(run(g, "4a").accepted).toBe(false);
    expect([...run(g, "4a").active[2]!]).toEqual([2]);
  });
  test("only machines over single symbols can run", () => {
    expect(canRun(nfa)).toBe(true);
    expect(canRun(parseMachine("A -> B: SYN", "A", "B"))).toBe(false);
    expect(canRun(parseMachine("A -> B", "A", "B"))).toBe(false);
    expect(canRun(parseMachine("A -> B: a", "A", ""))).toBe(false);
  });
});

describe("Mermaid flowcharts", () => {
  test("shapes and links", () => {
    const g = parseFlow('flowchart LR\nA[Start] --> B{x > 0?}\nB -->|yes| C(print x)\nB -- no --> D([End])\nC -.-> D\nD --- E[(Data)]\nstyle A fill:#fff\n%% note');
    expect(g.direction).toBe("right");
    expect(g.nodes.map((n) => [n.label, n.shape])).toEqual([["Start", "box"], ["x > 0?", "diamond"], ["print x", "round"], ["End", "round"], ["Data", "round"]]);
    expect(edges(g)).toEqual(["A>B", "B>C:yes", "B>D:no", "C>D", "D>E"]);
    expect(g.edges[3]!.dashed).toBe(true);
    expect(g.edges[4]!.plain).toBe(true);
  });
  test("brackets inside labels, quotes, line breaks, chains, &", () => {
    const g = parseFlow('A["arr[mid] == t?"] --> B[x = a[i]] --> C{a[i] < b[j]?}\nC & A --> D["one<br/>two"]\nE["say #quot;hi#quot;"]');
    expect(g.nodes.map((n) => n.label)).toEqual(["arr[mid] == t?", "x = a[i]", "a[i] < b[j]?", "one\ntwo", 'say "hi"']);
    expect(edges(g)).toEqual(["A>B", "B>C", "C>D", "A>D"]);
  });
  test("the model's own flowcharts are complete", () => {
    const src = WIDGET_SAMPLES.find((s) => s.key === "/graph")!.answer.match(/<graph>([\s\S]*?)<\/graph>/)![1]!;
    const g = parseFlow(src);
    expect(g.nodes.length).toBe(9);
    expect(g.edges.length).toBe(10);
  });
  test("messages to and fro between two things are a sequence", () => {
    const g = parseFlow('C[Client] -->|"1 SYN"| S[Server]\nS -->|"2 SYN-ACK"| C\nC -->|"3 ACK"| S');
    expect(g.sequence).toMatchObject({ sides: ["Client", "Server"], messages: [{ from: 0, to: 1, text: "1 SYN" }, { from: 1, to: 0 }, { from: 0, to: 1, text: "3 ACK" }] });
    expect(parseFlow("A --> B\nB --> A").sequence).toBe(null);
  });
  test("garbage doesn't throw", () => {
    for (const s of ["", "-->", "A -->", "A[", "A{{{", "A[x --> B", "--> B", "A -- --> B", "&&&", "A & & B", "|x|", "A --o B x--x C"]) parseFlow(s);
  });
});

test("sequences", () => {
  const s = parseSequence("participant C as Client\nC -> Server: SYN\nServer-->>C: SYN-ACK: seq=1\n1. C->>Server: ACK\nServer -> Server: wait\nnot a message\nC <- Server: bye");
  expect(s.sides).toEqual(["Client", "Server"]);
  expect(s.messages.map((m) => [m.from, m.to, m.text, m.dashed])).toEqual([[0, 1, "SYN", false], [1, 0, "SYN-ACK: seq=1", true], [0, 1, "ACK", false], [1, 1, "wait", false], [1, 0, "bye", false]]);
});

test("trees by indentation, bullets or drawn lines", () => {
  const t = (src: string) => edges(parseTree(src)).map((e) => e.replace(/\d+/g, (i) => parseTree(src).nodes[Number(i)]!.label));
  const want = ["E>E", "E>+", "E>T", "T>a"];
  const src = "E\n  E\n  +\n  T\n    a";
  expect(t(src)).toEqual(want);
  expect(t("- E\n  - E\n  - +\n  - T\n    - a")).toEqual(want);
  expect(t("E\n├── E\n├── +\n└── T\n    └── a")).toEqual(want);
  expect(parseTree("*\n  -\n  |").nodes.map((n) => n.label)).toEqual(["*", "-", "|"]);
});

// ---- the drawing itself ----

const text = (s: string, px = 14) => Math.max(...s.split("\n").map((l) => l.length)) * px * 0.55;
const sizesOf = (g: Graph): Size[] => {
  const pills = g.nodes.some((n) => n.shape === "circle" && text(n.label) > 40);
  return g.nodes.map((n) => (n.shape === "circle" && !pills ? { w: 52, h: 52 } : n.shape === "diamond" ? { w: text(n.label) * 1.3 + 40, h: 64 } : { w: text(n.label) + 30, h: 42 }));
};
const labelsOf = (g: Graph) => g.edges.map((e) => (e.labels.length ? { w: text(e.labels.join(", "), 13), h: 17 } : null));

/** Points along a path (M, L, C). */
function points(d: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let at: [number, number] = [0, 0];
  for (const m of d.matchAll(/([MLC])([^MLC]+)/g)) {
    const p = m[2]!.trim().split(/\s+/).map((x) => x.split(",").map(Number) as [number, number]);
    if (m[1] === "C") {
      const [a, b, c] = p as [[number, number], [number, number], [number, number]];
      for (let t = 0; t <= 1; t += 0.05) out.push([0, 1].map((k) => (1 - t) ** 3 * at[k]! + 3 * (1 - t) ** 2 * t * a[k]! + 3 * (1 - t) * t * t * b[k]! + t ** 3 * c[k]!) as [number, number]);
      at = c;
    } else {
      const to = p[0]!;
      if (m[1] === "L") for (let t = 0; t <= 1; t += 0.05) out.push([at[0] + (to[0] - at[0]) * t, at[1] + (to[1] - at[1]) * t]);
      at = to;
    }
  }
  return out;
}

const MACHINES: Record<string, Graph> = {
  "two states": parseMachine("a -> b: x", "a", "b"),
  "the reference (50)": parseMachine("0 -> 1: ε\n1 -> 1: a\n1 -> 2: b", "0", "2"),
  "(a|b)*abb": parseMachine("q0 -> q0: a, b\nq0 -> q1: a\nq1 -> q2: b\nq2 -> q3: b", "q0", "q3"),
  "div 3": parseMachine("q0 -> q0: 0\nq0 -> q1: 1\nq1 -> q2: 0\nq1 -> q0: 1\nq2 -> q1: 0\nq2 -> q2: 1", "q0", "q0"),
  "DFA for abb": parseMachine("A -> B: a\nA -> A: b\nB -> B: a\nB -> C: b\nC -> B: a\nC -> D: b\nD -> B: a\nD -> A: b", "A", "D"),
  Thompson: parseMachine("0 -> 1: ε\n0 -> 7: ε\n1 -> 2: ε\n1 -> 4: ε\n2 -> 3: a\n4 -> 5: b\n3 -> 6: ε\n5 -> 6: ε\n6 -> 1: ε\n6 -> 7: ε\n7 -> 8: a\n8 -> 9: b\n9 -> 10: b", "0", "10"),
  TCP: parseMachine(WIDGET_SAMPLES.find((s) => s.key === "/machine")!.answer.match(/CLOSED -> LISTEN[\s\S]*?(?=<\/machine)/)![0], "CLOSED", "CLOSED"),
  "TCP, as written another time": parseMachine("closed -> listen: passive open\nclosed -> syn_sent: active open\nlisten -> syn_received: SYN\nsyn_sent -> syn_received: SYN\nsyn_sent -> established: SYN + ACK\nsyn_received -> established: ACK\nestablished -> fin_wait_1: local close / FIN\nfin_wait_1 -> fin_wait_2: ACK\nfin_wait_1 -> closing: FIN\nfin_wait_1 -> time_wait: FIN + ACK\nfin_wait_2 -> time_wait: FIN\nclosing -> time_wait: ACK\nestablished -> close_wait: remote FIN\nclose_wait -> last_ack: local close / FIN\nlast_ack -> closed: ACK\ntime_wait -> closed: 2 MSL timeout", "closed", "closed"),
  "all to all": parseMachine(["a", "b", "c", "d"].flatMap((x) => ["a", "b", "c", "d"].map((y) => `${x} -> ${y}: ${x}${y}`)).join("\n"), "a", "d"),
};
const FLOWS: Record<string, Graph> = {
  "binary search": parseFlow(WIDGET_SAMPLES.find((s) => s.key === "/graph")!.answer.match(/<graph>([\s\S]*?)<\/graph>/)![1]!),
  loop: parseFlow("A[i = 0] --> B{i < n?}\nB -->|yes| C[print i]\nC --> D[i = i + 1]\nD --> B\nB -->|no| E([End])"),
  net: parseFlow("graph LR\nA[Client] --> B[Load balancer]\nB --> C[Web 1]\nB --> D[Web 2]\nC & D --> E[(Database)]"),
  apart: parseFlow("A --> B\nC --> D\nE"),
};

describe("layout", () => {
  const all: Array<[string, Graph, "right" | "down", boolean]> = [];
  for (const [k, g] of Object.entries(MACHINES)) all.push([`${k}, right`, g, "right", false], [`${k}, down`, g, "down", false]);
  for (const [k, g] of Object.entries(FLOWS)) all.push([`${k}, down`, g, "down", true], [`${k}, right`, g, "right", false]);
  for (const [name, g, direction, sideLoops] of all) {
    test(name, () => {
      const sizes = sizesOf(g);
      const labels = labelsOf(g);
      const l: Layout = layoutGraph({ graph: g, direction, nodes: sizes, labels, sideLoops });
      const box = (i: number, by = 0) => ({ x0: l.nodes[i]!.x - sizes[i]!.w / 2 + by, x1: l.nodes[i]!.x + sizes[i]!.w / 2 - by, y0: l.nodes[i]!.y - sizes[i]!.h / 2 + by, y1: l.nodes[i]!.y + sizes[i]!.h / 2 - by });
      type B = ReturnType<typeof box>;
      const hit = (a: B, b: B) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
      const nodes = g.nodes.map((_, i) => box(i));
      const texts = l.edges.flatMap((e, i) => (e.label ? [{ x0: e.label.x - labels[i]!.w / 2, x1: e.label.x + labels[i]!.w / 2, y0: e.label.y - 7, y1: e.label.y + 7 }] : []));
      expect(texts.length).toBe(labels.filter(Boolean).length);
      for (const b of [...nodes, ...texts]) {
        expect(b.x0).toBeGreaterThanOrEqual(-0.5);
        expect(b.y0).toBeGreaterThanOrEqual(-0.5);
        expect(b.x1).toBeLessThanOrEqual(l.w + 0.5);
        expect(b.y1).toBeLessThanOrEqual(l.h + 0.5);
      }
      nodes.forEach((a, i) => nodes.slice(i + 1).forEach((b) => expect(hit(a, b)).toBe(false)));
      for (const t of texts) for (const b of nodes) expect(hit(t, b)).toBe(false);
      texts.forEach((a, i) => texts.slice(i + 1).forEach((b) => expect(hit(a, b)).toBe(false)));
      // No arrow runs through a label, its own or another's.
      l.edges.forEach((e) => {
        for (const [x, y] of points(e.path)) for (const t of texts) expect(x > t.x0 + 2 && x < t.x1 - 2 && y > t.y0 + 2 && y < t.y1 - 2).toBe(false);
      });
      // No arrow runs through a node that isn't its own.
      l.edges.forEach((e, i) => {
        for (const [x, y] of points(e.path)) {
          expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
          g.nodes.forEach((_, k) => {
            if (k === g.edges[i]!.from || k === g.edges[i]!.to) return;
            const b = box(k, 3);
            expect(x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1).toBe(false);
          });
        }
      });
      // The arrowheads touch their nodes.
      l.edges.forEach((e, i) => {
        const b = box(g.edges[i]!.to, -2);
        expect(e.tip.x > b.x0 && e.tip.x < b.x1 && e.tip.y > b.y0 && e.tip.y < b.y1).toBe(true);
      });
      // The same every time.
      expect(layoutGraph({ graph: g, direction, nodes: sizes, labels, sideLoops })).toEqual(l);
    });
  }
  test("the two arrows of a pair are two different curves", () => {
    const g = MACHINES["div 3"]!;
    const l = layoutGraph({ graph: g, direction: "right", nodes: sizesOf(g), labels: labelsOf(g) });
    const mid = (i: number) => points(l.edges[i]!.path)[10]![1];
    expect(Math.abs(mid(1) - mid(3))).toBeGreaterThan(12); // q0→q1 and q1→q0
  });
  test("a big graph is quick", () => {
    const g = parseMachine(Array.from({ length: 60 }, (_, i) => `s${i} -> s${(i * 7 + 3) % 40}: x${i}\ns${i % 40} -> s${(i + 1) % 40}: y`).join("\n"), "s0", "s1");
    const t = performance.now();
    layoutGraph({ graph: g, direction: "right", nodes: sizesOf(g), labels: labelsOf(g) });
    expect(performance.now() - t).toBeLessThan(3000);
  });
  test("trees: children in order, levels aligned, nothing overlaps", () => {
    const g = parseTree("E\n  E\n    T\n      F\n        identifier_one\n  +\n  T\n    T\n      F\n        identifier_two\n    *\n    F\n      c");
    const sizes = g.nodes.map((n) => ({ w: text(n.label), h: 19 }));
    const l = layoutTree(g, sizes);
    g.nodes.forEach((_, i) => g.nodes.forEach((__, j) => {
      if (i < j && Math.abs(l.nodes[i]!.y - l.nodes[j]!.y) < 1) expect(Math.abs(l.nodes[i]!.x - l.nodes[j]!.x)).toBeGreaterThanOrEqual((sizes[i]!.w + sizes[j]!.w) / 2);
    }));
    for (const e of g.edges) expect(l.nodes[e.to]!.y).toBeGreaterThan(l.nodes[e.from]!.y);
  });
  test("sequences fit the width, or as near as the names allow", () => {
    const s = parseSequence("Client -> Server: SYN (seq=x)\nServer -> Client: SYN-ACK (seq=y, ack=x+1) and a good deal more to say here\nServer -> Server: thinks");
    const wrap = (t: string, max: number) => t.split(" ").reduce<string[]>((o, w) => (o.length && text(`${o.at(-1)} ${w}`, 13) <= max ? [...o.slice(0, -1), `${o.at(-1)} ${w}`] : [...o, w]), []);
    const l = layoutSequence(s.sides.map((n) => ({ w: text(n) + 28, h: 36 })), s.messages, 320, (t) => text(t, 13), wrap);
    expect(l.w).toBeLessThanOrEqual(330);
    expect(l.messages[1]!.lines.length).toBeGreaterThan(1);
    l.messages.slice(1).forEach((m, i) => expect(m.from.y).toBeGreaterThan(l.messages[i]!.from.y));
  });
});

test("descriptions for screen readers", () => {
  expect(inWords(MACHINES["the reference (50)"]!, "machine")).toBe("State machine with 3 states: 0, 1, 2. Starts in 0. Accepting: 2. 0 to 1: ε. 1 to 1: a. 1 to 2: b.");
  expect(inWords(parseTree("a\n  b\n  c"), "tree")).toBe("Tree. a: b, c.");
});
