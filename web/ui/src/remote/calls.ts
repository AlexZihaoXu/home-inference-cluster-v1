// Requests about remote sessions. What is asked of pi is answered once pi has it; an error's message is for people.

import { call } from "@/lib/api";
import type { PairAnswer, Row } from "./types";

const at = (id: string) => `/api/remote/${encodeURIComponent(id)}`;
export const remote = {
  rows: () => call<{ rows: Row[] }>("GET", "/api/remote"),
  code: (id: string, code: string) => call<PairAnswer>("POST", `${at(id)}/code`, { code }),
  send: (id: string, text: string) => call<{ ok: true }>("POST", `${at(id)}/send`, { text }),
  answer: (id: string, item: string, a: { choice: number } | { text: string }) => call<{ ok: true }>("POST", `${at(id)}/answer`, { item, ...a }),
  stop: (id: string) => call<{ ok: true }>("POST", `${at(id)}/stop`, {}),
  off: (id: string) => call<{ ok: true }>("POST", `${at(id)}/off`, {}),
  remove: (id: string) => call<{ ok: true }>("DELETE", at(id)),
  removeDevice: (id: string) => call<{ ok: true }>("DELETE", `/api/remote/devices/${encodeURIComponent(id)}`),
};
