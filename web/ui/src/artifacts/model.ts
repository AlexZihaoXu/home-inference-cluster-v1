// The artifacts on the page's side: the live list, and the words for where a version came from. No React here, so it can be
// tested with bun test.

import type { Step } from "@/lib/api";
import type { Artifact, ArtifactSource } from "./types";

/** An event of the stream, put into the list. The last changed one comes first. */
export function change(name: string, data: unknown, old: Artifact[] | null): Artifact[] | null {
  const d = data as { artifacts?: Artifact[]; artifact?: Artifact; id?: string };
  if (name === "list") return sorted(d.artifacts ?? []);
  if (!old) return old;
  if (name === "gone") return old.filter((a) => a.id !== d.id);
  if (name !== "artifact" || !d.artifact) return old;
  return sorted([d.artifact, ...old.filter((a) => a.id !== d.artifact!.id)]);
}
const sorted = (list: readonly Artifact[]) => [...list].sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : -1));

/** Those with every word in the title or the file's name. */
export function found(list: readonly Artifact[], query: string): Artifact[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((a) => words.every((w) => `${a.title}\n${a.name}`.toLowerCase().includes(w)));
}

/** A part of a sentence. `to`: where it leads. */
export interface Part { text: string; to?: string }
const folderName = (folder: string) => /[^\\/~]+(?=[\\/]*$)/.exec(folder)?.[0] ?? "";

/** Where a version came from: "From the chat Trip to Oslo". */
export function sourceParts(s: ArtifactSource): Part[] {
  const chat = (words: string): Part[] => (s.chat ? [{ text: `${words} the chat ` }, { text: s.chat.title ?? "New chat", to: `/c/${s.chat.id}` }] : [{ text: `${words} a deleted chat` }]);
  switch (s.kind) {
    case "chat": return chat("From");
    case "hand": return s.restored ? [{ text: `You restored version ${s.restored}` }] : chat("Saved by you from");
    case "key": return s.key ? [{ text: `With the API key ${s.key}` }] : [{ text: "With a deleted API key" }];
    case "session": {
      const at = s.session!;
      const name = at.name || folderName(at.folder);
      return [{ text: "By pi in " }, { text: name || "a session", ...(at.id ? { to: `/code/${at.id}` } : {}) }, { text: ` on ${at.computer}` }];
    }
  }
}
export const sourceText = (s: ArtifactSource) => sourceParts(s).map((p) => p.text).join("");
/** The same after a time: "Today 4:47 PM, from the chat Trip to Oslo". */
export const sourceAfter = (s: ArtifactSource) => sourceText(s).replace(/^\w/, (c) => c.toLowerCase());

/** What a reply published: one card for each artifact, with its last version there. */
export interface PublishedCard { id: string; title: string; name: string; n: number; created: boolean; added: number; removed: number; /** The state of the chat's file that it was made from. */ file: string | null }
export function publishedIn(steps: readonly Step[]): PublishedCard[] {
  const out = new Map<string, PublishedCard>();
  for (const { status, view: v } of steps) {
    if (status !== "done" || v?.kind !== "artifact" || v.op !== "publish" || v.error || !v.id) continue;
    const old = out.get(v.id);
    out.set(v.id, {
      id: v.id, title: v.title ?? old?.title ?? "", name: v.name ?? old?.name ?? "", n: v.v ?? 1, created: v.created === true || old?.created === true,
      added: (old?.added ?? 0) + (v.added ?? 0), removed: (old?.removed ?? 0) + (v.removed ?? 0), file: v.file ?? null,
    });
  }
  return [...out.values()];
}
