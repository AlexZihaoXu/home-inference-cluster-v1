// Visitors who come over plain http, where the app is behind a proxy that offers both (`https` in the config). The scheme is
// what the proxy says. Cloudflare sends it to its tunnel in X-Forwarded-Proto, and overwrites what a visitor put there; for
// CF-Visitor, which has it too, its documentation doesn't say that. So either of them is enough to count as http: whoever
// forges one only shuts themselves out. Neither: a request from this machine, such as the container's own check.

import type { Config } from "./config.ts";
import { fail } from "./http.ts";
import { ApiError } from "./outside/errors.ts";

export function cameOverHttp(req: Request): boolean {
  if ((req.headers.get("x-forwarded-proto") ?? "").split(",").some((s) => s.trim().toLowerCase() === "http")) return true;
  return /"scheme"\s{0,9}:\s{0,9}"http"/i.test((req.headers.get("cf-visitor") ?? "").slice(0, 1000));
}

/** The answer for them, before anything else has looked at the request. Never a session, a key or a password over http. */
export function toHttps(req: Request, url: URL, config: Pick<Config, "allowedHosts">): Response {
  const host = req.headers.get("host") ?? "";
  // Only a name from the config is ever repeated: with any other, this would send people wherever a link says.
  const known = config.allowedHosts.includes(host);
  if (/^\/v1(\/|$)/.test(url.pathname)) {
    return new ApiError(403, "https_required", `Use https://${known ? `${host}/v1` : ""} as the address. If you sent an API key, it went over the network unprotected: delete it in the settings and make a new one.`).response();
  }
  if (/^\/api(\/|$)/.test(url.pathname) || (req.method !== "GET" && req.method !== "HEAD")) return fail(403, "Open this page with https:// in its address.");
  if (!known) return fail(421, "unknown host");
  // `pathname` starts with a slash and comes after the host, so nothing in it can make this another address.
  return new Response(null, { status: 308, headers: { Location: `https://${host}${url.pathname}${url.search}`, "Cache-Control": "no-store" } });
}
