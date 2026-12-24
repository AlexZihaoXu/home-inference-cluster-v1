// Reads one text aloud at a time (docs/read-aloud.md). The server makes the sound piece by piece; here the pieces are put one behind
// the other on the clock of the browser's audio, so nothing depends on when a timer fires. Text and sound are only ever in memory.
//
// Web Audio, not <audio>: it plays pieces without a gap between them, and needs nothing new in the page's Content-Security-Policy.
// Browsers let a page play only after a press, so the audio is started in the press itself, before there is any sound.

import { ApiError, sound } from "@/lib/api";
import { useSyncExternalStore } from "react";
import type { Sentence } from "./text";

const RATE = 24_000;
/** So much is made ahead. More would be for nothing when someone stops. */
const AHEAD_S = 25;
/** A sound that ends in the middle would click: it fades out in so many seconds. */
const FADE_S = 0.02;

/** getting: nothing is heard yet, or the next piece isn't there in time. */
export type Phase = "getting" | "reading";
let now: { id: string; phase: Phase } | null = null;
const listeners = new Set<() => void>();
const show = (next: typeof now) => {
  now = next;
  listeners.forEach((l) => l());
};
/** What goes on with the text called `id`. */
export const useReading = (id: string): Phase | null =>
  useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => (now?.id === id ? now.phase : null));

let audio: { ctx: AudioContext; meter: AnalyserNode } | null = null;
let end: (() => void) | null = null;
let resting = 0;

/** Safari's (16.4 and later): what a page's sound is. By default that of a page is silent when the phone's switch is on "silent", and
 * stops when the screen goes off; reading aloud is what one listens to, like a podcast. */
const setSession = (type: "playback" | "auto") => {
  const session = (navigator as { audioSession?: { type: string } }).audioSession;
  if (session) session.type = type;
};

export const stop = () => end?.();
/** Stops only what is called `id`. */
export const stopReading = (id: string) => void (now?.id === id && stop());

/** Call it in the press. `make`: the pieces, worked out after the button has changed. */
export function read(id: string, make: () => Sentence[], voice: string, failed: (message: string) => void) {
  stop();
  window.clearTimeout(resting);
  setSession("playback");
  if (!audio) {
    const ctx = new AudioContext();
    const meter = ctx.createAnalyser();
    meter.fftSize = 512;
    meter.connect(ctx.destination);
    audio = { ctx, meter };
  }
  const { ctx, meter } = audio;
  const started = ctx.resume().then(() => true, () => false);
  const out = ctx.createGain();
  out.connect(meter);
  const gone = new AbortController();
  const timers = new Set<number>();
  const sources = new Set<AudioBufferSourceNode>();
  const over = () => gone.signal.aborted;
  const phase = (p: Phase) => !over() && now?.phase !== p && show({ id, phase: p });
  /** At a time of the audio's clock. That stands still while the phone rings, so it's looked at again. */
  const when = (at: number, then: () => void) => {
    const left = (at - ctx.currentTime) * 1000;
    if (left <= 5) return then();
    const t = window.setTimeout(() => (timers.delete(t), !over() && when(at, then)), Math.max(left, ctx.state === "running" ? 0 : 250));
    timers.add(t);
  };
  const back = () => document.visibilityState === "visible" && ctx.state !== "running" && void ctx.resume().catch(() => {});
  document.addEventListener("visibilitychange", back);

  const finish = () => {
    if (over()) return;
    gone.abort();
    end = null;
    timers.forEach((t) => window.clearTimeout(t));
    document.removeEventListener("visibilitychange", back);
    out.gain.setTargetAtTime(0, ctx.currentTime, FADE_S / 4);
    sources.forEach((s) => s.stop(ctx.currentTime + 2 * FADE_S));
    window.setTimeout(() => out.disconnect(), 200);
    // Nothing plays any more: other apps may go on with their music.
    resting = window.setTimeout(() => {
      void ctx.suspend().catch(() => {});
      setSession("auto");
    }, 300);
    show(null);
  };
  end = finish;
  show({ id, phase: "getting" });

  const run = async () => {
    /** Where the last piece ends, and where the next one goes. */
    let ends = 0, at = 0;
    const heard = () => new Promise<void>((done) => when(ends, done));
    const get = (text: string) => sound({ text, voice }, gone.signal);
    try {
      await new Promise((go) => window.setTimeout(go));
      for (const piece of make()) {
        if (over()) return;
        // A phone between two networks: once more.
        const samples = await get(piece.text).catch((err) => {
          if (over() || !(err instanceof TypeError)) throw err;
          return new Promise((go) => window.setTimeout(go, 1500)).then(() => get(piece.text));
        });
        if (over()) return;
        if (!samples.length) continue;
        if (ctx.state !== "running" && !(await Promise.race([started, new Promise<false>((no) => window.setTimeout(() => no(false), 3000))]))) throw new Error("Your browser didn't let this page play sound. Try again.");
        if (over()) return;
        const buffer = ctx.createBuffer(1, samples.length, RATE);
        buffer.copyToChannel(samples, 0);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(out);
        const from = Math.max(at, ctx.currentTime + 0.03);
        source.start(from);
        sources.add(source);
        source.onended = () => sources.delete(source);
        ends = from + buffer.duration;
        const next = at = ends + piece.pause;
        when(from, () => phase("reading"));
        // Still nothing behind it when its pause is over: it says so.
        when(next, () => next === at && phase("getting"));
        if (at - ctx.currentTime > AHEAD_S) await new Promise<void>((go) => when(at - AHEAD_S, go));
      }
      await heard();
      finish();
    } catch (err) {
      if (over()) return;
      // What is there already is still read.
      if (ends) await heard();
      if (over()) return;
      finish();
      failed(err instanceof ApiError || !(err instanceof TypeError) ? (err as Error).message : "Reading aloud stopped: the connection is gone.");
    }
  };
  void run();
}

const wave = new Uint8Array(512);
/** How loud it is right now, 0 to 1. */
export function loudness(): number {
  if (!audio || !now) return 0;
  audio.meter.getByteTimeDomainData(wave);
  let sum = 0;
  for (const v of wave) sum += (v - 128) ** 2;
  return Math.min(1, Math.sqrt(sum / wave.length) / 22);
}
