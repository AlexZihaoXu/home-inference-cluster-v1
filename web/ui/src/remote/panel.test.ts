import { expect, test } from "bun:test";
import { closePanel, endPanel, openOne, panelOf as now, showHelper, showOne, tellPanel, togglePanel } from "./panel.ts";
import type { Placed, PlacedHelper } from "./types.ts";

const one = { id: "bg-1", command: "x", state: "running", since: 0 } as unknown as Placed;

test("one panel, two views: the commands need one to be there, the files don't", () => {
  tellPanel("a", null);
  togglePanel("a", "files");
  expect(now("a")).toMatchObject({ open: "files", commands: false, helpers: false, running: null });
  tellPanel("a", [one]);
  expect(now("a")).toMatchObject({ open: "files", commands: true, helpers: false, running: 1 });
  togglePanel("a", "commands");
  expect(now("a").open).toBe("commands");
  tellPanel("a", []);
  expect(now("a").open).toBeNull();
  togglePanel("a", "files");
  togglePanel("a", "files");
  expect(now("a").open).toBeNull();
  togglePanel("b", "files"); // not the one that is there
  expect(now("b").open).toBeNull();
  togglePanel("a", "files");
  tellPanel("b", null);
  expect([now("a").open, now("b").open]).toEqual([null, null]);
  togglePanel("b", "files");
  endPanel("a");
  expect(now("b").open).toBe("files");
  closePanel();
  endPanel("b");
  expect(now("b").session).toBeNull();
});

test("a helper opens from the conversation or from the list, and the list is what opens from the top bar", () => {
  const helper = { id: "a1", task: "x", state: "waiting" } as unknown as PlacedHelper;
  tellPanel("a", [helper, { ...one, state: "done" }]);
  expect(now("a")).toMatchObject({ open: null, commands: true, helpers: true, running: 1 });
  openOne("b", "a1"); // not the one that is there
  expect(now("a").open).toBeNull();
  openOne("a", "a1");
  expect(now("a")).toMatchObject({ open: "commands", one: "a1", direct: true });
  showOne(null);
  expect(now("a")).toMatchObject({ open: "commands", one: null, direct: false });
  showOne("a1");
  closePanel();
  expect(now("a")).toMatchObject({ open: null, one: "a1" }); // it's still seen as it slides away
  tellPanel("a", [helper]);
  togglePanel("a", "commands");
  expect(now("a")).toMatchObject({ open: "commands", one: null, commands: false });
  openOne("a", "a1");
  tellPanel("b", [helper]);
  expect(now("b")).toMatchObject({ open: null, one: null });
  endPanel("b");
});

test("a workflow, and one of its helpers in front of it", () => {
  const flow = { id: "w1", task: "x", state: "running", flow: { total: 1, done: 0, failed: 0, running: 1, waiting: 0 } } as unknown as PlacedHelper;
  tellPanel("a", [flow]);
  openOne("a", "w1", "a1");
  expect(now("a")).toMatchObject({ open: "commands", one: "w1", helper: "a1", direct: true });
  showHelper(null);
  expect(now("a")).toMatchObject({ one: "w1", helper: null, direct: true });
  showHelper("a2");
  showOne(null);
  expect(now("a")).toMatchObject({ one: null, helper: null });
  openOne("a", "w1");
  showHelper("a2");
  togglePanel("a", "files");
  expect(now("a")).toMatchObject({ open: "files", one: null, helper: null });
  endPanel("a");
});
