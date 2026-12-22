import { describe, expect, test } from "bun:test";
import { copyText, copyWithTextarea, type ClipboardEnv } from "./clipboard";

// A tiny fake DOM: enough for the textarea fallback.
function fakeDoc(execResult: boolean | "throw") {
  const log: string[] = [];
  const body: any = { children: [] as any[], appendChild(c: any) { this.children.push(c); c.parent = this; log.push("append:body"); } };
  const dialog: any = { children: [] as any[], appendChild(c: any) { this.children.push(c); c.parent = this; log.push("append:dialog"); } };
  const ranges = ["range-1"];
  const selection = {
    get rangeCount() { return ranges.length; },
    getRangeAt: (i: number) => ranges[i],
    removeAllRanges: () => { ranges.length = 0; log.push("sel:clear"); },
    addRange: (r: string) => { ranges.push(r); log.push("sel:restore:" + r); },
  };
  const button: any = { focus: (o: any) => log.push("focus:button:" + JSON.stringify(o)), closest: () => null };
  const doc: any = {
    body, activeElement: button, selection, ranges,
    getSelection: () => selection,
    createElement: () => {
      const ta: any = { style: {}, value: "", setAttribute() {}, focus: (o: any) => log.push("focus:textarea:" + JSON.stringify(o)),
        select: () => log.push("select"), setSelectionRange: (a: number, b: number) => log.push(`range:${a}-${b}`),
        remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); log.push("remove"); } };
      doc.lastTextarea = ta;
      return ta;
    },
    execCommand: (cmd: string) => { log.push("exec:" + cmd + ":" + doc.lastTextarea.value); if (execResult === "throw") throw new Error("no"); return execResult; },
  };
  return { doc, log, body, dialog, button, ranges };
}

describe("copyText", () => {
  test("secure context: the Clipboard API", async () => {
    const { doc, log } = fakeDoc(true);
    const written: string[] = [];
    const env: ClipboardEnv = { document: doc, isSecureContext: true, navigator: { clipboard: { writeText: async (t: string) => void written.push(t) } } as any };
    expect(await copyText('a < b && "c"', env)).toBe(true);
    expect(written).toEqual(['a < b && "c"']);
    expect(log).toEqual([]); // no fallback
  });

  test("plain HTTP: the textarea fallback, then focus and selection come back", async () => {
    const { doc, log, body, ranges } = fakeDoc(true);
    const env: ClipboardEnv = { document: doc, isSecureContext: false, navigator: {} as any };
    expect(await copyText("line 1\nline 2", env)).toBe(true);
    expect(log).toContain("exec:copy:line 1\nline 2");
    expect(log).toContain("range:0-13");
    expect(log).toContain('focus:textarea:{"preventScroll":true}');
    expect(log.at(-1)).toBe('focus:button:{"preventScroll":true}');
    expect(log).toContain("sel:restore:range-1");
    expect(ranges).toEqual(["range-1"]);
    expect(body.children).toEqual([]); // the textarea is gone
    expect(doc.lastTextarea.style.position).toBe("fixed");
    expect(doc.lastTextarea.style.fontSize).toBe("16px");
  });

  test("the Clipboard API refuses: the fallback still copies", async () => {
    const { doc, log } = fakeDoc(true);
    const env: ClipboardEnv = { document: doc, isSecureContext: true, navigator: { clipboard: { writeText: async () => { throw new Error("denied"); } } } as any };
    expect(await copyText("x", env)).toBe(true);
    expect(log).toContain("exec:copy:x");
  });

  test("nothing works: false, and the page is left as it was", async () => {
    for (const r of [false, "throw"] as const) {
      const { doc, log, body } = fakeDoc(r);
      expect(await copyText("x", { document: doc, isSecureContext: false })).toBe(false);
      expect(body.children).toEqual([]);
      expect(log.at(-1)).toBe('focus:button:{"preventScroll":true}');
    }
  });

  test("inside a dialog the textarea goes into the dialog", () => {
    const { doc, log, dialog, button } = fakeDoc(true);
    button.closest = () => dialog;
    expect(copyWithTextarea("x", { document: doc })).toBe(true);
    expect(log[0]).toBe("append:dialog");
    expect(dialog.children).toEqual([]);
  });
});
