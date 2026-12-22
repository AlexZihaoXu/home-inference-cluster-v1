// Places the nodes and arrows of a diagram (INF-5). No DOM here: sizes come in, coordinates go out.
//
// A layered layout (Sugiyama's method, for small graphs):
//   1. arrows that would close a cycle are turned around, so the rest flows one way;
//   2. every node gets a rank; between two ranks of nodes is a rank for labels;
//   3. an arrow becomes a chain of stops, one in each rank it passes. A stop has the size of the
//      arrow's label (or of a thin line), so arrows and labels get room of their own and never run
//      through a node;
//   4. the order inside each rank is improved until fewer lines cross;
//   5. positions: each rank is moved toward its neighbours as far as the distances allow, and lines that
//      are nearly straight are made straight.
// "main" is the direction of flow (right, or down), "cross" the other one.

import type { Graph } from "./graph";

export interface Size {
  w: number;
  h: number;
}
export interface LayoutInput {
  graph: Graph;
  direction: "right" | "down";
  /** The size of each node. */
  nodes: Size[];
  /** The size of each edge's label; null without one. */
  labels: Array<Size | null>;
  /** Back arrows of a flowchart leave and arrive at the side of the boxes. */
  sideLoops?: boolean;
}
export interface Point {
  x: number;
  y: number;
}
export interface PlacedEdge {
  path: string;
  /** The arrowhead's tip and the direction it points in (radians). */
  tip: Point & { angle: number };
  /** The centre of the label. */
  label: Point | null;
}
export interface Layout {
  w: number;
  h: number;
  /** The centre of each node. */
  nodes: Point[];
  edges: PlacedEdge[];
  /** The arrow into the start state: from and to. */
  start: Array<{ from: Point; to: Point }>;
}

/** An item in a rank: a node, or a stop of an edge. */
interface Item {
  node: number; // -1 for a stop
  edge: number; // -1 for a node
  rank: number;
  /** Room needed before and after the anchor, across the flow. */
  before: number;
  after: number;
  /** Length along the flow. */
  size: number;
  pos: number;
  label: boolean;
}

const GAP = 22; // between items of a rank
const LINE = 5; // half the room of a line
const BOW = 10; // the same for one of a pair
export const ARROW = 9; // length of an arrowhead
const START = 34;
const CORNER = 12;
const LOOP = 30; // how far a self-loop stands out

/** Feedback edges by depth-first search from the start: those that point back to what's still open. */
function backEdges(g: Graph): boolean[] {
  const back = g.edges.map(() => false);
  const state = g.nodes.map(() => 0);
  const out = g.nodes.map(() => [] as number[]);
  g.edges.forEach((e, i) => e.from !== e.to && out[e.from]!.push(i));
  const visit = (n: number) => {
    state[n] = 1;
    for (const i of out[n]!) {
      const to = g.edges[i]!.to;
      if (state[to] === 1) back[i] = true;
      else if (state[to] === 0) visit(to);
    }
    state[n] = 2;
  };
  const inDeg = g.nodes.map(() => 0);
  for (const e of g.edges) if (e.from !== e.to) inDeg[e.to]!++;
  const order = g.nodes.map((_, i) => i).sort((a, b) => Number(!!g.nodes[b]!.start) - Number(!!g.nodes[a]!.start) || Number(inDeg[a]! > 0) - Number(inDeg[b]! > 0) || a - b);
  for (const n of order) if (!state[n]) visit(n);
  return back;
}

/** A rank per node: as early as its arrows allow, then moved to where its arrows are shortest. */
function ranks(n: number, links: Array<[number, number]>): number[] {
  const rank = new Array<number>(n).fill(0);
  for (let pass = 0; pass < n; pass++) {
    let moved = false;
    for (const [a, b] of links) {
      if (rank[b]! < rank[a]! + 1) {
        rank[b] = rank[a]! + 1;
        moved = true;
      }
    }
    if (!moved) break;
  }
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 0; i < n; i++) {
      const ins = links.filter(([, b]) => b === i).map(([a]) => rank[a]! + 1);
      const outs = links.filter(([a]) => a === i).map(([, b]) => rank[b]! - 1);
      // Only a node with more arrows out than in gains from moving later.
      if (outs.length > ins.length) rank[i] = Math.min(...outs);
    }
  }
  const low = Math.min(...rank, 0);
  return rank.map((r) => r - low);
}

/** Positions closest to what's wanted (weighted least squares) that keep the order and the distances:
 * isotonic regression by pooling neighbours. */
function place(items: Item[], want: number[], weight: number[]) {
  const shift: number[] = [];
  let s = 0;
  items.forEach((it, i) => {
    if (i) s += items[i - 1]!.after + gapOf(items[i - 1]!, it) + it.before;
    shift.push(s);
  });
  const pools: Array<{ v: number; w: number; n: number }> = [];
  items.forEach((_, i) => {
    let p = { v: want[i]! - shift[i]!, w: weight[i]!, n: 1 };
    while (pools.length && pools[pools.length - 1]!.v > p.v) {
      const q = pools.pop()!;
      p = { v: (q.v * q.w + p.v * p.w) / (q.w + p.w), w: q.w + p.w, n: q.n + p.n };
    }
    pools.push(p);
  });
  let i = 0;
  for (const p of pools) for (let k = 0; k < p.n; k++, i++) items[i]!.pos = p.v + shift[i]!;
}
const gapOf = (a: Item, b: Item) => (a.node >= 0 && b.node >= 0 ? GAP + 8 : a.node >= 0 || b.node >= 0 ? GAP - 8 : a.label || b.label ? 8 : 6);

export function layoutGraph(input: LayoutInput): Layout {
  const { graph: g, direction, sideLoops } = input;
  const right = direction === "right";
  const n = g.nodes.length;
  if (!n) return { w: 0, h: 0, nodes: [], edges: [], start: [] };
  const crossOf = (s: Size) => (right ? s.h : s.w);
  const mainOf = (s: Size) => (right ? s.w : s.h);

  const back = backEdges(g);
  const self = g.edges.map((e) => e.from === e.to);
  /** There and back between the same two nodes: drawn as two arcs. */
  const pair = g.edges.map((e) => g.edges.some((x) => x !== e && x.from === e.to && x.to === e.from));
  /** Each edge in the direction of the flow. */
  const flow = g.edges.map((e, i): [number, number] => (back[i] ? [e.to, e.from] : [e.from, e.to]));
  const rank = ranks(n, flow.filter((_, i) => !self[i]));
  const loops = g.nodes.map((_, i) => g.edges.findIndex((e) => e.from === i && e.to === i));

  // Items. Nodes are in the even ranks, labels in the odd ones between them.
  const items: Item[] = [];
  const byRank: Item[][] = Array.from({ length: Math.max(...rank) * 2 + 1 }, () => []);
  const add = (it: Omit<Item, "pos">) => {
    const x = { ...it, pos: 0 };
    items.push(x);
    byRank[x.rank]!.push(x);
    return x;
  };
  const nodeItem = g.nodes.map((_, i) => {
    const size = input.nodes[i]!;
    const half = crossOf(size) / 2;
    const l = loops[i]! >= 0 ? (input.labels[loops[i]!] ?? { w: 0, h: 0 }) : null;
    // A self-loop: above the node when the flow goes right, at its right side when it goes down.
    return {
      node: i, edge: -1, rank: rank[i]! * 2, label: false,
      before: half + (l && right ? LOOP + l.h + 2 : 0),
      after: half + (l && !right ? LOOP + l.w + 6 : 0),
      size: Math.max(mainOf(size), l && right ? l.w : 0),
    };
  });
  // Nodes in the order the search meets them, so the first guess is already sensible.
  const chains: Item[][] = g.edges.map(() => []);
  const order = g.nodes.map((_, i) => i).sort((a, b) => rank[a]! - rank[b]! || a - b);
  const nodes: Item[] = [];
  for (const i of order) nodes[i] = add(nodeItem[i]!);
  const side = (i: number) => !!sideLoops && back[i]! && !self[i];
  g.edges.forEach((_, i) => {
    if (self[i]) return;
    const [a, b] = flow[i]!;
    const from = rank[a]! * 2 + (side(i) ? 0 : 1);
    const to = rank[b]! * 2 - (side(i) ? 0 : 1);
    const l = input.labels[i];
    // A flowchart's "yes" and "no" belong next to the decision, other labels in the middle.
    const mid = Math.floor((rank[a]! + rank[b]!) / 2) * 2 + 1;
    const at = !right && !back[i] && l ? rank[a]! * 2 + 1 : Math.min(mid, rank[b]! * 2 - 1);
    for (let r = from; r <= to; r++) {
      const has = !!l && r === at;
      chains[i]!.push(add({
        node: -1, edge: i, rank: r, label: has,
        // The line runs under its label (back arrows: above it), or at its left when the flow goes down.
        // The two of a pair keep apart.
        before: has && right && !back[i] ? l!.h + 3 : pair[i] ? BOW : LINE,
        after: has && !right ? l!.w + 6 : has && back[i] ? l!.h + 3 : pair[i] ? BOW : LINE,
        size: has ? mainOf(l!) : 0,
      }));
    }
  });

  // What's connected to what, between ranks (and, for side loops, inside a rank).
  type Link = { a: Item; b: Item; w: number };
  const links: Link[] = [];
  const beside: Array<[Item, Item]> = [];
  const outs = g.nodes.map((_, n) => flow.filter(([a], i) => a === n && !self[i] && !side(i)).length);
  const ins = g.nodes.map((_, n) => flow.filter(([, b], i) => b === n && !self[i] && !side(i)).length);
  chains.forEach((c, i) => {
    if (!c.length) return;
    const [a, b] = flow[i]!;
    if (side(i)) beside.push([nodes[a]!, c[0]!], [nodes[b]!, c[c.length - 1]!]);
    // The only line at that side of a node pulls more, so it ends up straight.
    else links.push({ a: nodes[a]!, b: c[0]!, w: !right && outs[a] === 1 ? 6 : 2 }, { a: c[c.length - 1]!, b: nodes[b]!, w: !right && ins[b] === 1 ? 6 : 2 });
    for (let k = 0; k + 1 < c.length; k++) links.push({ a: c[k]!, b: c[k + 1]!, w: 8 });
  });
  const near = new Map<Item, Array<{ it: Item; w: number }>>(items.map((it) => [it, []]));
  for (const { a, b, w } of links) {
    near.get(a)!.push({ it: b, w });
    near.get(b)!.push({ it: a, w });
  }

  // Order inside the ranks: fewest crossings wins.
  const linksAt: Link[][] = byRank.map(() => []);
  for (const l of links) linksAt[Math.min(l.a.rank, l.b.rank)]!.push(l);
  const index = new Map<Item, number>();
  const reindex = (r: Item[]) => r.forEach((it, i) => index.set(it, i));
  const costAt = (r: number): number => {
    const ls = linksAt[r];
    if (!ls) return 0;
    let c = 0;
    for (let i = 0; i < ls.length; i++) {
      const p = ls[i]!;
      for (let j = i + 1; j < ls.length; j++) {
        const q = ls[j]!;
        if ((index.get(p.a)! - index.get(q.a)!) * (index.get(p.b)! - index.get(q.b)!) < 0) c += 1;
      }
    }
    return c;
  };
  // A side loop next to its box; a loop that has boxes between is worse than a crossing.
  const sideCost = () => beside.reduce((c, [a, b]) => c + (Math.abs(index.get(a)! - index.get(b)!) - 1) * 1.5, 0);
  const cost = () => byRank.reduce((c, _, r) => c + costAt(r), 0) + sideCost();
  const swapPass = () => {
    let better = true;
    for (let guard = 0; better && guard < 12; guard++) {
      better = false;
      byRank.forEach((row, r) => {
        for (let i = 0; i + 1 < row.length; i++) {
          const local = () => costAt(r - 1) + costAt(r) + sideCost();
          const before = local();
          const swap = () => {
            [row[i], row[i + 1]] = [row[i + 1]!, row[i]!];
            index.set(row[i]!, i);
            index.set(row[i + 1]!, i + 1);
          };
          swap();
          if (local() < before) better = true;
          else swap();
        }
      });
    }
  };
  let best = { c: Infinity, rows: byRank.map((r) => [...r]) };
  const keep = () => {
    const c = cost();
    if (c < best.c) best = { c, rows: byRank.map((r) => [...r]) };
  };
  const first = byRank.map((r) => [...r]);
  for (const flip of [false, true]) {
    byRank.forEach((row, r) => {
      row.splice(0, row.length, ...(flip ? [...first[r]!].reverse() : first[r]!));
      reindex(row);
    });
    keep();
    for (let pass = 0; pass < 10 && best.c > 0; pass++) {
      const down = pass % 2 === 0;
      for (let k = 1; k < byRank.length; k++) {
        const r = down ? k : byRank.length - 1 - k;
        const row = byRank[r]!;
        const key = new Map(row.map((it, i) => {
          const ns = near.get(it)!.filter((x) => (down ? x.it.rank < r : x.it.rank > r)).map((x) => index.get(x.it)!).sort((a, b) => a - b);
          const m = ns.length >> 1;
          return [it, ns.length ? (ns.length % 2 ? ns[m]! : (ns[m - 1]! + ns[m]!) / 2) : i] as const;
        }));
        row.sort((a, b) => key.get(a)! - key.get(b)!);
        reindex(row);
      }
      swapPass();
      keep();
    }
    if (best.c === 0) break;
  }
  best.rows.forEach((row, r) => {
    byRank[r]!.splice(0, byRank[r]!.length, ...row);
    reindex(row);
  });

  // Positions across the flow.
  for (const row of byRank) place(row, row.map(() => 0), row.map(() => 1));
  const settle = (r: number, which: "up" | "down" | "both") => {
    const row = byRank[r]!;
    const want: number[] = [];
    const weight: number[] = [];
    for (const it of row) {
      let s = 0;
      let w = 0;
      for (const x of near.get(it)!) {
        if (which === "up" ? x.it.rank > r : which === "down" ? x.it.rank < r : false) continue;
        s += x.it.pos * x.w;
        w += x.w;
      }
      want.push(w ? s / w : it.pos);
      weight.push(w || 0.1);
    }
    place(row, want, weight);
  };
  for (let pass = 0; pass < 24; pass++) {
    for (let r = 1; r < byRank.length; r++) settle(r, pass < 12 ? "up" : "both");
    for (let r = byRank.length - 2; r >= 0; r--) settle(r, pass < 12 ? "down" : "both");
  }
  unbend(byRank, chains, links);
  straighten(byRank, links.filter((l) => ![l.a, l.b].some((x) => x.edge >= 0 && pair[x.edge])));

  // Positions along the flow: more room where lines run steeply.
  const main: number[] = [];
  const len = byRank.map((row) => Math.max(0, ...row.map((it) => it.size)));
  let at = 0;
  byRank.forEach((_, r) => {
    if (r) {
      const steep = Math.max(0, ...linksAt[r - 1]!.map((l) => Math.abs(l.a.pos - l.b.pos)));
      at += Math.max(right ? 20 : 18, Math.min(46, steep * 0.32 + (steep > 4 ? 12 : 0)));
    }
    main.push(at + len[r]! / 2);
    at += len[r]!;
  });

  const pt = (m: number, c: number): Point => (right ? { x: m, y: c } : { x: c, y: m });

  // Where each arrow leaves and enters a box: spread along the side, in the order of the lines.
  const ports = new Map<string, number>();
  g.nodes.forEach((node, i) => {
    if (node.shape === "circle" && isRound(input.nodes[i]!)) return;
    for (const out of [true, false]) {
      const ends = chains.flatMap((c, e) => (c.length && !side(e) && flow[e]![out ? 0 : 1] === i ? [{ e, pos: (out ? c[0]! : c[c.length - 1]!).pos }] : []));
      ends.sort((a, b) => a.pos - b.pos);
      const width = crossOf(input.nodes[i]!);
      const room = Math.min(width * (node.shape === "diamond" ? 0.5 : 0.6), (ends.length - 1) * 26);
      // A single line that nearly fits the side goes straight.
      ends.forEach(({ e, pos }, k) => {
        const spread = ends.length > 1 ? -room / 2 + (room * k) / (ends.length - 1) : 0;
        const straight = pos - nodes[i]!.pos;
        const off = Math.abs(straight - spread) < (ends.length > 1 ? 10 : width * 0.2) ? straight : spread;
        ports.set(`${e}:${out}`, Math.max(-width * 0.32, Math.min(width * 0.32, off)));
      });
    }
  });

  /** The end of edge `e` at node `i`, toward cross position `to`; `sign`: +1 along the flow. */
  const endAt = (e: number, i: number, out: boolean, to: number): { p: Point; dir: Point } => {
    const size = input.nodes[i]!;
    const m = main[rank[i]! * 2]!;
    const c = nodes[i]!.pos;
    const sign = out ? 1 : -1;
    if (side(e)) {
      const s = to > c ? 1 : -1;
      const half = crossOf(size) / 2;
      return { p: pt(m, c + s * half), dir: pt(0, s) };
    }
    if (g.nodes[i]!.shape === "circle" && isRound(size)) {
      const next = main[rank[i]! * 2 + sign]!;
      const a = Math.max(-1.1, Math.min(1.1, Math.atan2(to - c, Math.abs(next - m))));
      return { p: pt(m + sign * Math.cos(a) * (size.w / 2), c + Math.sin(a) * (size.w / 2)), dir: pt(sign * Math.cos(a), Math.sin(a)) };
    }
    const off = ports.get(`${e}:${out}`) ?? 0;
    let half = mainOf(size) / 2;
    const across = crossOf(size) / 2;
    if (g.nodes[i]!.shape === "diamond") half *= 1 - Math.min(1, Math.abs(off) / across);
    else if (g.nodes[i]!.shape !== "box") {
      // The rounded ends of a pill.
      const r = Math.min(half, across);
      const over = Math.abs(off) - (across - r);
      if (over > 0) half -= r - Math.sqrt(Math.max(0, r * r - over * over));
    }
    return { p: pt(m + sign * half, c + off), dir: pt(sign, 0) };
  };

  const edges: PlacedEdge[] = g.edges.map((e, i): PlacedEdge => {
    if (self[i]) return selfLoop(e.from, i);
    const chain = chains[i]!;
    const [a, b] = flow[i]!;
    const first = endAt(i, a, true, chain[0]!.pos);
    const last = endAt(i, b, false, chain[chain.length - 1]!.pos);
    if (chain.length === 1 && !side(i)) {
      const one = shortEdge(i, first, last, chain[0]!);
      if (one) return one;
    }
    // Stops: straight under a label and past the middle of a node, curves everywhere else.
    const pts: Array<{ p: Point; dir: Point }> = [{ p: first.p, dir: first.dir }];
    const along = pt(1, 0);
    chain.forEach((s, k) => {
      const m = main[s.rank]!;
      if (side(i) && (k === 0 || k === chain.length - 1)) {
        // Beside the box: out of its side, a rounded corner, then along the flow (and the same back in).
        const node = nodes[k === 0 ? a : b]!.pos;
        const way = s.pos > node ? 1 : -1;
        const corner = { p: pt(m, s.pos - way * CORNER), dir: pt(0, k === 0 ? way : -way) };
        const lane = { p: pt(m + (k === 0 ? CORNER : -CORNER), s.pos), dir: along };
        pts.push(...(k === 0 ? [corner, lane] : [lane, corner]));
        return;
      }
      const half = s.label ? s.size / 2 : (len[s.rank]! / 2) * (s.rank % 2 ? 0.2 : 0.62);
      pts.push({ p: pt(m - half, s.pos), dir: along });
      if (half) pts.push({ p: pt(m + half, s.pos), dir: along });
    });
    pts.push({ p: last.p, dir: { x: -last.dir.x, y: -last.dir.y } });
    if (back[i]) {
      pts.reverse();
      for (const q of pts) q.dir = { x: -q.dir.x, y: -q.dir.y };
    }
    const end = pts[pts.length - 1]!;
    const tip = { ...end.p, angle: Math.atan2(end.dir.y, end.dir.x) };
    // The line stops inside the arrowhead.
    if (!e.plain) end.p = { x: end.p.x - end.dir.x * (ARROW - 2), y: end.p.y - end.dir.y * (ARROW - 2) };
    let d = `M${f(pts[0]!.p)}`;
    for (let k = 1; k < pts.length; k++) {
      const p = pts[k - 1]!;
      const q = pts[k]!;
      const dx = q.p.x - p.p.x;
      const dy = q.p.y - p.p.y;
      if (Math.abs(dx) < 0.5 || Math.abs(dy) < 0.5) {
        d += `L${f(q.p)}`;
        continue;
      }
      const flowLen = right ? Math.abs(dx) : Math.abs(dy);
      const round = p.dir.x * q.dir.x + p.dir.y * q.dir.y === 0;
      const reach = round ? CORNER * 0.55 : Math.min(Math.hypot(dx, dy) * 0.45, Math.max(12, flowLen * 0.62));
      d += `C${f({ x: p.p.x + p.dir.x * reach, y: p.p.y + p.dir.y * reach })} ${f({ x: q.p.x - q.dir.x * reach, y: q.p.y - q.dir.y * reach })} ${f(q.p)}`;
    }
    return { path: d, tip, label: labelAt(i, chain.find((s) => s.label)) };
  });

  /** An arrow between neighbouring ranks as one curve: an arc if it bows (one of a pair), or straight
   * across when its stop is on the way. null: it needs the stop. */
  function shortEdge(i: number, first: { p: Point; dir: Point }, last: { p: Point; dir: Point }, stop: Item): PlacedEdge | null {
    const e = g.edges[i]!;
    const cross = (p: Point) => (right ? p.y : p.x);
    const flowAt = (p: Point) => (right ? p.x : p.y);
    const [c0, c1] = [cross(first.p), cross(last.p)];
    const [m0, m1] = [flowAt(first.p), flowAt(last.p)];
    const mid = (c0 + c1) / 2;
    const bow = pair[i]! && Math.abs(nodes[flow[i]![0]]!.pos - nodes[flow[i]![1]]!.pos) < 30 && Math.abs(stop.pos - mid) > 3;
    let k0: Point;
    let k1: Point;
    if (bow) {
      // The middle of the curve is at the stop, where the label sits.
      const c = (8 * stop.pos - c0 - c1) / 6;
      k0 = pt(m0 + (m1 - m0) * 0.3, c);
      k1 = pt(m0 + (m1 - m0) * 0.7, c);
    } else {
      // Its middle must not run into the label beside it.
      const lo = Math.min(c0, c1) - 6;
      const hi = Math.max(c0, c1) + 6;
      const free = !stop.label || (!right && Math.max(c0, c1) - 0.24 * Math.abs(c0 - c1) <= stop.pos + 4 && mid >= stop.pos - 14);
      if (Math.abs(c0 - c1) < 0.5 || Math.abs(c0 - c1) > 44 || stop.pos < lo || stop.pos > hi || !free) return null;
      k0 = pt(m0 + (m1 - m0) * 0.5, c0);
      k1 = pt(m0 + (m1 - m0) * 0.5, c1);
    }
    let [a, ka, kb, b] = [first.p, k0, k1, last.p];
    if (back[i]) [a, ka, kb, b] = [b, kb, ka, a];
    const angle = Math.atan2(b.y - kb.y, b.x - kb.x);
    const end = e.plain ? b : { x: b.x - Math.cos(angle) * (ARROW - 2), y: b.y - Math.sin(angle) * (ARROW - 2) };
    return { path: `M${f(a)}C${f(ka)} ${f(kb)} ${f(end)}`, tip: { ...b, angle }, label: labelAt(i, stop) };
  }
  function labelAt(i: number, stop: Item | undefined): Point | null {
    const size = input.labels[i];
    if (!stop?.label || !size) return null;
    return pt(main[stop.rank]!, right ? stop.pos + (back[i] ? 1 : -1) * (3 + size.h / 2) : stop.pos + 6 + size.w / 2);
  }

  function selfLoop(i: number, e: number): PlacedEdge {
    const size = input.nodes[i]!;
    const c = pt(main[rank[i]! * 2]!, nodes[i]!.pos);
    const l = input.labels[e];
    const round = g.nodes[i]!.shape === "circle" && isRound(size);
    const r = size.w / 2;
    // Two points on the outline and a loop between them, above (or at the right of) the node.
    const a = 0.52;
    const spread = round ? Math.sin(a) * r : Math.min(right ? size.w * 0.22 : size.h * 0.3, 16);
    const edge = round ? Math.cos(a) * r : (right ? size.h : size.w) / 2;
    const out = right ? size.h / 2 + LOOP : size.w / 2 + LOOP;
    const p = (s: number, o: number): Point => (right ? { x: c.x + s, y: c.y - o } : { x: c.x + o, y: c.y + s });
    const from = p(-spread, edge);
    const to = p(spread, edge);
    const wide = spread + 15;
    const reach = (out - edge) * 1.32;
    const k1 = p(-wide, edge + reach);
    const k2 = p(wide, edge + reach);
    const dir = Math.atan2(to.y - k2.y, to.x - k2.x);
    const stop = { x: to.x - Math.cos(dir) * (ARROW - 2), y: to.y - Math.sin(dir) * (ARROW - 2) };
    return {
      path: `M${f(from)}C${f(k1)} ${f(k2)} ${f(stop)}`,
      tip: { ...to, angle: dir },
      label: l ? (right ? { x: c.x, y: c.y - out - 2 - l.h / 2 } : { x: c.x + out + 5 + l.w / 2, y: c.y }) : null,
    };
  }

  const start = g.nodes.flatMap((node, i) => {
    if (!node.start) return [];
    const c = nodes[i]!.pos;
    const m = main[rank[i]! * 2]! - mainOf(input.nodes[i]!) / 2;
    return [{ from: pt(m - START, c), to: pt(m, c) }];
  });

  // Everything into view, from (0, 0).
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const see = (x: number, y: number) => {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  };
  for (const it of items) {
    const half = it.size / 2;
    for (const c of [it.pos - it.before, it.pos + it.after]) for (const m of [-half, half]) {
      const p = pt(main[it.rank]! + m, c);
      see(p.x, p.y);
    }
  }
  for (const s of start) see(s.from.x, s.from.y);
  const pad = 3;
  const dx = pad - x0;
  const dy = pad - y0;
  const move = (p: Point): Point => ({ x: p.x + dx, y: p.y + dy });
  return {
    w: Math.ceil(x1 - x0 + pad * 2),
    h: Math.ceil(y1 - y0 + pad * 2),
    nodes: g.nodes.map((_, i) => move(pt(main[rank[i]! * 2]!, nodes[i]!.pos))),
    edges: edges.map((e) => ({ path: shiftPath(e.path, dx, dy), tip: { ...move(e.tip), angle: e.tip.angle }, label: e.label && move(e.label) })),
    start: start.map((s) => ({ from: move(s.from), to: move(s.to) })),
  };
}

const isRound = (s: Size) => Math.abs(s.w - s.h) < 1;
const f = (p: Point) => `${Math.round(p.x * 10) / 10},${Math.round(p.y * 10) / 10}`;
const shiftPath = (d: string, dx: number, dy: number) =>
  d.replace(/(-?[\d.]+),(-?[\d.]+)/g, (_, x: string, y: string) => f({ x: Number(x) + dx, y: Number(y) + dy }));

/** Long lines: each gets one position for its whole length where that makes the drawing calmer, pushing
 * what's in the way as little as possible. */
function unbend(rows: Item[][], chains: Item[][], links: Array<{ a: Item; b: Item; w: number }>) {
  const cost = () => links.reduce((c, l) => {
    const d = Math.abs(l.a.pos - l.b.pos);
    // Between two stops a bend is a wobble; at a node it's just the way in.
    return c + d * (l.w === 8 ? 1.5 : 1) + (d > 0.5 ? (l.w === 8 ? 60 : 25) : 0);
  }, 0);
  const all = rows.flat();
  const long = chains.filter((c) => c.length > 1).sort((a, b) => b.length - a.length);
  let best = cost();
  for (let pass = 0; pass < 3; pass++) {
    let better = false;
    for (const c of long) {
      const ps = c.map((x) => x.pos).sort((a, b) => a - b);
      if (ps[ps.length - 1]! - ps[0]! < 0.5) continue;
      const before = all.map((x) => x.pos);
      const own = new Set(c);
      let won: number[] | null = null;
      // Also: just clear of everything before it (or after it), so that nothing there has to move.
      const clear = (side: 1 | -1) => c.map((x) => {
        const row = rows[x.rank]!;
        const next = row[row.indexOf(x) - side];
        return next ? next.pos + side * ((side > 0 ? next.after + x.before : next.before + x.after) + gapOf(next, x)) : x.pos;
      });
      for (const t of new Set([ps[0]!, ps[ps.length - 1]!, ps[ps.length >> 1]!, Math.max(...clear(1)), Math.min(...clear(-1))])) {
        for (const x of c) {
          const row = rows[x.rank]!;
          place(row, row.map((y) => (own.has(y) ? t : y.pos)), row.map((y) => (own.has(y) ? 1e5 : y.node >= 0 ? 4 : 1)));
        }
        for (const x of c) x.pos = t;
        const now = cost();
        if (now < best - 0.5 && spaced(rows)) {
          best = now;
          won = all.map((x) => x.pos);
        }
        all.forEach((x, i) => (x.pos = before[i]!));
      }
      if (won) {
        all.forEach((x, i) => (x.pos = won![i]!));
        better = true;
      }
    }
    if (!better) break;
  }
}
const spaced = (rows: Item[][]) => rows.every((row) => row.every((b, i) => i === 0 || b.pos - row[i - 1]!.pos >= row[i - 1]!.after + gapOf(row[i - 1]!, b) + b.before - 0.05));

/** Lines that are almost straight become straight: linked items take the same position, as long as every
 * rank keeps its distances. */
function straighten(rows: Item[][], links: Array<{ a: Item; b: Item; w: number }>) {
  const group = new Map<Item, Item[]>();
  for (const row of rows) for (const it of row) group.set(it, [it]);
  const where = new Map<Item, [Item[], number]>();
  for (const row of rows) row.forEach((it, i) => where.set(it, [row, i]));
  const fits = (moved: Set<Item>, to: number) => {
    for (const it of moved) {
      const [row, i] = where.get(it)!;
      const p = row[i - 1];
      const q = row[i + 1];
      if (p && to - (moved.has(p) ? to : p.pos) < p.after + gapOf(p, it) + it.before - 0.01) return false;
      if (q && (moved.has(q) ? to : q.pos) - to < it.after + gapOf(it, q) + q.before - 0.01) return false;
    }
    return true;
  };
  const byBend = [...links].sort((p, q) => Math.abs(p.a.pos - p.b.pos) - Math.abs(q.a.pos - q.b.pos) || q.w - p.w);
  for (const { a, b } of byBend) {
    const ga = group.get(a)!;
    const gb = group.get(b)!;
    if (ga === gb || Math.abs(a.pos - b.pos) > 14) continue;
    const all = new Set([...ga, ...gb]);
    const mid = (a.pos * ga.length + b.pos * gb.length) / all.size;
    const to = [mid, a.pos, b.pos].find((t) => fits(all, t));
    if (to === undefined) continue;
    const merged = [...all];
    for (const it of merged) {
      it.pos = to;
      group.set(it, merged);
    }
  }
}

// ---------------------------------------------------------------------------------------------------
// Trees: a parent centred over its children, subtrees as close as they fit.

export function layoutTree(g: Graph, sizes: Size[], opt = { gap: 18, level: 40 }): Layout {
  const kids = g.nodes.map(() => [] as number[]);
  const child = new Set<number>();
  for (const e of g.edges) {
    kids[e.from]!.push(e.to);
    child.add(e.to);
  }
  const x = g.nodes.map(() => 0);
  const depth = g.nodes.map(() => 0);
  const rowH: number[] = [];
  /** Places the subtree with its root at 0; returns how far it reaches left and right at each level. */
  const walk = (i: number, d: number): Array<[number, number]> => {
    depth[i] = d;
    rowH[d] = Math.max(rowH[d] ?? 0, sizes[i]!.h);
    const half = sizes[i]!.w / 2;
    let outline: Array<[number, number]> = [];
    const at: number[] = [];
    for (const k of kids[i]!) {
      const sub = walk(k, d + 1);
      let off = 0;
      sub.forEach(([l], j) => {
        if (outline[j]) off = Math.max(off, outline[j]![1] - l + opt.gap);
      });
      at.push(off);
      sub.forEach(([l, r], j) => {
        outline[j] = outline[j] ? [Math.min(outline[j]![0], l + off), Math.max(outline[j]![1], r + off)] : [l + off, r + off];
      });
    }
    const mid = at.length ? (at[0]! + at[at.length - 1]!) / 2 : 0;
    kids[i]!.forEach((k, j) => shift(k, at[j]! - mid));
    outline = outline.map(([l, r]) => [l - mid, r - mid]);
    return [[-half, half], ...outline];
  };
  const shift = (i: number, by: number) => {
    x[i]! += by;
    for (const k of kids[i]!) shift(k, by);
  };
  // Several roots: side by side.
  let right = 0;
  let width = 0;
  g.nodes.forEach((_, i) => {
    if (child.has(i)) return;
    const o = walk(i, 0);
    const l = Math.min(...o.map((r) => r[0]));
    const r = Math.max(...o.map((q) => q[1]));
    shift(i, right - l);
    right += r - l + opt.gap * 2;
    width = right - opt.gap * 2;
  });
  const top: number[] = [];
  rowH.forEach((h, d) => (top[d] = d ? top[d - 1]! + rowH[d - 1]! + opt.level : 0));
  const pad = 3;
  const nodes = g.nodes.map((_, i): Point => ({ x: x[i]! + pad, y: top[depth[i]!]! + rowH[depth[i]!]! / 2 + pad }));
  return {
    w: Math.ceil(width + pad * 2),
    h: Math.ceil((top[top.length - 1] ?? 0) + (rowH[rowH.length - 1] ?? 0) + pad * 2),
    nodes,
    edges: g.edges.map((e) => {
      const a = nodes[e.from]!;
      const b = nodes[e.to]!;
      const p = { x: a.x, y: a.y + sizes[e.from]!.h / 2 + 2 };
      const q = { x: b.x, y: b.y - sizes[e.to]!.h / 2 - 2 };
      return { path: `M${f(p)}L${f(q)}`, tip: { ...q, angle: Math.PI / 2 }, label: null };
    }),
    start: [],
  };
}

// ---------------------------------------------------------------------------------------------------
// Sequences: one column a side, one row a message, in order.

export interface SequenceLayout {
  w: number;
  h: number;
  /** The centre of each side's box, and where its line ends. */
  sides: Point[];
  bottom: number;
  messages: Array<{ from: Point; to: Point; /** Goes back to its own side. */ self: boolean; text: Point; lines: string[]; align: "middle" | "start" }>;
}

/** `wrap` breaks a text into lines of at most that width. */
export function layoutSequence(
  sides: Size[],
  messages: Array<{ from: number; to: number; text: string }>,
  width: number,
  measure: (s: string) => number,
  wrap: (s: string, max: number) => string[],
): SequenceLayout {
  const n = sides.length;
  const LINE_HEIGHT = 18;
  // As wide as the texts ask for, within the room there is; longer texts wrap.
  const gaps = Array.from({ length: Math.max(0, n - 1) }, (_, i) => Math.max((sides[i]!.w + sides[i + 1]!.w) / 2 + 20, 110));
  for (const m of messages) {
    const [a, b] = [Math.min(m.from, m.to), Math.max(m.from, m.to)];
    if (a === b) continue;
    const need = (Math.min(260, measure(m.text)) + 34) / (b - a);
    for (let i = a; i < b; i++) gaps[i] = Math.max(gaps[i]!, need);
  }
  const ends = n ? (sides[0]!.w + sides[n - 1]!.w) / 2 : 0;
  const lastSelf = messages.some((m) => m.from === m.to && m.from === n - 1) ? 70 : 0;
  const room = width - ends - lastSelf - 4;
  const total = gaps.reduce((s, x) => s + x, 0);
  if (total > room && total > 0) {
    // Squeeze what's beyond the boxes themselves.
    const floor = gaps.map((_, i) => (sides[i]!.w + sides[i + 1]!.w) / 2 + 12);
    const least = floor.reduce((s, x) => s + x, 0);
    const k = Math.max(0, Math.min(1, (room - least) / (total - least || 1)));
    gaps.forEach((x, i) => (gaps[i] = Math.max(floor[i]!, floor[i]! + (x - floor[i]!) * k)));
  }
  const x: number[] = [];
  let at = n ? sides[0]!.w / 2 + 2 : 0;
  for (let i = 0; i < n; i++) {
    x.push(at);
    at += gaps[i] ?? 0;
  }
  const top = Math.max(0, ...sides.map((s) => s.h));
  let y = top + 14;
  const placed = messages.map((m) => {
    const self = m.from === m.to;
    const right = m.to > m.from;
    const span = Math.abs(x[m.to]! - x[m.from]!);
    const lines = m.text ? wrap(m.text, self ? 150 : Math.max(60, span - 22)) : [];
    y += 8 + lines.length * LINE_HEIGHT;
    const row = y;
    y += self ? 20 : 14;
    if (self) {
      const from = { x: x[m.from]!, y: row - lines.length * LINE_HEIGHT * 0.5 - 6 };
      return { from, to: { x: x[m.from]!, y: from.y + 20 }, self, lines, align: "start" as const, text: { x: x[m.from]! + 38, y: from.y + 10 - ((lines.length - 1) * LINE_HEIGHT) / 2 } };
    }
    return {
      from: { x: x[m.from]! + (right ? 1 : -1), y: row }, to: { x: x[m.to]! + (right ? -1 : 1), y: row }, self, lines, align: "middle" as const,
      text: { x: (x[m.from]! + x[m.to]!) / 2, y: row - 4 - lines.length * LINE_HEIGHT + LINE_HEIGHT / 2 },
    };
  });
  const selfReach = messages.map((m) => (m.from === m.to ? x[m.from]! + 38 + Math.min(150, measure(m.text)) + 4 : 0));
  return {
    w: Math.ceil(Math.max(n ? x[n - 1]! + sides[n - 1]!.w / 2 + 2 : 0, ...selfReach)),
    h: Math.ceil(y + 6),
    sides: x.map((v) => ({ x: v, y: top / 2 + 1 })),
    bottom: y + 4,
    messages: placed,
  };
}
