import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { endPanel, panelOf, tellPanel, togglePanel } from "./panel.ts";
import { placeJobs } from "./running.ts";
import { EMPTY, follow } from "./session.ts";
import { ToolLine } from "./Steps.tsx";
import type { Job, PlacedJob, ToolItem } from "./types.ts";
import { jobStep, jobWords, lastWords, runsOf } from "./words.ts";

const MIN = 60_000, HOUR = 60 * MIN;
const j = (more: Partial<PlacedJob> = {}): PlacedJob => ({ id: "j1", name: "Watch the build", when: "every 10 minutes", where: "branch", state: "waiting", runs: 0, ...more });

test("its times are counted here, and don't move with each message", () => {
  const one = placeJobs([j({ next: 60_000, last: { ago: 5000, end: "nothing", line: "" } })], null, 100_000);
  expect([one[0]!.nextAt, one[0]!.lastAt]).toEqual([160_000, 95_000]);
  const two = placeJobs([j({ next: 49_200, last: { ago: 15_900, end: "nothing", line: "" } })], one, 110_000);
  expect([two[0]!.nextAt, two[0]!.lastAt]).toEqual([160_000, 95_000]);
  const three = placeJobs([j({ next: 600_000, last: { ago: 0, end: "report", line: "" } })], two, 162_000);
  expect([three[0]!.nextAt, three[0]!.lastAt]).toEqual([762_000, 162_000]); // the next one
  expect(placeJobs([j({ state: "running" })], three)[0]!.nextAt).toBeUndefined();
});

test("a session has them once pi tells, only from a package that has them", () => {
  const list: Job[] = [j({ next: 5000 })];
  const l = follow(EMPTY, [{ t: "replies", allowed: true, jobs: true }, { t: "jobs", list }]);
  expect([EMPTY.jobs, l.jobs!.map((x) => x.id)]).toEqual([null, ["j1"]]);
  expect(follow(l, [{ t: "gone", why: "lost" }, { t: "replies", allowed: true, jobs: true }]).jobs!.length).toBe(1);
  expect(follow(l, [{ t: "replies", allowed: true }]).jobs).toBeNull();
});

test("a job alone lets the panel be found and opened, and doesn't count as at work", () => {
  tellPanel("a", [], [j()]);
  expect(panelOf("a")).toMatchObject({ jobs: true, helpers: false, commands: false, running: 0 });
  togglePanel("a", "commands");
  tellPanel("a", null, [j({ state: "over" })]);
  expect(panelOf("a")).toMatchObject({ open: "commands", running: null });
  tellPanel("a", [], []);
  expect(panelOf("a").open).toBeNull();
  endPanel("a");
});

test("words", () => {
  const next = (ms: number) => jobWords(j({ nextAt: 1000 + ms }), 1000);
  expect([38_900, 4 * MIN + 5000, 14 * HOUR + 20 * MIN, 25 * HOUR, 50 * HOUR, 0].map(next)).toEqual(["in 38 s", "in 4 min", "in 14 h 20 min", "in 1 day", "in 2 days"].map((w) => `Every 10 minutes, next ${w}`).concat("Every 10 minutes, due now"));
  expect([jobWords(j({ state: "running" })), jobWords(j({ state: "over" })), jobWords(j({ when: "" })), jobWords(j({ when: "", nextAt: 9000 }), 1000)]).toEqual(["Every 10 minutes, running now", "Every 10 minutes, finished", "", "next in 8 s"]);
  expect([{ runs: 0 }, { runs: 1 }, { runs: 12 }, { runs: 3, most: 10 }, { runs: 0, most: 8 }].map(runsOf)).toEqual(["No run yet", "1 run", "12 runs", "3 of 10 runs", "0 of 8 runs"]);
  const last = (end: "nothing" | "report" | "merge" | "failed") => lastWords(j({ lastAt: 0, last: { ago: 0, end, line: "x" } }), 6 * MIN);
  expect([last("nothing"), last("report"), last("merge"), last("failed"), lastWords(j())]).toEqual(["nothing new 6 min ago", "reported 6 min ago", "added to the conversation 6 min ago", "failed 6 min ago", ""]);
});

const line = (name: string, what: string | undefined, state: ToolItem["state"] = "ok") => renderToStaticMarkup(<ToolLine fresh={false} item={{ kind: "tool", id: "n", at: 1, tool: "other", name, what, state }} />);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").trim();

test("the steps of its tools say what they do", () => {
  const said = (...a: Parameters<typeof line>) => text(line(...a));
  expect([said("schedule", "create Watch the build", "running"), said("schedule", "create Watch the build"), said("schedule", "create Watch the build", "error"), said("schedule", "create")]).toEqual(["Scheduling: Watch the build", "Scheduled: Watch the build", "Couldn't schedule: Watch the build", "Scheduled a job"]);
  expect([said("schedule", "change j2"), said("schedule", "remove Old reports"), said("schedule", "list"), said("schedule", "action: list")]).toEqual(["Changed a scheduled job", "Removed: Old reports", "Looked at the scheduled jobs", "Used the schedule"]);
  // (Their names until 1.23.1 are still in old sessions.)
  for (const by of ["run", "job"]) {
    expect([said(`${by}_context`, ""), said(`${by}_context`, undefined, "running")]).toEqual(["Checked how much room there is", "Checking how much room there is"]);
    expect(["nothing", "report", "merge", ""].map((w) => said(`${by}_decide`, w))).toEqual(["Decided: nothing new", "Decided: report it", "Decided: add its steps to the conversation", "Decided"]);
    expect(said(`${by}_decide`, "merge", "error")).toBe("Couldn't decide: add its steps to the conversation");
    expect([line("schedule", "list", "running").includes("data-ticks"), line("schedule", "list").includes("data-ticks"), line("schedule", "list").includes("clock-hand"), line(`${by}_context`, "").includes("gauge"), line(`${by}_decide`, "merge").includes("lucide-merge")]).toEqual([true, false, true, true, true]);
  }
  expect([jobStep({ tool: "run", name: "schedule" }), jobStep({ tool: "other", name: "other" })]).toEqual([null, null]);
});
