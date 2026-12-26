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
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], two = (n: number) => String(n).padStart(2, "0");
/** "14:05", and "Fri 26 Dec 14:05"; with seconds if they matter. */
export const clock = (ms: number, seconds = false): string => { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}${seconds ? `:${two(d.getSeconds())}` : ""}`; };
export const stamp = (ms: number, seconds = false): string => { const d = new Date(ms); return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${clock(ms, seconds)}`; };
export const number = (n: number) => n.toLocaleString("en-US");
export const join = (...parts: (string | false | undefined)[]) => parts.filter((p) => typeof p === "string").join("\n");

/** The tool that ends what runs, by what there can be: commands, helpers or both. */
export const stopTool = (commands: boolean, helpers: boolean) => ({
  name: "task_stop", label: "task_stop",
  description: commands ? `Stop a command that runs in the background, with everything it started. Also ends a monitor${helpers ? ", a subagent or a workflow" : ""}.` : "Stop a subagent or a workflow.",
  promptSnippet: commands ? (helpers ? "Stop a background command, a monitor, a subagent or a workflow" : "Stop a background command or a monitor") : "Stop a subagent or a workflow",
  parameters: { type: "object", properties: { id: { type: "string", description: commands && !helpers ? 'The id of the background command or the monitor, for example "bg-1"' : `The id of what to stop, for example ${commands ? '"bg-1", "a1"' : '"a1"'} or "w1"` } }, required: ["id"] },
});
export const nothingToStop = (id: string) => `There is no subagent or workflow "${id.slice(0, 40)}".`;
export const NO_ROOM = "(It wanted to add its steps too, but there is no room for them in this conversation any more.)";
export const allNews = (parts: readonly string[], commands = true, helpers = false, jobs = false, monitors = false) => {
  const from = [commands && "background commands", helpers && "your subagents", jobs && "a scheduled job", monitors && "a look at what a monitor found"].filter((s) => s !== false);
  return `[This comes from ${from.length > 2 ? `${from.slice(0, -1).join(", ")} and ${from.at(-1)}` : from.join(" and ")}, not from the user]\n\n${parts.join("\n\n")}`;
};

// ---- what jobs and monitors share ----

/** Characters that a run beside the conversation gets as its task, leaves for the next one, and reports. */
export const PROMPT = 6000, NOTE = 1000, REPORT = 4000;
export const long = (field: string, is: number, most: number) => `\`${field}\` has ${number(is)} characters, and at most ${number(most)} are possible. Make it shorter${field === "prompt" ? ", or put the details into a file and name its path" : ""}.`;
/** Behind a branch's steps that were put into the conversation. `text`: what it reports, `at`: when it began. */
export const backAgain = (text: string, at: number) => `[The check is over, and you are the main agent again: what was said above about being a run beside the conversation doesn't hold any more. The steps above are the run's. It added them because you need them; the user didn't write this.]\n\n${text}\n\nGo on from there. Files may have changed since ${clock(at)}: look again before you edit one.`;
