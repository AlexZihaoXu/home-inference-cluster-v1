// The model's tool for a link to download a file of the chat (INF-37).

import type { AgentTool } from "@earendil-works/pi-agent-core";
import { cleanPath } from "../files/paths.ts";
import type { FileSpace } from "../files/tools.ts";
import type { FileView } from "../steps.ts";
import type { Downloads } from "./store.ts";

export const LINK_TOOL = "download_link";

/** `address`: where the person has the app open, such as https://hic.example; null: unknown, so the link has none. */
export interface LinkTool { downloads: Downloads; space: FileSpace; person: string; chat: string; address: string | null }

export function makeLinkTool({ downloads, space, person, chat, address }: LinkTool): AgentTool {
  return {
    name: LINK_TOOL, label: "Make a download link", executionMode: "sequential",
    description: "Make a link that downloads one file of this chat as it is now. It works for 24 hours and only for the user, signed in. The user can already download each file from its card, so only make one when they want a link.",
    parameters: { type: "object", properties: { path: { type: "string", description: "Path of the file" } }, required: ["path"] },
    async execute(_id, params) {
      const raw = (params as { path?: unknown }).path;
      const view = (v: Partial<FileView>): { view: FileView } => ({ view: { kind: "file", op: "link", path: typeof raw === "string" ? raw.slice(0, 200) : "", ...v } });
      try {
        // Named as Python saved it, "out/budget.xlsx", which is budget.xlsx here.
        const path = cleanPath(raw), saved = path.replace(/^out\//, "");
        const f = space.need(!space.files.get(path) && space.files.get(saved) ? saved : path);
        const d = downloads.add({ user_id: person, chat_id: chat, path: f.path, file_id: f.upload ? null : f.id, upload_id: f.upload?.id ?? null });
        return {
          content: [{ type: "text", text: `${address ?? ""}/d/${d.token}\nThis downloads ${f.path} as it is now. It works until ${new Date(d.expires_at).toISOString().slice(0, 16).replace("T", " ")} UTC, only for the user and only while they are signed in, and ends when the file or the chat is deleted. Give it as a link with the file's name as its text, and say that it works for 24 hours and only for them.` }],
          details: view({ path: f.path, ...(f.title ? { title: f.title } : {}), ...(f.upload ? { label: f.upload.info.label } : {}) }),
        };
      } catch (err) {
        const text = err instanceof Error ? err.message : String(err);
        return { content: [{ type: "text", text }], details: view({ error: text.slice(0, 300) }), isError: true };
      }
    },
  };
}
