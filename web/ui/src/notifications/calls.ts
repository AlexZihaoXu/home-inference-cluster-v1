// Requests about notifications: which ones, and to which devices.

import { call } from "@/lib/api";

export type Kind = "chat_done" | "pi_question" | "pi_error" | "pi_message" | "node_down";
export interface Device {
  id: string;
  name: string;
  added: number;
  /** When a notification last reached it. */
  last_ok: number | null;
  /** The one this page is on. */
  here: boolean;
}
export interface Notifications {
  /** The server's public key, which a browser subscribes with. */
  key: string;
  /** `node_down`: only admins have it. */
  kinds: Record<Exclude<Kind, "node_down">, boolean> & { node_down?: boolean };
  /** They say the names of chats and sessions. */
  names: boolean;
  devices: Device[];
}

const ALL = "/api/notifications";
const at = (id: string) => `${ALL}/devices/${encodeURIComponent(id)}`;
export const notifications = {
  get: () => call<Notifications>("GET", ALL),
  change: (c: { kinds?: Partial<Record<Kind, boolean>>; names?: boolean }) => call<Notifications>("PATCH", ALL, c),
  add: (s: PushSubscription, name: string) => {
    const { endpoint, keys } = s.toJSON();
    return call<Notifications>("POST", `${ALL}/devices`, { endpoint, keys, name });
  },
  remove: (id: string) => call<Notifications>("DELETE", at(id)),
  test: (id: string) => call<{ sent: true }>("POST", `${at(id)}/test`, {}),
};
