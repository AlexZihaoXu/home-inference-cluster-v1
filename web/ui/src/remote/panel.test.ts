import { expect, test } from "bun:test";
import { closePanel, endPanel, panelOf as now, tellPanel, togglePanel } from "./panel.ts";
import type { Placed } from "./types.ts";

const one = { id: "bg-1", command: "x", state: "running", since: 0 } as unknown as Placed;

test("one panel, two views: the commands need one to be there, the files don't", () => {
  tellPanel("a", null);
  togglePanel("a", "files");
  expect(now("a")).toMatchObject({ open: "files", some: false, running: null });
  tellPanel("a", [one]);
  expect(now("a")).toMatchObject({ open: "files", some: true, running: 1 });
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
