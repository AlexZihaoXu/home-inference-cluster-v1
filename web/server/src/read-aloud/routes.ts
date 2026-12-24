// Reading aloud, for the page (docs/read-aloud.md): a piece of text in, its sound out. Nothing of it is kept.

import { HttpError, type Route, signedIn } from "../http.ts";
import { MOST, type Voice, VoiceFailed, VOICES } from "./voice.ts";

const STATUS = { down: 503, busy: 503, too_large: 413, cancelled: 499 } as const;

export const readAloudRoutes = (voice: Voice | undefined): Route[] => [
  signedIn("POST", "/api/read-aloud", async ({ req, body }, me) => {
    if (!voice) throw new HttpError(503, "Reading aloud isn't set up on this server.");
    const { text, voice: who } = body;
    if (typeof text !== "string" || !text.trim()) throw new HttpError(400, "no text");
    if (text.length > MOST) throw new HttpError(413, `at most ${MOST} characters at once`);
    if (!VOICES.some((v) => v.id === who)) throw new HttpError(400, "unknown voice");
    try {
      const sound = await voice.read(me.user.id, text, who as string, req.signal);
      return new Response(sound, { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" } });
    } catch (err) {
      if (err instanceof VoiceFailed) throw new HttpError(STATUS[err.reason], err.message);
      throw err;
    }
  }),
];
