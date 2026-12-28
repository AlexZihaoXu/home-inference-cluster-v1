// The tools for the user's notifications from HIC: send one, and see which they get. They're there when this pi has a key for HIC, in
// shared sessions and others. Only the message is sent, and which session it's from; the server keeps neither.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Access, askHic } from "../../hic-core/src/ask.ts";
import type { Computer } from "../../hic-core/src/computer.ts";
import { joinHic, versionOf } from "../../hic-core/src/hub.ts";
import { oneLine } from "../../hic-core/src/protocol.ts";
import { hideSecrets } from "../../hic-core/src/secrets.ts";

const LONGEST = 200;

export const NOTIFY = {
  name: "notify", label: "notify",
  description: "Send a notification to the user's phone and computers, through HIC, which they see also when they aren't looking at pi. It takes them away from what they're doing, so send one only for something they'd want to know now. "
    + "Start with what they'd act on: \"The tests fail: 2 in login\" says more than \"Task finished\". Plain text on one line, no Markdown, and no secrets, as it can be read on a locked screen. "
    + "The answer says if it was sent. If it wasn't, go on without it: that's never a mistake to fix, and nothing to try another way. While the user is at this session in HIC none is sent, unless you say `anyway`.",
  promptSnippet: "Send a notification to the user's phone and computers",
  // In pi's system prompt, for as long as the tool is there.
  promptGuidelines: [
    "When you want the user's attention, use notify: you can't go on without their decision or answer, something failed that they have to know about, work that took minutes is done, or they asked to be told. Nobody tells them otherwise that you are done. Send it before you ask or finish, and still write everything in your answer too.",
    "Don't use notify for progress, for quick answers, or twice for the same thing: each one interrupts the user.",
  ],
  parameters: {
    type: "object",
    properties: { message: { type: "string", description: `What to tell them, at most ${LONGEST} characters` }, anyway: { type: "boolean", description: "Send it also while the user is at this session in HIC. Only if they asked for a notification, for example to try it" } },
    required: ["message"],
  },
} as const;

export const SETTINGS = {
  name: "notification_settings", label: "notification settings",
  description: "Which notifications the user gets from HIC, and on how many devices, as it is at this moment. They change this whenever they like, so an earlier answer may no longer be true: call it again each time before you rely on it or say something about it. "
    + "You don't need it before notify, which says itself if nothing was sent. It only reads: the user changes it in HIC, under Settings, Notifications.",
  promptSnippet: "See which notifications the user gets from HIC right now",
  promptGuidelines: ["Call notification_settings before you say anything about whether or when the user will be notified. They can change it at any time, so call it again each time instead of relying on what it said earlier."],
  parameters: { type: "object", properties: {} },
} as const;

type Json = Record<string, any>;
const WHERE = "in HIC, under Settings, Notifications";
const NOT_SENT: Record<string, string> = {
  off: `the user has turned off messages from pi. That's their choice; they can turn them on again ${WHERE}`,
  no_device: `no device of the user gets notifications. If they'd like them, they turn them on ${WHERE}, on each device`,
  open: "the user is at this session in HIC right now, so they see what you write. If they asked for a notification, call notify again with anyway: true",
  failed: "none of the user's devices could be reached",
};
const KINDS: Record<string, string> = {
  pi_question: "When pi asks a question or for permission, in a session with remote control", chat_done: "When an answer in a web chat is ready", pi_error: "When pi stopped with an error, in a session with remote control", pi_message: "Your own messages, with notify",
};

const VERSION = versionOf(import.meta.url);
export default (pi: ExtensionAPI): (() => boolean) => joinHic(pi, "notify", VERSION, (base) => new NotifyTools(pi, base));

export interface NotifyOptions { computer: Computer; access: (c: ExtensionContext) => Promise<Access | undefined>; fetch?: typeof fetch }

export class NotifyTools {
  private there = false;
  private readonly pi: ExtensionAPI;
  private readonly o: NotifyOptions;
  constructor(pi: ExtensionAPI, o: NotifyOptions) { this.pi = pi; this.o = o; }

  /** For each session: once there's a key. Another package's tool with one of the names stays. */
  async begin(c: ExtensionContext): Promise<void> {
    if (this.there || !(await this.o.access(c))) return;
    this.there = true;
    const taken = new Set(this.pi.getAllTools().map((t) => t.name));
    const add = (t: typeof NOTIFY | typeof SETTINGS, run: (a: Json, c: ExtensionContext, signal?: AbortSignal) => Promise<string>) => {
      if (taken.has(t.name)) return;
      this.pi.registerTool({ ...t, execute: async (_id: string, a: Json, signal: AbortSignal | undefined, _update: unknown, ctx: ExtensionContext) => ({ content: [{ type: "text", text: await run(a, ctx, signal) }], details: {} }) } as never);
    };
    add(NOTIFY, (a, ctx, signal) => this.send(a, ctx, signal));
    add(SETTINGS, (_a, ctx, signal) => this.settings(ctx, signal));
  }

  async tell(c: ExtensionContext, message: string): Promise<void> { await this.ask(c, "POST", { message: message.slice(0, LONGEST), session: { id: c.sessionManager.getSessionId(), device: this.o.computer.device() } }); }

  private async send(a: Json, c: ExtensionContext, signal?: AbortSignal): Promise<string> {
    const message = hideSecrets(oneLine(a.message, 4000), [(await this.to(c)).key]);
    if (!message) throw new Error("message is needed: what to tell the user.");
    if (message.length > LONGEST) throw new Error(`Not sent: the message has ${message.length} characters. Say it in at most ${LONGEST}.`);
    const said = await this.ask(c, "POST", { message, ...(a.anyway === true ? { anyway: true } : {}), session: { id: c.sessionManager.getSessionId(), device: this.o.computer.device() } }, signal);
    if (said.sent === true) return `Sent to ${devices(said.devices)}.`;
    return `Not sent: ${NOT_SENT[String(said.why)] ?? "HIC didn't say why"}.`;
  }

  private async settings(c: ExtensionContext, signal?: AbortSignal): Promise<string> {
    const said = await this.ask(c, "GET", undefined, signal), kinds: Json = said.kinds !== null && typeof said.kinds === "object" ? said.kinds : {};
    const lines = Object.entries(KINDS).filter(([k]) => typeof kinds[k] === "boolean").map(([k, words]) => `- ${words}: ${kinds[k] ? "on" : "off"}`);
    const now = said.can_send === true ? "A message with notify would be sent." : `A message with notify wouldn't be sent: ${NOT_SENT[String(said.why)] ?? "HIC didn't say why"}.`;
    return [`Right now (the user can change it at any time, ${WHERE}):`, `- Devices that get notifications: ${Number(said.devices) || 0}`, ...lines,
      ...(typeof said.names === "boolean" ? [`- Session names in notifications: ${said.names ? "shown" : "not shown"}`] : []), now].join("\n");
  }

  private async to(c: ExtensionContext): Promise<Access> {
    const to = await this.o.access(c);
    if (!to) throw new Error("There is no key for HIC any more, so it can't send notifications.");
    return to;
  }

  private async ask(c: ExtensionContext, method: string, body: Json | undefined, signal?: AbortSignal): Promise<Json> {
    return (await askHic(await this.to(c), method, "/v1/notifications", body, { fetch: this.o.fetch, signal, stopped: "Stopped. It may have been sent all the same.", old: "This HIC server has no notifications yet. It has to be updated first." })).body;
  }
}

const devices = (n: unknown) => (n === 1 ? "1 device" : `${Number(n) || 0} devices`);
