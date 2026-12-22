// The notations for diagrams (INF-5), read into nodes and edges. The model says what connects; layout.ts
// decides where things go.
//   machine: "q0 -> q1: a, b" lines, with start and accepting states named in the tag
//   graph:   Mermaid's flowchart syntax (the part people use): A[Box] --> B{Decision}, -->|label|, chains, &
//   tree:    one node a line, children indented under their parent
//   sequence: messages in order, "Client -> Server: SYN"

export type Shape = "circle" | "box" | "round" | "diamond";

export interface GNode {
  id: string;
  label: string;
  shape: Shape;
  /** Drawn with a double outline (an accepting state). */
  double?: boolean;
  start?: boolean;
}
export interface GEdge {
  from: number;
  to: number;
  /** Each label of its own: "a, b" on one arrow is two. */
  labels: string[];
  dashed?: boolean;
  /** Without an arrowhead. */
  plain?: boolean;
}
export interface Graph {
  nodes: GNode[];
  edges: GEdge[];
  direction: "right" | "down";
}
export interface Sequence {
  sides: string[];
  messages: Array<{ from: number; to: number; text: string; dashed: boolean }>;
}

const MAX_G = 60;

class Builder {
  nodes: GNode[] = [];
  edges: GEdge[] = [];
  /** Every arrow as written, in order. */
  lines: Array<{ from: number; to: number; text: string; dashed: boolean }> = [];
  private at = new Map<string, number>();
  node(id: string, shape: Shape, label?: string, given?: Shape): number {
    let i = this.at.get(id);
    if (i === undefined) {
      if (this.nodes.length >= MAX_G) return -1;
      i = this.nodes.length;
      this.at.set(id, i);
      this.nodes.push({ id, label: label ?? id, shape: given ?? shape });
    } else {
      if (label !== undefined) this.nodes[i]!.label = label;
      if (given) this.nodes[i]!.shape = given;
    }
    return i;
  }
  find(id: string): number {
    return this.at.get(id) ?? -1;
  }
  edge(from: number, to: number, labels: string[], o: { dashed?: boolean; plain?: boolean } = {}) {
    if (from < 0 || to < 0 || this.edges.length >= MAX_G * 4) return;
    this.lines.push({ from, to, text: labels.join(", "), dashed: !!o.dashed });
    // Two lines between the same states are one arrow with both labels.
    const same = this.edges.find((e) => e.from === from && e.to === to && !!e.plain === !!o.plain);
    if (same) same.labels.push(...labels.filter((l) => !same.labels.includes(l)));
    else this.edges.push({ from, to, labels: [...new Set(labels)], ...o });
  }
}

const unquote = (s: string) => {
  const t = s.trim();
  return /^(["'`]).*\1$/s.test(t) && t.length > 1 ? t.slice(1, -1).trim() : t;
};
const clean = (s: string) =>
  unquote(s)
    .replace(/<br\s*\/?>|\\n/gi, "\n")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;|#quot;/g, '"').replace(/&amp;/g, "&")
    .slice(0, 400);

const EPSILON = /^(?:ε|ϵ|𝜀|λ|eps|epsilon|lambda|\\epsilon|\\varepsilon|\$\\(?:var)?epsilon\$)$/i;
/** "a, b" or "a | b" → ["a", "b"]; the comma itself stays when it's the only thing. */
export function splitLabels(s: string): string[] {
  const t = s.trim();
  if (!t) return [];
  const parts = t.split(/\s*,\s*(?=\S)|\s+\|\s+/).map(unquote).filter((x) => x !== "");
  return (parts.length ? parts : [t]).map((x) => (EPSILON.test(x) ? "ε" : x.slice(0, 120)));
}

const list = (s: string) => s.replace(/[{}[\]()]/g, " ").split(/[,;\s]+/).filter(Boolean);
const ARROW = /\s*(?:-{1,3}>|=>|→|⟶)\s*/;

/** A state machine. `start` and `accept` name states ("q0", "q2, q3"). */
export function parseMachine(src: string, start: string, accept: string): Graph {
  const b = new Builder();
  const starts = new Set(list(start));
  const accepts = new Set(list(accept));
  for (const line0 of src.split("\n")) {
    const line = line0.trim().replace(/;$/, "");
    if (!line || /^(?:%%|\/\/|#)/.test(line)) continue;
    const arrow = ARROW.exec(line);
    if (!arrow) {
      // "q3" alone, or "state q3: Waiting": a state, maybe with a name to show.
      const m = /^(?:state\s+)?([^\s:]+)\s*(?::\s*(.+))?$/.exec(line);
      if (m) b.node(unquote(m[1]!), "circle", m[2] ? clean(m[2]) : undefined);
      continue;
    }
    const rest = line.slice(arrow.index + arrow[0].length);
    // The label follows the first ":"; a second arrow makes a chain ("a -> b -> c").
    const colon = rest.indexOf(":");
    const label = colon < 0 ? "" : rest.slice(colon + 1);
    const names = [line.slice(0, arrow.index), ...(colon < 0 ? rest : rest.slice(0, colon)).split(ARROW)].map((n) => unquote(n));
    // "[*] --> q0" (Mermaid's start) and "q2 --> [*]" (its end).
    for (let k = 0; k + 1 < names.length; k++) {
      const from = names[k]!;
      const to = names[k + 1]!;
      if (!to) continue;
      if (from === "[*]" || from === "") starts.add(to);
      else if (to === "[*]") accepts.add(from);
      else for (const f of from.split(/\s*,\s*/)) b.edge(b.node(f, "circle"), b.node(to, "circle"), splitLabels(label));
    }
  }
  // States that only the attributes name.
  for (const id of [...starts, ...accepts]) if (b.find(id) < 0 && b.nodes.length) b.node(id, "circle");
  for (const n of b.nodes) {
    if (starts.has(n.id)) n.start = true;
    if (accepts.has(n.id)) n.double = true;
  }
  if (!b.nodes.some((n) => n.start) && b.nodes[0]) b.nodes[0].start = true;
  return { nodes: b.nodes, edges: b.edges, direction: "right" };
}

// Mermaid node shapes: opening, closing, ours. Longer openings first.
const SHAPES: Array<[string, string, Shape]> = [
  ["([", "])", "round"], ["[[", "]]", "box"], ["[(", ")]", "round"], ["((", "))", "circle"], ["{{", "}}", "diamond"],
  ["[/", "/]", "box"], ["[\\", "\\]", "box"], ["[", "]", "box"], ["(", ")", "round"], ["{", "}", "diamond"], [">", "]", "box"],
];
const LINK = /^\s*(<)?(-{2,}|={2,}|-\.+-?)(>|x(?=\s)|o(?=\s))?\s*(?:\|([^|]*)\|)?\s*/;
const OPEN_LINK = /^\s*(--|==|-\.)\s+(\S(?:.*?\S)?)\s+(-{2,}|={2,}|\.+-)(>)?\s*/;

/** Mermaid flowchart lines. Unknown statements (styles, classes) are skipped. */
export function parseFlow(src: string, direction?: "right" | "down"): Graph & { sequence: Sequence | null } {
  const b = new Builder();
  let dir = direction;

  /** One node (or several with &) at the start of `s`: their indexes and what's left. */
  const nodes = (s0: string): { ids: number[]; rest: string } | null => {
    let s = s0;
    const ids: number[] = [];
    for (;;) {
      s = s.trimStart();
      const m = /^[\p{L}\p{N}_$][\p{L}\p{N}_$.']*(?:-(?![-.>])[\p{L}\p{N}_]+)*/u.exec(s) ?? /^"[^"]+"/.exec(s);
      if (!m) return ids.length ? { ids, rest: s } : null;
      s = s.slice(m[0].length);
      const id = unquote(m[0]);
      const shape = SHAPES.find(([o]) => s.startsWith(o));
      if (shape) {
        const [o, c, kind] = shape;
        // The closing bracket: after the closing quote for a quoted label, else the first one that's
        // followed by a link, "&", ";" or the end ("arr[mid] = x" keeps its brackets).
        const quoted = new RegExp(`^\\s*"([^"]*)"\\s*`).exec(s.slice(o.length));
        let end = -1;
        if (quoted && s.startsWith(c, o.length + quoted[0].length)) end = o.length + quoted[0].length;
        else {
          for (let i = s.indexOf(c, o.length); i >= 0; i = s.indexOf(c, i + 1)) {
            if (/^\s*(?:$|;|&|:::|<?--|<?==|-\.|--)/.test(s.slice(i + c.length))) {
              end = i;
              break;
            }
          }
        }
        if (end < 0) end = s.lastIndexOf(c);
        if (end >= o.length) {
          ids.push(b.node(id, "box", clean(s.slice(o.length, end)), kind));
          s = s.slice(end + c.length);
        } else ids.push(b.node(id, "box"));
      } else ids.push(b.node(id, "box"));
      s = s.replace(/^:::[\w-]+/, "");
      const and = /^\s*&\s*/.exec(s);
      if (!and) return { ids, rest: s };
      s = s.slice(and[0].length);
    }
  };

  for (const raw of src.split("\n")) {
    const line = raw.trim().replace(/;$/, "");
    if (!line || line.startsWith("%%")) continue;
    const head = /^(?:flowchart|graph)(?:[-\w]*)\s*(TD|TB|BT|LR|RL)?\s*$/i.exec(line) ?? /^direction\s+(TD|TB|BT|LR|RL)$/i.exec(line);
    if (head) {
      if (!direction && head[1]) dir = /LR|RL/i.test(head[1]) ? "right" : "down";
      continue;
    }
    if (/^(?:subgraph|end|style|classDef|class|click|linkStyle|```)\b/i.test(line) || line.startsWith("```")) continue;
    let at = nodes(line);
    for (let guard = 0; at && at.rest.trim() && guard < 40; guard++) {
      let rest = at.rest;
      let label = "";
      let link = LINK.exec(rest);
      let dashed = false;
      let plain = false;
      let both = false;
      const open = !link || (!link[3] && !link[4]) ? OPEN_LINK.exec(rest) : null;
      if (open) {
        label = open[2]!;
        dashed = open[1] === "-.";
        plain = !open[4];
        rest = rest.slice(open[0].length);
      } else if (link) {
        label = link[4] ?? "";
        dashed = link[2]!.includes(".");
        plain = !link[3];
        both = !!link[1];
        rest = rest.slice(link[0].length);
      } else {
        // A plain "->", as in the machine notation.
        const m = /^\s*->\s*(?:\|([^|]*)\|)?\s*/.exec(rest);
        if (!m) break;
        label = m[1] ?? "";
        rest = rest.slice(m[0].length);
      }
      const to = nodes(rest);
      if (!to) break;
      // "A --> B: yes"
      const colon = /^\s*:\s*(.+)$/.exec(to.rest);
      if (colon && !label) {
        label = colon[1]!;
        to.rest = "";
      }
      const labels = label.trim() ? [clean(label)] : [];
      for (const f of at.ids) for (const t of to.ids) {
        b.edge(f, t, labels, { ...(dashed && { dashed }), ...(plain && { plain }) });
        if (both) b.edge(t, f, []);
      }
      at = to;
      link = null;
    }
  }
  // Many arrows to and fro between two things are messages: as a graph they'd be one arrow with a pile
  // of labels.
  const back = b.lines.some((l) => l.from === 1) && b.lines.some((l) => l.from === 0);
  const sequence = b.nodes.length === 2 && b.lines.length > 2 && back && b.lines.every((l) => l.text)
    ? { sides: b.nodes.map((n) => n.label.replace(/\n/g, " ")), messages: b.lines } : null;
  return { nodes: b.nodes, edges: b.edges, direction: dir ?? "down", sequence };
}

/** Messages between sides, one a line. Mermaid's sequence arrows are fine too. */
export function parseSequence(src: string): Sequence {
  const sides: string[] = [];
  const names = new Map<string, number>();
  const side = (raw: string, shown?: string) => {
    const id = unquote(raw).replace(/[+-]$/, "").trim();
    let i = names.get(id);
    if (i === undefined) {
      if (sides.length >= 8) return -1;
      i = sides.length;
      names.set(id, i);
      sides.push(clean(shown ?? id));
    }
    return i;
  };
  const messages: Sequence["messages"] = [];
  for (const raw of src.split("\n")) {
    const line = raw.trim().replace(/;$/, "").replace(/^\d+[.)]\s+/, "");
    if (!line || line.startsWith("%%") || messages.length >= 60) continue;
    const p = /^(?:participant|actor)\s+(.+?)(?:\s+as\s+(.+))?$/i.exec(line);
    if (p) {
      side(p[1]!, p[2]);
      continue;
    }
    // "A -> B: text", "A ->> B", "A --> B" (dashed), "A <- B".
    const m = /^(.+?)\s*(<)?(-{1,2}|–|—|=)(>{1,2}|[x)])?\s*([+-])?\s*([^:]+?)\s*(?::\s*(.*))?$/.exec(line) ?? /^(.+?)\s*()()(→|⟶)()\s*([^:]+?)\s*(?::\s*(.*))?$/.exec(line);
    if (!m || (!m[2] && !m[4])) continue;
    let [from, to] = [side(m[1]!), side(m[6]!)];
    if (m[2] && !m[4]) [from, to] = [to, from];
    if (from >= 0 && to >= 0) messages.push({ from, to, text: clean(m[7] ?? ""), dashed: m[3] === "--" });
  }
  return { sides, messages };
}

export const describeSequence = (s: Sequence): string =>
  `Sequence between ${s.sides.join(", ")}. ${s.messages.map((m, i) => `${i + 1}: ${s.sides[m.from]} to ${s.sides[m.to]}${m.text ? `: ${m.text}` : ""}.`).join(" ")}`;

/** An indented list (or one with bullets or box-drawing lines) as a tree: node 0 is the root. */
export function parseTree(src: string): Graph {
  const nodes: GNode[] = [];
  const edges: GEdge[] = [];
  const stack: Array<{ indent: number; i: number }> = [];
  for (const raw of src.replace(/\t/g, "  ").split("\n")) {
    if (!raw.trim() || nodes.length >= 200) continue;
    const m = /^[\s│├└─|`]*(?:(?:[-*•]|--)\s+(?=\S))?/.exec(raw)!;
    // A line that's only such a character is a node ("*", "|").
    const lead = raw.slice(m[0].length).trim() ? m[0].length : raw.length - raw.trimStart().length;
    const label = clean(raw.slice(lead));
    while (stack.length && stack[stack.length - 1]!.indent >= lead) stack.pop();
    const i = nodes.length;
    nodes.push({ id: String(i), label, shape: "round" });
    const up = stack[stack.length - 1];
    if (up) edges.push({ from: up.i, to: i, labels: [], plain: true });
    stack.push({ indent: lead, i });
  }
  return { nodes, edges, direction: "down" };
}

/** What a diagram shows, in words, for screen readers. */
export function describe(g: Graph, kind: "machine" | "graph" | "tree"): string {
  const name = (i: number) => g.nodes[i]!.label.replace(/\s+/g, " ");
  const out: string[] = [];
  if (kind === "machine") {
    out.push(`State machine with ${g.nodes.length} states: ${g.nodes.map((_, i) => name(i)).join(", ")}.`);
    const s = g.nodes.findIndex((n) => n.start);
    if (s >= 0) out.push(`Starts in ${name(s)}.`);
    const a = g.nodes.flatMap((n, i) => (n.double ? [name(i)] : []));
    if (a.length) out.push(`Accepting: ${a.join(", ")}.`);
  } else if (kind === "tree") {
    const kids = g.nodes.map(() => [] as number[]);
    for (const e of g.edges) kids[e.from]!.push(e.to);
    kids.forEach((k, i) => k.length && out.push(`${name(i)}: ${k.map(name).join(", ")}.`));
    return `Tree. ${out.join(" ")}`;
  } else out.push(`Diagram with ${g.nodes.length} parts.`);
  for (const e of g.edges) out.push(`${name(e.from)} to ${name(e.to)}${e.labels.length ? `: ${e.labels.join(", ")}` : ""}.`);
  return out.join(" ");
}
