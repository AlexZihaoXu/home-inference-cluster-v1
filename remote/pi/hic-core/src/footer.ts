// What we change in pi's own lines below the editor, as long as this package is loaded: with one of HIC's models, the first one has at its right end how the server is
// doing, and the second the name that people know the model by. While the session is shared, the first one says that too, in front of the session's name.
//
// pi has no way for a package to do that, and a footer of our own would take pi's away. So the footer that is there gets a `render` that calls its own and changes
// what that gave. Two functions make the lines; where one isn't what they expect, it stays as pi wrote it, and the rest goes into a status, as everywhere else.

import { FooterComponent } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { cleanName } from "./named.ts";
import type { Part } from "./look.ts";
import { paint, type Theme } from "./view.ts";

type Paint = (parts: readonly Part[]) => string;
/** `name`: the session's, as pi has it at the end of the line. `remote`: while it's shared. `forms` of how the server is doing: the longest first, the first that has
 * room is shown. */
export interface First { name: string; remote?: { state: Part; title: string; behind: string } | undefined; forms: readonly Part[][] }
export interface Model { provider: string; id: string; name: string }

/** So much space at least before what stands on the right; and as pi has it there. */
const GAP = 3, PI_GAP = 2;
/** Shortened, but not to less than this. */
const TITLE = 8, FOLDER = 12;
/** So wide that pi cuts nothing. */
const WIDE = 2000;

const dim = (text: string): Part => ({ text, role: "dim" });
const long = (parts: readonly Part[]) => parts.reduce((n, p) => n + visibleWidth(p.text), 0);
const graphemes = new Intl.Segmenter();
/** At most so many columns of a text, from its beginning or its end, with "…" for the rest. */
function cut(text: string, room: number, end = false): string {
  if (visibleWidth(text) <= room) return text;
  const all = [...graphemes.segment(text)].map((g) => g.segment);
  let out = "";
  for (let g = end ? all.pop() : all.shift(); g !== undefined; g = end ? all.pop() : all.shift()) {
    const more = end ? g + out : out + g;
    if (visibleWidth(more) + 1 > room) break;
    out = more;
  }
  return room < 1 ? "" : end ? `…${out}` : `${out}…`;
}

/** pi's folder and branch, that the session is shared, its name, and at the right how the server is doing. `line`: as pi writes it with enough room. Undefined: it's
 * another line than that. */
export function firstLine(line: string, width: number, f: First, paint: Paint): string | undefined {
  const text = line.replace(/\x1b\[[\d;]*m/g, ""), name = f.name ? ` • ${f.name}` : "";
  if (/[\x00-\x1f\x7f]/.test(text) || !text.endsWith(name) || text.length === name.length) return undefined;
  const pis = text.slice(0, text.length - name.length), { state, title, behind } = f.remote ?? { state: undefined, title: cleanName(f.name), behind: "" };
  const left = (folder: string, title: string, behind: string): Part[] => (state ? [dim(`${folder} | `), state, ...(title ? [dim(`: ${title}${behind}`)] : [])] : [dim(`${folder}${title ? ` • ${title}` : ""}`)]);
  const put = (l: readonly Part[], form?: readonly Part[]) => `${paint(l)}${form ? `${" ".repeat(width - long(l) - long(form))}${paint(form)}` : ""}`;
  const whole = left(pis, title, behind), form = f.forms.find((x) => long(whole) + GAP + long(x) <= width);
  if (form) return put(whole, form);
  // First how far it is goes, then of the title, then of the folder. How the server is doing goes last.
  const fitting = (room: number): Part[] | undefined => {
    if (long(whole) <= room) return whole;
    const most = room - long(left(pis, "", "")) - (title ? long(left("", "x", "")) - long(left("", "", "")) - 1 : 0);
    if (title && most >= Math.min(TITLE, visibleWidth(title))) return left(pis, cut(title, most), "");
    const short = cut(title, TITLE), rest = room - long(left("", short, ""));
    return rest >= FOLDER ? left(cut(pis, rest, true), short, "") : undefined;
  };
  const last = f.forms.at(-1), beside = last && fitting(width - GAP - long(last));
  if (last && beside) return put(beside, last);
  const alone = fitting(width);
  if (alone) return put(alone);
  const rest = width - long(left("", "", ""));
  return put(rest >= 2 ? left(cut(pis, rest, true), "", "") : state ? [{ ...state, text: cut(state.text, width) }] : [dim(cut(pis, width))]);
}

/** pi's numbers on the left, then the model by its name. `line`: as pi writes it with enough room. Undefined: it's another line, or there's no room for more than
 * pi's own. */
export function secondLine(line: string, width: number, { provider, id, name }: Model): string | undefined {
  // pi has one run of spaces in it, before the model. The numbers may have colors.
  const runs = [...line.matchAll(/ {2,}/g)], run = runs[0];
  const [, right, end] = (run && /^([^\x1b]*)((?:\x1b\[[\d;]*m)*)$/.exec(line.slice(run.index + run[0].length))) ?? [];
  if (!run || runs.length > 1 || !right) return undefined;
  const from = right.startsWith(`(${provider}) `) ? `(${provider}) ` : "", after = right.slice(from.length + id.length);
  if (!right.startsWith(id, from.length) || (after && !after.startsWith(" "))) return undefined;
  const left = line.slice(0, run.index), room = width - visibleWidth(left), model = `${name}${after}`;
  const put = (text: string) => `${left}${" ".repeat(room - visibleWidth(text))}${text}${end}`;
  if (visibleWidth(from + model) + PI_GAP <= room) return put(from + model);
  return room - PI_GAP < TITLE ? undefined : put(cut(model, room - PI_GAP));
}

interface Drawn { render(width: number): string[] }
interface Tui { requestRender(): void; children?: readonly { children?: readonly Drawn[] }[] }
export interface Ui {
  theme: Theme;
  setStatus(key: string, text: string | undefined): void;
  setWidget(key: string, make: ((tui: Tui) => Drawn & { invalidate(): void }) | undefined, options?: { placement: "belowEditor" }): void;
}
/** `status`: the same as `remote`, for a line that isn't ours. */
export interface Shows extends Omit<First, "name"> { status?: readonly Part[] | undefined }
/** What pi has at the moment. `ours`: the model is one of HIC's. */
export interface Asked { name: () => string; model: () => (Model & { ours: boolean }) | undefined }

const NOTHING: Shows = { forms: [] };
const WIDGET = "hic-footer", STATUS = "hic";
/** On a footer that we draw into: how to stop. The package may be loaded again while pi runs. */
const OURS = Symbol.for("hic.footer");
type Ours = Drawn & { [OURS]?: () => void };

export class Footer {
  private ui: Ui | undefined;
  private tui: Tui | undefined;
  private shows: Shows = NOTHING;
  private known = "";
  private footer: Ours | undefined;
  /** What pi's footer draws without us. */
  private own: ((width: number) => string[]) | undefined;
  private status = "";
  private readonly asked: Asked;
  constructor(asked: Asked) { this.asked = asked; }

  begin(ui: Ui): void {
    this.end();
    this.ui = ui;
    // It has no line of its own: it's drawn before the footer each time, so it notices when that is another one.
    ui.setWidget(WIDGET, (tui) => {
      this.tui = tui;
      return { render: () => { try { this.place(); } catch { /* pi's lines are worth more than ours */ } return []; }, invalidate() { /* nothing is kept */ } };
    }, { placement: "belowEditor" });
  }

  show(shows: Shows): void {
    const now = JSON.stringify(shows);
    if (now === this.known) return;
    this.known = now;
    this.shows = shows;
    this.tui?.requestRender();
  }

  /** The model in use can do something else now. pi's footer keeps the size of its context until the next message. */
  again(): void {
    if (this.footer && "sessionStats" in this.footer) (this.footer as { sessionStats?: unknown }).sessionStats = undefined;
    this.tui?.requestRender();
  }

  /** It has been given pi's lines. */
  get on(): boolean { return this.ui !== undefined; }

  /** pi's footer is as it was. */
  end(): void {
    const { ui } = this;
    this.footer?.[OURS]?.();
    this.ui = this.tui = this.footer = this.own = undefined;
    this.shows = NOTHING;
    this.known = this.status = "";
    if (!ui) return;
    ui.setWidget(WIDGET, undefined);
    ui.setStatus(STATUS, undefined);
  }

  /** With a model from elsewhere, how our server is doing says nothing about this session. */
  private get now(): Shows { return this.asked.model()?.ours ? this.shows : { ...this.shows, forms: [] }; }

  private place(): void {
    const { ui } = this;
    if (!ui) return;
    const footer = this.tui?.children?.map((c) => c.children?.[0]).find((c) => typeof FooterComponent === "function" && c instanceof FooterComponent) as Ours | undefined;
    if (footer !== this.footer) {
      this.footer?.[OURS]?.();
      this.footer = footer;
      this.own = undefined;
      if (footer) this.into(footer);
    }
    const { status = [], forms: [form = []] } = this.now, there = status.length + form.length > 0 && this.first(this.own?.(WIDE)[0], WIDE) === undefined;
    const text = there ? paint(ui.theme, [...status, ...(status.length > 0 && form.length > 0 ? [dim("  ")] : []), ...form]) : "";
    if (text === this.status) return;
    this.status = text;
    ui.setStatus(STATUS, text || undefined); // the footer is drawn after this
  }

  private into(footer: Ours): void {
    footer[OURS]?.(); // left by one that was loaded before
    const was = Object.getOwnPropertyDescriptor(footer, "render"), before = footer.render, own = (width: number) => before.call(footer, width);
    let on = true;
    const render = (width: number): string[] => {
      const lines = own(width);
      if (!on) return lines;
      try { return this.change(lines, width, own); } catch { return lines; }
    };
    footer.render = render;
    this.own = own;
    footer[OURS] = () => {
      on = false;
      delete footer[OURS];
      // If somebody else did the same after us, ours stays below theirs and does nothing.
      if (footer.render !== render) return;
      if (was) Object.defineProperty(footer, "render", was); else delete (footer as Partial<Ours>).render;
    };
  }

  /** Undefined: it isn't pi's line as we know it. */
  private first(line: string | undefined, width: number): string | undefined {
    const { ui, now } = this;
    try { return ui && line !== undefined ? firstLine(line, width, { ...now, name: this.asked.name() }, (p) => paint(ui.theme, p)) : undefined; } catch { return undefined; }
  }

  private change(lines: string[], width: number, own: (width: number) => string[]): string[] {
    const model = this.asked.model(), { remote, forms } = this.now, more = remote !== undefined || forms.length > 0, named = model !== undefined && model.name !== model.id;
    if (lines.length < 2 || (!more && !named)) return lines;
    const wide = own(WIDE);
    return [(more ? this.first(wide[0], width) : undefined) ?? lines[0]!, (named ? secondLine(wide[1]!, width, model) : undefined) ?? lines[1]!, ...lines.slice(2)];
  }
}
