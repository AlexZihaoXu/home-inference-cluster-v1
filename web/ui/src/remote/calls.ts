// Requests about remote sessions. What is asked of pi is answered once pi has it; an error's message is for people.

import { call } from "@/lib/api";
import type { Row } from "./types";

const at = (id: string) => `/api/remote/${encodeURIComponent(id)}`;
export const remote = {
  rows: () => call<{ rows: Row[] }>("GET", "/api/remote"),
  send: (id: string, text: string) => call<{ ok: true; /** It was a slash command: no message comes of it. */ ran?: true }>("POST", `${at(id)}/send`, { text }),
  answer: (id: string, item: string, a: { choice: number } | { text: string }) => call<{ ok: true }>("POST", `${at(id)}/answer`, { item, ...a }),
  stop: (id: string) => call<{ ok: true }>("POST", `${at(id)}/stop`, {}),
  end: (id: string, program: string) => call<{ ok: true }>("POST", `${at(id)}/end`, { program }),
  rename: (id: string, name: string) => call<{ ok: true }>("POST", `${at(id)}/name`, { name }),
  off: (id: string) => call<{ ok: true }>("POST", `${at(id)}/off`, {}),
  remove: (id: string) => call<{ ok: true }>("DELETE", at(id)),
  removeDevice: (id: string) => call<{ ok: true }>("DELETE", `/api/remote/devices/${encodeURIComponent(id)}`),
};
