// Words that several parts share: how long and how much, `task_stop`, and the head of what comes later. The rest of what the model reads is in the tell.ts of each part.

/** "41 s", "3 min", "2 h 5 min" */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s} s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}
/** A command on one line. */
export function short(command: string, most = 200): string {
  const l = command.trim().split("\n"), first = l.length > 1 ? `${l[0]!.trim()} …` : l[0]!;
  return first.length > most ? `${first.slice(0, most - 1)}…` : first;
}
export const tokens = (n: number) => (n < 1000 ? `${n}` : n < 1e6 ? `${Math.round(n / 1000)}k` : `${(n / 1e6).toFixed(1)}M`);
export const number = (n: number) => n.toLocaleString("en-US");
export const join = (...parts: (string | false | undefined)[]) => parts.filter((p) => typeof p === "string").join("\n");

/** The tool that ends what runs, by what there can be: commands, helpers or both. */
export const stopTool = (commands: boolean, helpers: boolean) => ({
  name: "task_stop", label: "task_stop",
  description: commands ? `Stop a command that runs in the background, with everything it started. Also ends a monitor${helpers ? ", a helper or a workflow" : ""}.` : "Stop a helper or a workflow.",
  promptSnippet: commands ? (helpers ? "Stop a background command, a monitor, a helper or a workflow" : "Stop a background command or a monitor") : "Stop a helper or a workflow",
  parameters: { type: "object", properties: { id: { type: "string", description: commands && !helpers ? 'The id of the background command or the monitor, for example "bg-1"' : `The id of what to stop, for example ${commands ? '"bg-1", "a1"' : '"a1"'} or "w1"` } }, required: ["id"] },
});
export const nothingToStop = (id: string) => `There is no helper or workflow "${id.slice(0, 40)}".`;
export const NO_ROOM = "(It wanted to add its steps too, but there is no room for them in this conversation any more.)";
export const allNews = (parts: readonly string[], commands = true, helpers = false, jobs = false) => {
  const from = [commands && "background commands", helpers && "your helpers", jobs && "a scheduled job"].filter((s) => s !== false);
  return `[This comes from ${from.length > 2 ? `${from.slice(0, -1).join(", ")} and ${from.at(-1)}` : from.join(" and ")}, not from the user]\n\n${parts.join("\n\n")}`;
};
