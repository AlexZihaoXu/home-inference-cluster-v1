// Entry point: load the config, open the database, serve the API and the UI. `reset-password`, `allow-people` and `backup`
// do only that.

import { allowPeople } from "./accounts/allow-people.ts";
import { resetPassword } from "./accounts/reset-password.ts";
import { createApp } from "./app.ts";
import { backup } from "./backup.ts";
import { loadConfig } from "./config.ts";
import { Converter } from "./convert/client.ts";
import { cleanBackups, runCleaning } from "./forget/copies.ts";
import { LEAVE, leave } from "./leave.ts";
import { MAX_BODY } from "./outside/limits.ts";
import { Maps } from "./maps/maps.ts";
import { Python } from "./python/client.ts";
import { Voice } from "./read-aloud/voice.ts";
import { UPLOAD_LIMITS } from "./uploads/uploads.ts";

const [command, ...args] = process.argv.slice(2);
if (command === "reset-password") {
  const { dataDir, google } = loadConfig();
  if (google) {
    console.error("reset-password: people sign in with Google here, there are no passwords");
    process.exit(1);
  }
  process.exit(await resetPassword(dataDir, args));
}
if (command === "allow-people") process.exit(await allowPeople(loadConfig(), args));
if (command === "clean-backups") process.exit(await cleanBackups(args)); // the app's own, see forget/copies.ts
if (command === "backup") process.exit(await backup(loadConfig().dataDir, args));
if (command !== undefined) {
  console.error(`unknown command "${command}"; there are: reset-password [email], allow-people, backup <folder>`);
  process.exit(2);
}

const config = loadConfig();
// Set by the compose files, which start the converter beside this. Without it, documents are kept but not read.
const convertUrl = process.env.CONVERT_URL;
// The same for the container that runs Python. Without it, the model has no tool for that.
const pythonUrl = process.env.PYTHON_URL;
// And for the one that reads answers aloud. Without it, the page doesn't offer that.
const voiceUrl = process.env.VOICE_URL;
// The folder with the map files (docs/maps.md). Without them, the model isn't offered maps.
const mapsDir = process.env.MAPS_DIR;
const maps = mapsDir ? new Maps(mapsDir) : undefined;
if (maps) console.log(maps.now ? `maps: up to zoom ${maps.now.zoom}, ${maps.places.streets ? "with the list of places" : "without a list of places (docs/maps.md)"}` : "maps: no files there");
// Where `web.sh backup prod` puts its copies, also set there: deleted chats are taken out of them.
const backups = process.env.BACKUPS_DIR;
const app = createApp(config, {
  ...(convertUrl ? { documents: new Converter(convertUrl) } : {}),
  ...(pythonUrl ? { python: new Python(pythonUrl) } : {}),
  ...(voiceUrl ? { voice: new Voice(voiceUrl) } : {}),
  ...(maps ? { maps } : {}),
  ...(backups ? { backups: { folder: backups, clean: runCleaning } } : {}),
});

const server = Bun.serve({
  hostname: config.listen.host,
  port: config.listen.port,
  // The largest of what the app and the API for other programs take; each has its own, smaller limit.
  // Far above that, Bun hangs up without a word; below, each part says itself what is too large, before it reads any of it.
  maxRequestBodySize: 2 * Math.max(config.maxUploadBytes, UPLOAD_LIMITS.file, MAX_BODY),
  // A tunnel or proxy in front keeps connections for its next requests (cloudflared: 90 s) and must not find one closed. What
  // may be silent for longer sets its own limit (server.timeout).
  idleTimeout: 120,
  fetch: (req, srv) => app.fetch(req, srv),
  websocket: app.websocket,
});

console.log(`web: listening on http://${server.hostname}:${server.port}`);

const sweeper = setInterval(() => {
  try {
    app.sweep();
  } catch (err) {
    console.error("sweep failed:", err);
  }
}, 30_000);
app.sweep();

let stopping = false;
async function stop(signal: string) {
  // Whoever presses Ctrl+C twice doesn't want to wait.
  if (stopping) { if (signal === "SIGINT") process.exit(1); return; }
  stopping = true;
  console.log(`web: ${signal}, stopping`);
  clearInterval(sweeper);
  const cut = await leave(app).catch(() => 0);
  if (cut > 0) console.log(`web: answers that were not done in ${LEAVE.writing / 1000} s: ${cut}`);
  void server.stop(true);
  await Promise.race([app.shutdown(), Bun.sleep(1500)]);
  process.exit(0);
}
process.on("SIGTERM", () => void stop("SIGTERM"));
process.on("SIGINT", () => void stop("SIGINT"));
