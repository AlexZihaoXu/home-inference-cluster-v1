// Requests about remote sessions. What is asked of pi is answered once pi has it; an error's message is for people.

import { call, sendBody } from "@/lib/api";
import type { Row } from "./types";

const at = (id: string) => `/api/remote/${encodeURIComponent(id)}`;
export const remote = {
  rows: () => call<{ rows: Row[] }>("GET", "/api/remote"),
  send: (id: string, text: string) => call<{ ok: true; /** It was a slash command: no message comes of it. */ ran?: true }>("POST", `${at(id)}/send`, { text }),
  sendFiles: (id: string, text: string, files: readonly File[], onProgress: (part: number) => void) => {
    const form = new FormData();
    form.set("text", text);
    for (const f of files) form.append("file", f);
    return sendBody<{ ok: true; ran?: true }>(`${at(id)}/send`, form, onProgress);
  },
  answer: (id: string, item: string, a: { choice: number } | { text: string }) => call<{ ok: true }>("POST", `${at(id)}/answer`, { item, ...a }),
  stop: (id: string) => call<{ ok: true }>("POST", `${at(id)}/stop`, {}),
  /** Stops it, and it reads at once what waits. */
  interrupt: (id: string) => call<{ ok: true }>("POST", `${at(id)}/interrupt`, {}),
  /** Ends the step that a helper is at, and it reads at once what waits there. */
  interruptHelper: (id: string, agent: string) => call<{ ok: true }>("POST", `${at(id)}/interrupt`, { agent }),
  end: (id: string, program: string) => call<{ ok: true }>("POST", `${at(id)}/end`, { program }),
  endHelper: (id: string, agent: string) => call<{ ok: true }>("POST", `${at(id)}/end`, { agent }),
  removeJob: (id: string, job: string) => call<{ ok: true }>("POST", `${at(id)}/end`, { job }),
  /** For a helper: one at work reads it after its step, one that is done goes on with it. */
  tell: (id: string, agent: string, text: string) => call<{ ok: true }>("POST", `${at(id)}/tell`, { agent, text }),
  rename: (id: string, name: string) => call<{ ok: true }>("POST", `${at(id)}/name`, { name }),
  off: (id: string) => call<{ ok: true }>("POST", `${at(id)}/off`, {}),
  remove: (id: string) => call<{ ok: true }>("DELETE", at(id)),
  removeDevice: (id: string) => call<{ ok: true }>("DELETE", `/api/remote/devices/${encodeURIComponent(id)}`),
};
