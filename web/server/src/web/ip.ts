// Which addresses open_page may connect to: public unicast only.
//
// Adapted from pi-web-access 0.49.0 (ssrf-protection.ts: the IPv4/IPv6 checks and the IPv6 parser),
// MIT License, Copyright (c) 2025 Nico Bailon; see web/server/NOTICE. Rewritten as a table of
// CIDR ranges; added what the original missed (multicast and other special IPv6 ranges, NAT64,
// 6to4, Teredo, documentation and benchmarking ranges). No config, no allow-list.

import { isIP } from "node:net";

/** Parsed address: 4 or 16 bytes. */
export type IpBytes = Uint8Array;

/** Dotted-decimal IPv4 only ("1.2.3.4"). Other spellings (hex, octal, short forms) are refused here;
 * the URL parser turns those into dotted decimal before we see a hostname. */
export function parseIPv4(s: string): IpBytes | null {
  const parts = s.split(".");
  if (parts.length !== 4) return null;
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i++) {
    const p = parts[i]!;
    if (!/^(0|[1-9]\d{0,2})$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out[i] = n;
  }
  return out;
}

/** IPv6, including "::" compression and a trailing dotted IPv4 ("::ffff:1.2.3.4"). No zone ids. */
export function parseIPv6(input: string): IpBytes | null {
  let s = input.toLowerCase();
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  if (s.includes("%") || s.length === 0) return null;
  let tail: number[] = [];
  if (s.includes(".")) {
    const last = s.lastIndexOf(":");
    const v4 = parseIPv4(s.slice(last + 1));
    if (!v4) return null;
    tail = [(v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!];
    // "::ffff:1.2.3.4" → "::ffff"; "::1.2.3.4" → "::"; "64:ff9b::1.2.3.4" → "64:ff9b::".
    const head = s.slice(0, last);
    s = head.endsWith(":") ? `${head}:` : head;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const group = (g: string) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : -1);
  const left = halves[0] ? halves[0].split(":").map(group) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").map(group) : [];
  if ([...left, ...right].some((g) => g < 0)) return null;
  const have = left.length + right.length + tail.length;
  let groups: number[];
  if (halves.length === 2) {
    if (have > 7) return null;
    groups = [...left, ...Array<number>(8 - have).fill(0), ...right, ...tail];
  } else {
    if (have !== 8) return null;
    groups = [...left, ...tail];
  }
  const out = new Uint8Array(16);
  groups.forEach((g, i) => {
    out[i * 2] = g >> 8;
    out[i * 2 + 1] = g & 0xff;
  });
  return out;
}

export function parseIp(s: string): IpBytes | null {
  const v = isIP(s.replace(/^\[|\]$/g, ""));
  if (v === 4) return parseIPv4(s);
  if (v === 6) return parseIPv6(s);
  return null;
}

interface Range {
  bytes: IpBytes;
  prefix: number;
  why: string;
}

function cidr(s: string, why: string): Range {
  const [addr, p] = s.split("/") as [string, string];
  const bytes = addr.includes(":") ? parseIPv6(addr) : parseIPv4(addr);
  if (!bytes) throw new Error(`bad range ${s}`);
  return { bytes, prefix: Number(p), why };
}

// IANA IPv4 Special-Purpose Address Registry, plus multicast and the reserved block.
const V4_BLOCKED: Range[] = [
  cidr("0.0.0.0/8", "this network"),
  cidr("10.0.0.0/8", "private"),
  cidr("100.64.0.0/10", "shared address space (CGNAT, Tailscale)"),
  cidr("127.0.0.0/8", "loopback"),
  cidr("169.254.0.0/16", "link-local"),
  cidr("172.16.0.0/12", "private"),
  cidr("192.0.0.0/24", "IETF protocol assignments"),
  cidr("192.0.2.0/24", "documentation"),
  cidr("192.31.196.0/24", "AS112"),
  cidr("192.52.193.0/24", "AMT"),
  cidr("192.88.99.0/24", "6to4 relay anycast"),
  cidr("192.168.0.0/16", "private"),
  cidr("192.175.48.0/24", "AS112"),
  cidr("198.18.0.0/15", "benchmarking"),
  cidr("198.51.100.0/24", "documentation"),
  cidr("203.0.113.0/24", "documentation"),
  cidr("224.0.0.0/4", "multicast"),
  cidr("240.0.0.0/4", "reserved"), // includes 255.255.255.255
];

// IPv6: only global unicast (2000::/3) may pass, minus the special blocks inside it. The IPv4-mapped
// range is handled separately (its embedded IPv4 address decides).
const V6_GLOBAL = cidr("2000::/3", "global unicast");
const V6_BLOCKED: Range[] = [
  cidr("2001::/23", "IETF protocol assignments (Teredo, ORCHID, …)"),
  cidr("2001:db8::/32", "documentation"),
  cidr("2002::/16", "6to4"),
  cidr("3fff::/20", "documentation"),
];
const V6_MAPPED = cidr("::ffff:0:0/96", "IPv4-mapped");

function inRange(ip: IpBytes, r: Range): boolean {
  if (ip.length !== r.bytes.length) return false;
  const full = r.prefix >> 3;
  for (let i = 0; i < full; i++) if (ip[i] !== r.bytes[i]) return false;
  const rem = r.prefix & 7;
  if (rem === 0) return true;
  const mask = (0xff << (8 - rem)) & 0xff;
  return (ip[full]! & mask) === (r.bytes[full]! & mask);
}

/** Why an address may not be used, or null when it is public. Unparseable input is refused. */
export function blockedReason(address: string | IpBytes): string | null {
  const ip = typeof address === "string" ? parseIp(address) : address;
  if (!ip) return "not an IP address";
  if (ip.length === 4) return V4_BLOCKED.find((r) => inRange(ip, r))?.why ?? null;
  if (inRange(ip, V6_MAPPED)) {
    const why = blockedReason(ip.slice(12));
    return why ? `IPv4-mapped ${why}` : null;
  }
  if (!inRange(ip, V6_GLOBAL)) return "not global unicast IPv6 (loopback, link-local, unique local, multicast, mapped or reserved)";
  return V6_BLOCKED.find((r) => inRange(ip, r))?.why ?? null;
}

export const isPublicAddress = (address: string): boolean => blockedReason(address) === null;
