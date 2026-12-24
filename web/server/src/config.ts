// Server configuration: a JSON file (path from WEB_CONFIG, default ./config.json).
// Keys live in files of their own, never in the config or the repo.

import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { listedEmail } from "./accounts/allowed.ts";
import { checkAddress } from "./nodes/address.ts";

/** The nodes to begin with (nodes/first.ts). */
export interface FirstNodes {
  node?: { url: string; key: string; adminKey?: string; model?: string };
  /** Nodes whose web proxy the web tools use. */
  webProxy: Array<{ url: string; key: string }>;
}

/** What the page needs to open Google's window. Not secret: every visitor gets it. */
export interface FirebaseConfig { apiKey: string; authDomain: string; projectId: string; appId: string }

export interface Config {
  listen: { host: string; port: number };
  /** Host headers the server answers to (DNS-rebinding guard). Empty: any. */
  allowedHosts: string[];
  /** `node` and `web_proxy`, for the first start only: later, admins change nodes in the app. The key files are read when
   * this is called, so they can go once that has happened. Null: the config names no node. */
  firstNodes: (() => FirstNodes) | null;
  /** The key that encrypts the nodes' keys in the database; made on the first start. */
  serverKeyFile: string;
  dataDir: string;
  productName: string;
  /** People sign in with Google, through this Firebase project, and only those on the list (accounts/allowed.ts). Null: with
   * an email and a password. */
  google: { firebase: FirebaseConfig; /** As the list has addresses. */ firstAdminEmail: string } | null;
  /** How long after the start the first admin can be created, in seconds. */
  adminSetupWindowS: number;
  /** People reach the page over HTTPS (a proxy in front): the cookie is then sent over HTTPS only, browsers are told to stay
   * with HTTPS, and whoever the proxy says came over plain http is sent to https or refused (https.ts). */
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
  /** Where Python for the chat runs (python/client.ts, docs/python.md). Undefined: there is none. */
  pythonUrl?: string;
}

type RawConfig = {
  listen?: { host?: string; port?: number };
  allowed_hosts?: string[];
  node?: { url?: string; key_file?: string; admin_key_file?: string; model?: string };
  data_dir?: string;
  server_key_file?: string;
  product_name?: string;
  /** Until accounts there was one user with this name. Ignored; still allowed so that older files load. */
  user_name?: string;
  /** "password" (the default) or "google", which needs the next two. */
  sign_in?: string;
  firebase?: { api_key?: string; auth_domain?: string; project_id?: string; app_id?: string };
  first_admin_email?: string;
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
   * A missing key file skips that node with a warning. For the first start, like `node`. */
  web_proxy?: { nodes?: Array<{ url?: string; key_file?: string }> };
  python_url?: string;
};

const KNOWN = new Set([
  "listen", "allowed_hosts", "node", "data_dir", "server_key_file", "product_name", "user_name", "sign_in", "firebase", "first_admin_email", "admin_setup_window_s", "https", "client_address_header", "incognito_ttl_s", "max_output_tokens", "slice_tokens", "max_upload_mib", "ui_dir", "web_tools", "exa_key_file", "web_proxy",
  "python_url",
]);

// (The domain also goes into a header, so it must be nothing but a name.)
const FIREBASE = {
  api_key: /^[A-Za-z0-9_-]{20,100}$/,
  auth_domain: /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
  project_id: /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/,
  app_id: /^\d+:\d+:web:[0-9a-f]+$/,
};

function readGoogle(raw: RawConfig): Config["google"] {
  const way = raw.sign_in ?? "password";
  if (way !== "password" && way !== "google") throw new Error('config: sign_in must be "password" or "google"');
  if (way === "password") {
    // Half a change would open the setup for the first visitor to a server that is meant to be Google's.
    for (const k of ["firebase", "first_admin_email"] as const) if (raw[k] !== undefined) throw new Error(`config: ${k} is only for "sign_in": "google"`);
    return null;
  }
  if (!raw.firebase || typeof raw.firebase !== "object") throw new Error('config: "sign_in": "google" needs firebase (api_key, auth_domain, project_id, app_id)');
  for (const k of Object.keys(raw.firebase)) if (!Object.hasOwn(FIREBASE, k)) throw new Error(`config: unknown field "firebase.${k}"`);
  const field = (k: keyof typeof FIREBASE): string => {
    const v = raw.firebase![k];
    if (typeof v !== "string" || !FIREBASE[k].test(v)) throw new Error(`config: firebase.${k} is missing or isn't what the Firebase console shows for a web app`);
    return v;
  };
  const firebase = { apiKey: field("api_key"), authDomain: field("auth_domain"), projectId: field("project_id"), appId: field("app_id") };
  try {
    return { firebase, firstAdminEmail: listedEmail(raw.first_admin_email) };
  } catch (err) {
    throw new Error(`config: "sign_in": "google" needs first_admin_email, the address of the first admin's Google account: ${(err as Error).message}`);
  }
}

export function parseConfig(
  raw: RawConfig,
  readKey: (path: string) => string,
  readOptionalKey: (path: string, what?: string) => string | undefined = () => undefined,
): Config {
  for (const k of Object.keys(raw)) if (!KNOWN.has(k)) throw new Error(`config: unknown field "${k}"`);
  if (raw.node !== undefined) {
    for (const k of Object.keys(raw.node)) if (!["url", "key_file", "admin_key_file", "model"].includes(k)) throw new Error(`config: unknown field "node.${k}"`);
    if (!raw.node.url || !/^https?:\/\//.test(raw.node.url)) throw new Error("config: node.url must be an http(s) URL");
    if (!raw.node.key_file) throw new Error("config: node.key_file is required");
  }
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
  const google = readGoogle(raw);
  const webTools = raw.web_tools ?? "real";
  if (webTools !== "real" && webTools !== "stub" && webTools !== "off") throw new Error('config: web_tools must be "real", "stub" or "off"');
  let exaKey: string | undefined;
  if (raw.exa_key_file) {
    exaKey = readOptionalKey(raw.exa_key_file)?.trim() || undefined;
    if (exaKey !== undefined && !/^[A-Za-z0-9_-]{16,200}$/.test(exaKey)) throw new Error("config: the Exa key file does not hold a valid key");
  }
  if (raw.python_url !== undefined && !/^http:\/\/[a-z0-9.-]+:\d{1,5}$/.test(raw.python_url)) throw new Error("config: python_url must be like http://python:8493");
  if (raw.web_proxy !== undefined) {
    for (const k of Object.keys(raw.web_proxy ?? {})) if (k !== "nodes") throw new Error(`config: unknown field "web_proxy.${k}"`);
    for (const [i, n] of (raw.web_proxy?.nodes ?? []).entries()) {
      for (const k of Object.keys(n ?? {})) if (k !== "url" && k !== "key_file") throw new Error(`config: unknown field "web_proxy.nodes[${i}].${k}"`);
      if (!n?.url || !/^https?:\/\//.test(n.url)) throw new Error(`config: web_proxy.nodes[${i}].url must be an http(s) URL`);
      if (!n.key_file) throw new Error(`config: web_proxy.nodes[${i}].key_file is required`);
    }
  }
  const proxies = raw.web_proxy?.nodes ?? [];
  const firstNodes = (): FirstNodes => {
    const address = (url: string, what: string) => {
      try {
        return checkAddress(url);
      } catch (err) {
        throw new Error(`config: ${what}: ${(err as Error).message}`);
      }
    };
    const checked = (key: string, what: string) => {
      if (!/^[\x21-\x7e]{16,512}$/.test(key)) throw new Error(`config: the key file of ${what} does not hold a valid key`);
      return key;
    };
    const first: FirstNodes = { webProxy: [] };
    if (raw.node) {
      const admin = raw.node.admin_key_file ? readOptionalKey(raw.node.admin_key_file, "admin")?.trim() : undefined;
      first.node = {
        url: address(raw.node.url!, "node.url"), key: checked(readKey(raw.node.key_file!).trim(), "node"),
        adminKey: admin ? checked(admin, "node (admin)") : undefined, model: raw.node.model,
      };
    }
    for (const [i, n] of proxies.entries()) {
      const key = readOptionalKey(n.key_file!, "web proxy")?.trim();
      if (key) first.webProxy.push({ url: address(n.url!, `web_proxy.nodes[${i}].url`), key: checked(key, `web_proxy.nodes[${i}]`) });
    }
    return first;
  };
  const dataDir = raw.data_dir ?? "./data";
  return {
    listen: { host: raw.listen?.host ?? "127.0.0.1", port },
    allowedHosts: raw.allowed_hosts ?? [],
    firstNodes: raw.node || proxies.length > 0 ? firstNodes : null,
    serverKeyFile: raw.server_key_file ?? join(dataDir, "server.key"),
    dataDir,
    productName: raw.product_name ?? "HIC",
    google,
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
    pythonUrl: raw.python_url,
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
          : what === "admin"
            ? `config: no admin key at ${p}; the node can be used, but not configured from here`
            : `config: no ${what} key at ${p}; that node is not used as a web proxy`,
      );
      return undefined;
    }
    return readKey(p);
  };
  return parseConfig(raw, readKey, readOptionalKey);
}
