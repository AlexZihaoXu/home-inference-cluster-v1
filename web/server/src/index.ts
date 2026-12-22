// Entry point: load the config, open the database, serve the API and the UI. `reset-password` does only that.

import { resetPassword } from "./accounts/reset-password.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";

const [command, ...args] = process.argv.slice(2);
if (command === "reset-password") process.exit(await resetPassword(loadConfig().dataDir, args));
if (command !== undefined) {
  console.error(`unknown command "${command}"; there is only: reset-password [email]`);
  process.exit(2);
}

const config = loadConfig();
const app = createApp(config);

const server = Bun.serve({
  hostname: config.listen.host,
  port: config.listen.port,
  maxRequestBodySize: config.maxUploadBytes + 1024 * 1024,
  idleTimeout: 30,
  fetch: (req, srv) => app.fetch(req, srv),
});

console.log(`web: listening on http://${server.hostname}:${server.port} (node ${new URL(config.node.url).host})`);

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
  if (stopping) return;
  stopping = true;
  console.log(`web: ${signal}, stopping`);
  clearInterval(sweeper);
  void server.stop(true);
  await Promise.race([app.shutdown(), Bun.sleep(1500)]);
  process.exit(0);
}
process.on("SIGTERM", () => void stop("SIGTERM"));
process.on("SIGINT", () => void stop("SIGINT"));
