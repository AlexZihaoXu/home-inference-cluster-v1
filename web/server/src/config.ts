// Server configuration: a JSON file (path from WEB_CONFIG, default ./config.json).
// The node key lives in its own file (node.key_file), never in the config or the repo.

import { existsSync, readFileSync, statSync } from "node:fs";

export interface Config {
  listen: { host: string; port: number };
  /** Host headers the server answers to (DNS-rebinding guard). Empty: any. */
  allowedHosts: string[];
  node: { url: string; key: string; model?: string };
  dataDir: string;
  productName: string;
  /** How long after the start the first admin can be created, in seconds. */
  adminSetupWindowS: number;
  /** People reach the page over HTTPS (a proxy in front): the cookie is then sent over HTTPS only. */
  https: boolean;
  /** The header a proxy in front puts the visitor's address in. Without it (undefined) the connection's own is used:
   * visitors can send any header themselves. */
  clientAddressHeader?: string;
  incognitoTtlS: number;
  /** Most tokens one model turn may write, thinking included. The model's own context can make it less. */
  maxOutputTokens: number;
  /** Tokens a reply writes before others get a turn at the node (node-queue.ts), until an admin sets it in the app. */
  sliceTokens: number;
  /** Max image upload size in bytes. */
  maxUploadBytes: number;
  /** Folder with the built UI (index.html + assets). */
  uiDir: string;
  /** The chat's web tools: "real" (search and open pages on the internet), "stub" (canned results,
   * no network; for screenshots and tests) or "off". Only used when the node's model takes tools. */
  webTools: "real" | "stub" | "off";
  /** Exa API key for web search (from exa_key_file). With it, Exa is tried first; without it, search uses
   * the keyless services (search.ts). */
  exaKey?: string;
  /** Nodes whose web proxy the web tools use, in order (first available). Empty: this server's own connection. */
  webProxy: Array<{ name: string; url: string; key: string }>;
}

type RawConfig = {
  listen?: { host?: string; port?: number };
  allowed_hosts?: string[];
  node?: { url?: string; key_file?: string; model?: string };
  data_dir?: string;
  product_name?: string;
  /** Until accounts there was one user with this name. Ignored; still allowed so that older files load. */
  user_name?: string;
  admin_setup_window_s?: number;
  https?: boolean;
  client_address_header?: string;
  incognito_ttl_s?: number;
  max_output_tokens?: number;
  slice_tokens?: number;
  max_upload_mib?: number;
  ui_dir?: string;
  web_tools?: string;
  /** Optional file holding an Exa API key. A missing file is not an error: search falls back to keyless. */
  exa_key_file?: string;
  /** Node web proxies (docs/node-api.md §12), each with its own key file (a key with the node's "web" permission).
   * A missing key file skips that node with a warning: the tools then use this server's own connection. */
  web_proxy?: { nodes?: Array<{ url?: string; key_file?: string }> };
};

const KNOWN = new Set([
  "listen", "allowed_hosts", "node", "data_dir", "product_name", "user_name", "admin_setup_window_s", "https", "client_address_header", "incognito_ttl_s", "max_output_tokens", "slice_tokens", "max_upload_mib", "ui_dir", "web_tools", "exa_key_file", "web_proxy",
]);

export function parseConfig(
  raw: RawConfig,
  readKey: (path: string) => string,
  readOptionalKey: (path: string, what?: string) => string | undefined = () => undefined,
): Config {
  for (const k of Object.keys(raw)) if (!KNOWN.has(k)) throw new Error(`config: unknown field "${k}"`);
  const url = raw.node?.url;
  if (!url || !/^https?:\/\//.test(url)) throw new Error("config: node.url must be an http(s) URL");
  if (!raw.node?.key_file) throw new Error("config: node.key_file is required");
  const key = readKey(raw.node.key_file).trim();
  if (key.length < 16) throw new Error("config: the node key file looks empty");
  const port = raw.listen?.port ?? 8480;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("config: listen.port is invalid");
  const maxOutputTokens = raw.max_output_tokens ?? 65536;
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1) throw new Error("config: max_output_tokens must be a whole number above 0");
  const sliceTokens = raw.slice_tokens ?? 2048;
  if (!Number.isInteger(sliceTokens) || sliceTokens < 1) throw new Error("config: slice_tokens must be a whole number above 0");
  const adminSetupWindowS = raw.admin_setup_window_s ?? 300;
  if (!Number.isInteger(adminSetupWindowS) || adminSetupWindowS < 0 || adminSetupWindowS > 3600) throw new Error("config: admin_setup_window_s must be a whole number from 0 to 3600");
  if (raw.https !== undefined && typeof raw.https !== "boolean") throw new Error("config: https must be true or false");
  if (raw.client_address_header !== undefined && !/^[A-Za-z0-9-]{1,64}$/.test(raw.client_address_header)) throw new Error("config: client_address_header must be a header name");
  const webTools = raw.web_tools ?? "real";
  if (webTools !== "real" && webTools !== "stub" && webTools !== "off") throw new Error('config: web_tools must be "real", "stub" or "off"');
  let exaKey: string | undefined;
  if (raw.exa_key_file) {
    exaKey = readOptionalKey(raw.exa_key_file)?.trim() || undefined;
    if (exaKey !== undefined && !/^[A-Za-z0-9_-]{16,200}$/.test(exaKey)) throw new Error("config: the Exa key file does not hold a valid key");
  }
  const webProxy: Config["webProxy"] = [];
  if (raw.web_proxy !== undefined) {
    for (const k of Object.keys(raw.web_proxy ?? {})) if (k !== "nodes") throw new Error(`config: unknown field "web_proxy.${k}"`);
    for (const [i, n] of (raw.web_proxy?.nodes ?? []).entries()) {
      for (const k of Object.keys(n ?? {})) if (k !== "url" && k !== "key_file") throw new Error(`config: unknown field "web_proxy.nodes[${i}].${k}"`);
      if (!n?.url || !/^https?:\/\//.test(n.url)) throw new Error(`config: web_proxy.nodes[${i}].url must be an http(s) URL`);
      if (!n.key_file) throw new Error(`config: web_proxy.nodes[${i}].key_file is required`);
      const key = readOptionalKey(n.key_file, "web proxy")?.trim();
      if (!key) continue;
      if (!/^[\x21-\x7e]{32,512}$/.test(key)) throw new Error(`config: the key file of web_proxy.nodes[${i}] does not hold a valid key`);
      webProxy.push({ name: new URL(n.url).host, url: n.url.replace(/\/+$/, ""), key });
    }
  }
  return {
    listen: { host: raw.listen?.host ?? "127.0.0.1", port },
    allowedHosts: raw.allowed_hosts ?? [],
    node: { url: url.replace(/\/+$/, ""), key, model: raw.node.model },
    dataDir: raw.data_dir ?? "./data",
    productName: raw.product_name ?? "Placeholder",
    adminSetupWindowS,
    https: raw.https ?? false,
    clientAddressHeader: raw.client_address_header,
    incognitoTtlS: raw.incognito_ttl_s ?? 600,
    maxOutputTokens,
    sliceTokens,
    maxUploadBytes: Math.round((raw.max_upload_mib ?? 10) * 1024 * 1024),
    uiDir: raw.ui_dir ?? "./public",
    webTools,
    exaKey,
    webProxy,
  };
}

export function loadConfig(path = process.env.WEB_CONFIG ?? "./config.json"): Config {
  const raw = JSON.parse(readFileSync(path, "utf8")) as RawConfig;
  const readKey = (p: string) => {
    const st = statSync(p);
    if (st.mode & 0o077) console.warn(`config: ${p} is readable by group or others (mode ${(st.mode & 0o777).toString(8)})`);
    return readFileSync(p, "utf8");
  };
  const readOptionalKey = (p: string, what = "exa") => {
    if (!existsSync(p)) {
      console.log(
        what === "exa"
          ? `config: no Exa key at ${p}; web search uses the keyless services only`
          : `config: no ${what} key at ${p}; that node is not used as a web proxy`,
      );
      return undefined;
    }
    return readKey(p);
  };
  return parseConfig(raw, readKey, readOptionalKey);
}
