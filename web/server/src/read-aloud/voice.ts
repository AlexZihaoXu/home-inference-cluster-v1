// Has a text read aloud, in the container beside this one (web/voice, docs/read-aloud.md). Text and sound only pass through: they're
// stored nowhere, and no log line says anything about them. What comes back is taken for samples and nothing more.

import { Turns } from "../python/turns.ts";

export interface VoiceInfo {
  id: string;
  name: string;
  about: string;
}
/** The better ones in English, by the makers' own marks (VOICES.md of Kokoro-82M); the first is the best, and the default. The
 * container knows the same (web/voice/words.py). */
export const VOICES: readonly VoiceInfo[] = [
  { id: "af_heart", name: "Heart", about: "American, female" },
  { id: "af_bella", name: "Bella", about: "American, female" },
  { id: "af_nicole", name: "Nicole", about: "American, female, quiet" },
  { id: "bf_emma", name: "Emma", about: "British, female" },
  { id: "am_michael", name: "Michael", about: "American, male" },
];
/** Letters of one piece. The page sends at most 240 (ui/src/read-aloud/text.ts). */
export const MOST = 500;
/** Two bytes a sample, 24,000 a second. No piece takes two minutes to say. */
const MOST_BYTES = 120 * 48_000;

/** It isn't read, and this says why, in words for the page. */
export class VoiceFailed extends Error {
  constructor(message: string, readonly reason: "down" | "busy" | "too_large" | "cancelled") {
    super(message);
  }
}
const DOWN = "Reading aloud isn't available right now. Try again in a moment.";

export class Voice {
  // It reads one piece at a time. A page asks for one after the other, so people who listen at the same time take turns.
  private readonly turns = new Turns({ atOnce: 1, personWaiting: 2, waiting: 8 });
  private readonly times: { waitMs: number; readMs: number; healthMs: number; keepMs: number; lookMs: number };
  private known: { there: boolean; at: number } | null = null;

  /** `url`: the container's, such as http://voice:8494. */
  constructor(private readonly url: string, times: Partial<Voice["times"]> = {}) {
    this.times = { waitMs: 30_000, readMs: 45_000, healthMs: 500, keepMs: 15_000, lookMs: 1500, ...times };
  }

  /** Those that can be used now: none when the container doesn't answer. */
  async voices(): Promise<readonly VoiceInfo[]> {
    const known = this.known && performance.now() - this.known.at <= this.times.keepMs ? this.known.there : await this.there();
    return known ? VOICES : [];
  }
  private async there(): Promise<boolean> {
    const there = await fetch(`${this.url}/health`, { signal: AbortSignal.timeout(this.times.healthMs), redirect: "error" }).then((r) => r.ok, () => false);
    this.known = { there, at: performance.now() };
    return there;
  }

  /** The text as samples, 16 bits each (little-endian); none when there is nothing to say in it. Ends when `signal` is aborted, in the container too. */
  async read(person: string, text: string, voice: string, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
    const cancelled = () => new VoiceFailed("Cancelled.", "cancelled");
    if (signal.aborted) throw cancelled();
    const leave = await this.turns.take(person, () => {}, this.times.waitMs, signal);
    if (!leave) throw signal.aborted ? cancelled() : new VoiceFailed("Several people are listening right now. Try again in a moment.", "busy");
    // It answers "are you there" also while it reads. Without this, a container that is gone would be waited for until the time is up.
    const lost = new AbortController();
    const look = setInterval(() => void this.there().then((there) => there || lost.abort(new Error("it's gone"))), this.times.lookMs);
    try {
      const res = await fetch(`${this.url}/speak`, { method: "POST", body: JSON.stringify({ text: text.toWellFormed(), voice }), redirect: "error", signal: AbortSignal.any([signal, lost.signal, AbortSignal.timeout(this.times.readMs)]) });
      if (res.status === 204) return new Uint8Array();
      if (res.status === 413) throw new VoiceFailed("This part is too long to be read aloud.", "too_large");
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const parts: Uint8Array[] = [];
      let size = 0;
      for await (const p of res.body as unknown as AsyncIterable<Uint8Array>) {
        size += p.length;
        if (size > MOST_BYTES) throw new Error("too much sound");
        parts.push(p);
      }
      const all = new Uint8Array(size - (size % 2));
      let at = 0;
      for (const p of parts) (all.set(p.subarray(0, all.length - at), at), at += p.length);
      return all;
    } catch (err) {
      if (signal.aborted) throw cancelled();
      if (err instanceof VoiceFailed) throw err;
      console.warn(`voice: ${(err as Error).name === "TimeoutError" ? "no answer in time" : (err as Error).message}`);
      throw new VoiceFailed(DOWN, "down");
    } finally {
      clearInterval(look);
      leave();
    }
  }
}
