// A workflow's tree in the terminal: in short under its step or above the editor, and whole when it's opened and in /ps. Made of the same
// nodes that HIC's page gets (flows.ts), so also of those that a conversation has kept. view.ts gives the roles their colors.

import { awaited, mindOf, type Part } from "./look.ts";
import type { TreeNode } from "../../hic-core/src/protocol.ts";
import { flowCount, short, span } from "./tell.ts";

/** A line of it, and what it stands for. */
export interface TreeLine { node?: TreeNode; parts: Part[] }

const part = (role: Part["role"], text: string, bold = false): Part => (bold ? { text, role, bold } : { text, role });
const works = (n: TreeNode) => n.state === "running" || n.state === "stopping";
const over = (n: TreeNode) => !works(n) && n.state !== "waiting";
const mark = (n: TreeNode): Part => (n.state === "done" ? part("success", "✓") : n.state === "failed" ? part("error", "✗") : works(n) ? part("success", "●") : part("muted", "○"));
const many = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const LINES = 11;

/** By their parents; undefined for those at the top. */
function families(all: readonly TreeNode[]): Map<string | undefined, TreeNode[]> {
  const known = new Set(all.map((n) => n.id)), out = new Map<string | undefined, TreeNode[]>();
  for (const n of all) { const p = n.parent !== undefined && known.has(n.parent) ? n.parent : undefined, there = out.get(p); if (there) there.push(n); else out.set(p, [n]); }
  return out;
}
/** What is said of a branch besides its name. (Not if it's all that is in its phase, whose line has the same numbers.) */
function counted(n: TreeNode): string {
  if (!n.count || n.count.total === 0) return "";
  const { total, failed } = n.count;
  return over(n) ? `${many(total, "subagent")}${failed > 0 && n.kind !== "item" && n.state !== "stopped" ? `, ${failed} failed` : ""}` : flowCount(n.count);
}
function nameOf(n: TreeNode, under: string): string {
  switch (n.kind) {
    case "parallel": return `parallel, ${many(n.n ?? 0, "part")}`;
    case "pipeline": return `pipeline, ${many(n.n ?? 0, "item")}, ${many(n.steps ?? 0, "step")}`;
    case "item": return short(n.title || `part ${/\.(\d+)$/.exec(n.id)?.[1] ?? ""}`, 60);
    // The title that is already above it says nothing more.
    case "helper": return n.step && n.title === under ? `step ${n.step}` : short(n.title, 60);
    default: return short(n.title, 60);
  }
}
function line(n: TreeNode, under = "", same = false): Part[] {
  const much = `${many(n.steps ?? 0, "step")}, ${span(n.ms ?? 0)}${n.speed ? `, ${n.speed} tok/s` : ""}`, mind = n.kind === "helper" ? mindOf(n) : "";
  const said = n.kind !== "helper" ? (n.error ?? (same ? "" : counted(n))) : n.awaits ? awaited(n.awaits).toLowerCase() : n.state === "waiting" ? "" : n.state === "stopping" ? "stopping…" : n.state === "running" ? `${n.now ? short(`${n.now.tool} ${n.now.what}`, 80) : n.writes === true ? "writing" : n.writes ? (n.writes.tool === "run" ? "writing a command" : short(`${n.writes.tool} ${n.writes.what}`, 80)) : "thinking"} (${much})` : n.state === "done" ? much : (n.error ?? n.state);
  return [mark(n), part("text", ` ${nameOf(n, under)}`, n.kind === "phase"), ...(mind ? [part("dim", `, ${mind}`)] : []), ...(said ? [part("muted", `: ${said}`)] : [])];
}
/** An item with one helper is one line, as they say the same: that of the helper, by its own name. */
const alone = (n: TreeNode, kids: readonly TreeNode[] = []): TreeNode | undefined => (n.kind === "item" && kids.length === 1 && kids[0]!.kind === "helper" ? kids[0] : undefined);

function drawn(all: readonly TreeNode[], brief: boolean): (TreeLine & { node: TreeNode })[] {
  const below = families(all), out: (TreeLine & { node: TreeNode })[] = [];
  const walk = (parent: TreeNode | undefined, before: string) => {
    const kids = (below.get(parent?.id) ?? []).filter((n) => !brief || (n.kind !== "helper" && n.kind !== "item") || works(n));
    kids.forEach((n, i) => {
      const last = i === kids.length - 1, one = alone(n, below.get(n.id)), node = one ?? n;
      out.push({ node, parts: [part("dim", `${before}${last ? "└ " : "├ "}`), ...line(node, parent?.kind === "item" ? parent.title : "", parent?.kind === "phase" && node.count !== undefined && node.count.total === parent.count?.total)] });
      if (!one && (!brief || works(n))) walk(n, `${before}${last ? "  " : "│ "}`);
    });
  };
  walk(undefined, "");
  return out;
}
/** All of it, with lines that show what belongs to what. */
export const wholeTree = (all: readonly TreeNode[]): TreeLine[] => drawn(all, false);

/** What is going on now, in a few lines: phases and groups with their counts, and the helpers that work. What is over is one line, and what waits only a number. */
export function shortTree(all: readonly TreeNode[], most = LINES): TreeLine[] {
  const out = drawn(all, true);
  if (out.length <= most) return out;
  // First the oldest of those that are over go; if that's not enough, the end.
  let gone = 0;
  const left: TreeLine[] = out.filter((l) => { if (over(l.node) && out.length - gone > most - 1) { gone++; return false; } return true; });
  if (gone > 0) left.unshift({ parts: [part("dim", `├ ${gone} more before that, over`)] });
  return left.length <= most ? left : [...left.slice(0, most - 1), { parts: [part("dim", `└ ${left.length - most + 1} more lines (/ps)`)] }];
}
