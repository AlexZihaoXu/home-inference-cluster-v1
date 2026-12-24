// The person's word on searching their other chats: only from the chat's owner, signed in, on the chat's own routes.

import { HttpError, json, ownChat, type Route } from "../http.ts";
import { type Answer, ANSWERS, type Approvals } from "./approvals.ts";

export const approvalRoutes = (approvals: Approvals): Route[] => [
  ownChat("POST", "/api/chats/:chat/approval", ({ body }, chat) => {
    if (!ANSWERS.includes(body.answer as Answer)) throw new HttpError(400, "unknown answer");
    if (!approvals.answer(chat.id, String(body.id ?? ""), body.answer as Answer)) throw new HttpError(409, "This question is over.");
    return json({ ok: true });
  }),
  ownChat("DELETE", "/api/chats/:chat/approval", (_c, chat) => {
    approvals.takeBack(chat.id);
    return json({ ok: true });
  }),
];
