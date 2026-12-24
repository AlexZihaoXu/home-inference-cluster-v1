// Calls about the person's artifacts.

import { call } from "@/lib/api";
import type { Artifact, ArtifactVersion } from "./types";

const at = (id: string) => `/api/artifacts/${id}`;
export const artifacts = {
  get: (id: string) => call<{ artifact: Artifact; versions: ArtifactVersion[] }>("GET", at(id)),
  text: (id: string, n: number) => call<{ n: number; content: string }>("GET", `${at(id)}/text?v=${n}`),
  rename: (id: string, title: string) => call<{ artifact: Artifact }>("PATCH", at(id), { title }),
  restore: (id: string, version: number) => call<{ artifact: Artifact }>("POST", `${at(id)}/restore`, { version }),
  remove: (id: string) => call<{ ok: true }>("DELETE", at(id)),
  /** How many began in a chat. */
  begun: (chat: string) => call<{ begun: number }>("GET", `/api/chats/${chat}/artifacts`),
  /**
   * Saves a state of a chat's file. `newer`: the artifact it belongs to was changed elsewhere since, and nothing was saved;
   * `over` that version it's the next one, `anew` makes an artifact of its own.
   */
  save: (chat: string, file: string, how: { over?: number; anew?: boolean } = {}) =>
    call<{ artifact: Artifact; created?: boolean; same?: boolean; newer?: undefined } | { newer: Artifact; artifact?: undefined }>("POST", `/api/chats/${chat}/artifacts`, { file, ...how }),
};
