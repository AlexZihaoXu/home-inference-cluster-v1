// The message tree of a chat. Pure functions over the chat's message rows.
//
// Each message has a parent (null for the first message). Siblings (same parent) are versions:
// Retry adds an assistant sibling, editing adds a user sibling. A parent remembers the child that
// was shown last (selected_child_id), so switching a version brings back the rest of that branch.
// The chat stores the leaf of the path on screen (current_leaf_id).

export interface TreeNode {
  id: string;
  parent_id: string | null;
  selected_child_id: string | null;
  created_at: number;
}

export class Tree<T extends TreeNode> {
  readonly byId = new Map<string, T>();
  private readonly children = new Map<string | null, T[]>();

  constructor(nodes: readonly T[]) {
    for (const n of nodes) this.byId.set(n.id, n);
    for (const n of nodes) {
      const key = n.parent_id !== null && this.byId.has(n.parent_id) ? n.parent_id : null;
      const list = this.children.get(key) ?? [];
      list.push(n);
      this.children.set(key, list);
    }
    // Stable order: oldest version first (ties by id).
    for (const list of this.children.values()) {
      list.sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    }
  }

  childrenOf(id: string | null): readonly T[] {
    return this.children.get(id) ?? [];
  }

  /** Versions of a message: itself and its siblings, oldest first. */
  siblingsOf(id: string): readonly T[] {
    const n = this.byId.get(id);
    if (!n) return [];
    const parent = n.parent_id !== null && this.byId.has(n.parent_id) ? n.parent_id : null;
    return this.childrenOf(parent);
  }

  /** Root-to-node path. Empty when the id is unknown. */
  pathTo(id: string | null | undefined): T[] {
    const out: T[] = [];
    const seen = new Set<string>();
    let cur = id ? this.byId.get(id) : undefined;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      out.push(cur);
      cur = cur.parent_id !== null ? this.byId.get(cur.parent_id) : undefined;
    }
    return out.reverse();
  }

  /** Follow the remembered (else newest) child from a node down to a leaf. */
  leafFrom(id: string): string {
    let cur = this.byId.get(id);
    if (!cur) return id;
    const seen = new Set<string>([cur.id]);
    for (;;) {
      const kids = this.childrenOf(cur.id);
      if (kids.length === 0) return cur.id;
      const next: T = kids.find((k) => k.id === cur!.selected_child_id) ?? kids[kids.length - 1]!;
      if (seen.has(next.id)) return cur.id;
      seen.add(next.id);
      cur = next;
    }
  }

  /** The leaf to show: the stored one if it still exists, else the newest branch from the newest root. */
  resolveLeaf(stored: string | null | undefined): string | null {
    if (stored && this.byId.has(stored)) return stored;
    const roots = this.childrenOf(null);
    const last = roots[roots.length - 1];
    return last ? this.leafFrom(last.id) : null;
  }
}

/** Parent → child pairs to store as selected_child_id so the given path is remembered. */
export function selectionsForPath(path: readonly TreeNode[]): Array<{ parent: string; child: string }> {
  const out: Array<{ parent: string; child: string }> = [];
  for (let i = 1; i < path.length; i++) out.push({ parent: path[i - 1]!.id, child: path[i]!.id });
  return out;
}
