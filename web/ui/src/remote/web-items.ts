// pi's web searches and read pages, in the shape that the web chat's own steps and source chips take.

import { type SourceMap, sourceKey } from "@/components/SourceChip";
import type { Source, Step, StepView } from "@/lib/api";
import type { Item, ToolItem } from "./types";

/** A date only if it is one: some search engines say "2 days ago". */
const dateOf = (d: string | undefined) => d || null;
const why = (t: ToolItem) => (t.out ?? "").trim().split("\n")[0]!.slice(0, 200).replace(/\.$/, "") || "no reason given";

export function webStep(t: ToolItem): Step {
  const status = t.state === "running" ? "running" : t.state === "error" ? "error" : "done";
  const search = t.tool === "search";
  let view: StepView | null = null;
  if (status !== "running") {
    const error = status === "error" ? { error: why(t) } : {};
    const url = t.page?.url || t.what || "";
    view = search
      ? { kind: "search", query: t.what ?? "", results: (t.results ?? []).map((r) => ({ title: r.title || r.url, url: r.url, published: dateOf(r.date), snippet: r.text })), ...error }
      : { kind: "page", url, finalUrl: null, title: t.page?.title ?? "", cut: false, ...error };
  }
  return { id: t.id, name: search ? "web_search" : "open_page", args: search ? { query: t.what ?? "" } : { url: t.page?.url || t.what || "" }, at: 0, status, view };
}

/** Everything that was found or read, by address: a link to one of them can turn into a chip. */
export function sourcesOf(items: readonly Item[]): SourceMap {
  const map = new Map<string, Source>();
  const put = (s: Source) => {
    const key = sourceKey(s.url);
    if (s.url && !map.has(key)) map.set(key, s);
  };
  for (const t of items) {
    if (t.kind !== "tool" || t.state !== "ok") continue;
    if (t.tool === "search") for (const r of t.results ?? []) put({ title: r.title || r.url, url: r.url, published: dateOf(r.date), snippet: r.text });
    else if (t.tool === "page" && t.page) put({ title: t.page.title ?? "", url: t.page.url });
  }
  return map;
}
