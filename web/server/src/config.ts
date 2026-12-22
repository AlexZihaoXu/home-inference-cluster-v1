// Server configuration: a JSON file (path from WEB_CONFIG, default ./config.json).
// The node key lives in its own file (node.key_file), never in the config or the repo.

import { readFileSync, statSync } from "node:fs";

export interface Config {
  listen: { host: string; port: number };
  /** Host headers the server answers to (DNS-rebinding guard). Empty: any. */
  allowedHosts: string[];
  node: { url: string; key: string; model?: string };
  dataDir: string;
  productName: string;
  userName: string;
  incognitoTtlS: number;
  /** Max image upload size in bytes. */
  maxUploadBytes: number;
  /** Folder with the built UI (index.html + assets). */
  uiDir: string;
  /** The chat's web tools: "real" (search and open pages on the internet), "stub" (canned results,
   * no network; for screenshots and tests) or "off". Only used when the node's model takes tools. */
  webTools: "real" | "stub" | "off";
}

type RawConfig = {
  listen?: { host?: string; port?: number };
  allowed_hosts?: string[];
  node?: { url?: string; key_file?: string; model?: string };
  data_dir?: string;
  product_name?: string;
  user_name?: string;
  incognito_ttl_s?: number;
  max_upload_mib?: number;
  ui_dir?: string;
  web_tools?: string;
};

const KNOWN = new Set([
  "listen", "allowed_hosts", "node", "data_dir", "product_name", "user_name", "incognito_ttl_s", "max_upload_mib", "ui_dir", "web_tools",
]);

export function parseConfig(raw: RawConfig, readKey: (path: string) => string): Config {
  for (const k of Object.keys(raw)) if (!KNOWN.has(k)) throw new Error(`config: unknown field "${k}"`);
  const url = raw.node?.url;
  if (!url || !/^https?:\/\//.test(url)) throw new Error("config: node.url must be an http(s) URL");
  if (!raw.node?.key_file) throw new Error("config: node.key_file is required");
  const key = readKey(raw.node.key_file).trim();
  if (key.length < 16) throw new Error("config: the node key file looks empty");
  const port = raw.listen?.port ?? 8480;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("config: listen.port is invalid");
  const webTools = raw.web_tools ?? "real";
  if (webTools !== "real" && webTools !== "stub" && webTools !== "off") throw new Error('config: web_tools must be "real", "stub" or "off"');
  return {
    listen: { host: raw.listen?.host ?? "127.0.0.1", port },
    allowedHosts: raw.allowed_hosts ?? [],
    node: { url: url.replace(/\/+$/, ""), key, model: raw.node.model },
    dataDir: raw.data_dir ?? "./data",
    productName: raw.product_name ?? "Placeholder",
    userName: raw.user_name ?? "Default User",
    incognitoTtlS: raw.incognito_ttl_s ?? 600,
    maxUploadBytes: Math.round((raw.max_upload_mib ?? 10) * 1024 * 1024),
    uiDir: raw.ui_dir ?? "./public",
    webTools,
  };
}

export function loadConfig(path = process.env.WEB_CONFIG ?? "./config.json"): Config {
  const raw = JSON.parse(readFileSync(path, "utf8")) as RawConfig;
  return parseConfig(raw, (p) => {
    const st = statSync(p);
    if (st.mode & 0o077) console.warn(`config: ${p} is readable by group or others (mode ${(st.mode & 0o777).toString(8)})`);
    return readFileSync(p, "utf8");
  });
}
