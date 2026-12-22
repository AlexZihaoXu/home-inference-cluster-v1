// A node's address as it's stored and compared.

import { HttpError } from "../http.ts";

const wrong = (text: string) => new HttpError(400, text, "address");

/** The address to send requests to, without a slash at the end. Throws with what is wrong with it. */
export function checkAddress(raw: unknown): string {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) throw wrong("Enter the node's address.");
  if (text.length > 300 || /[\s\p{C}\\]/u.test(text)) throw wrong("This isn't an address.");
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
  } catch {
    throw wrong("This isn't an address. Use one like http://192.0.2.10:8090.");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw wrong("The address has to start with http:// or https://.");
  if (u.username || u.password) throw wrong("Leave the user name and password out of the address: keys have fields of their own.");
  if (/[?#]/.test(text)) throw wrong("Leave out everything from the ? or # on.");
  const host = u.hostname.replace(/\.+$/, "");
  if (!host) throw wrong("This isn't an address.");
  // People copy the address of the API.
  const path = u.pathname.replace(/\/+$/, "").replace(/\/v1$/, "");
  return `${u.protocol}//${host}${u.port ? `:${u.port}` : ""}${path}`;
}

/** Two addresses with the same place are the same node: only one thing can listen there, with or without TLS. */
export function placeOf(address: string): string {
  const u = new URL(address);
  return `${u.hostname}:${u.port || (u.protocol === "https:" ? 443 : 80)}${u.pathname.replace(/\/+$/, "")}`;
}
