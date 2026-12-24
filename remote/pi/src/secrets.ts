// Hides passwords and keys before anything leaves the computer. It knows common forms, not all of them.
//
// A text can arrive in pieces, so this works as a stream: what could still turn out to be (a part of) a secret is held back until
// it's decided. All decisions look only at the line so far, so pieces give the same result as the whole text at once. Every
// pattern begins with something fixed or is bounded, and a line is at most LONGEST: nothing here gets slow on odd input.

export const HIDDEN = "[hidden]";
const LONGEST = 16_384;
/** How far a quoted value may go. */
const QUOTED = 512;

interface Span { from: number; to: number }
interface Value { from: number; to: number; quoted: boolean; open: boolean }

const KNOWN = new RegExp(
  "(?<![A-Za-z0-9])(?:" + [
    "gh[pousr]_[A-Za-z0-9]{20,}", "github_pat_[A-Za-z0-9_]{20,}", "glpat-[A-Za-z0-9_-]{16,}", "xox[abeoprs]-[A-Za-z0-9-]{10,}", "xapp-[A-Za-z0-9-]{10,}",
    "(?:AKIA|ASIA)[0-9A-Z]{16}", "AIza[0-9A-Za-z_-]{30,}", "ya29\\.[0-9A-Za-z_-]{20,}", "npm_[A-Za-z0-9]{30,}", "pypi-[A-Za-z0-9_-]{30,}", "hf_[A-Za-z0-9]{24,}",
    "(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}", "whsec_[A-Za-z0-9+/=]{20,}", "SG\\.[A-Za-z0-9_-]{16,}\\.[A-Za-z0-9_-]{16,}", "do[opr]_v1_[a-f0-9]{40,}",
    "tskey-[A-Za-z0-9-]{16,}", "shp(?:at|ca|pa|ss)_[a-fA-F0-9]{30,}", "gsk_[A-Za-z0-9]{30,}", "xai-[A-Za-z0-9]{30,}", "pplx-[A-Za-z0-9]{30,}", "nvapi-[A-Za-z0-9_-]{30,}",
    "lin_api_[A-Za-z0-9]{30,}", "figd_[A-Za-z0-9_-]{30,}", "r8_[A-Za-z0-9]{30,}", "AGE-SECRET-KEY-1[0-9A-Z]{40,}",
    // Discord, Telegram, addresses that anyone can post to, hashes of passwords, signatures of addresses, a private key in base64.
    "[MNO][A-Za-z0-9_-]{23,27}\\.[A-Za-z0-9_-]{6}\\.[A-Za-z0-9_-]{27,45}", "(?:bot)?\\d{8,10}:AA[A-Za-z0-9_-]{30,40}",
    "hooks\\.slack\\.com/(?:services|workflows|triggers)/[A-Za-z0-9/_-]{10,}", "discord(?:app)?\\.com/api/webhooks/\\d{5,25}/[A-Za-z0-9_-]{20,}",
    "LS0tLS1CRUdJTi[A-Za-z0-9+/=]{4,}",
    "eyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}",
  ].join("|") + ")", "g");
/** "sk-" is also how names of styles begin, so those need the look of a key. */
const SK = /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{16,}/g;
const looksRandom = (s: string) => /[0-9]/.test(s) && (/[A-Z]/.test(s) || /[0-9a-f]{24}/.test(s));

/** Hashes of passwords, as in /etc/shadow and .htpasswd: they can be guessed at in peace. */
const HASH = /\$(?:1|2[abxy]?|5|6|7|y|gy|apr1|argon2(?:id|i|d)|scrypt)\$[A-Za-z0-9./$=,+-]{20,}|\{S?SHA(?:256|512)?\}[A-Za-z0-9+/=]{20,}/g;
/** curl -u name:password. */
const CURL = /(?<![A-Za-z0-9])(?:curl|wget|https?|xh)(?=[ \t])/, USER = /(?<=[ \t])(?:-u|-U|--user|--proxy-user)[ =]?\\?["']?[^\s:"'\\]{1,128}:/g;
/** mysql -pPASSWORD, sshpass -p PASSWORD. */
const MYSQL = /(?<![A-Za-z0-9])(?:mysql|mariadb)[a-z-]{0,12}(?=[ \t])/, DASH_P = /(?<=[ \t])-p(?=[^\s-])/g, SSHPASS = /(?<![A-Za-z0-9])sshpass[ \t]{1,4}-p[ \t]{0,4}/g;
/** .netrc, on one line or several, and .pgpass (a port, so that places in files aren't taken for it). */
const NETRC = /(?:(?<![A-Za-z0-9])(?:login|account)[ \t]{1,8}[^\s]{1,128}[ \t]{1,8}password|^[ \t]{0,8}password)[ \t]{1,8}/g, PGPASS = /^[A-Za-z0-9_.*-]{1,128}:(?:\*|[1-9]\d{3,4}):(?!\d+:)[^\s:]{1,128}:[^\s:]{1,128}:/;
/** Addresses that are signed: whoever has one gets in. */
const SIGNED = /[?&](?:X-Amz-Signature|X-Amz-Security-Token|X-Goog-Signature|sig|signature)=/gi;
/** Docker's config: "auth": base64 of name:password. */
const DOCKER = /"auth\\?"[ ]{0,2}:[ ]{0,2}/g;

const BEARER = /(?<![A-Za-z0-9])(?:Bearer|Basic)[ ]([A-Za-z0-9._~+/=-]{16,})/gi;
const HEADER = /(?<![A-Za-z0-9-])(?:(?:proxy-)?authorization|x-api-key|x-auth-token|api-key|(?:set-)?cookie)\\?["'`]?[ ]{0,2}[:=][ ]{0,2}/gi;
const USERINFO = /:\/\/[A-Za-z0-9._~%!$&*+,;=-]{0,128}:([A-Za-z0-9._~%!$&*+,;=#?^-]{1,256})@/g;
const NAMED = /(passw(?:or)?d|passwd|pwd|passphrase|passcode|secret|token|(?:api|access|private|secret|signing|encryption|account|auth)[_-]?key|credentials?|(?<=[A-Za-z0-9][_-])pass|(?<![A-Za-z0-9_.-])pass(?==)|(?<![A-Za-z0-9])psk)\\?["'`]?([ \t]{0,8})(:=|=>|[:=])([ \t]{0,8})/gi;
const FLAG = /(?<![A-Za-z0-9-])--?[a-z-]{0,24}(?:password|passwd|passphrase|token|secret|api-key|access-key)[ =]/gi;
/** NAME=value as in a .env file or a shell; the name in capitals. */
const ENV = /^[ \t+>-]{0,12}(?:\d{1,6}[ \t:|→]{1,4})?(?:export[ ]|set[ ]|ENV[ ]|\$env:)?([A-Z][A-Z0-9_]{1,63})[ ]?=[ ]?/;
const ENV_SECRET = /(?:^|_)(?:KEY|KEYS|SECRET|SECRETS|TOKEN|TOKENS|PASS|PASSWORD|PASSWD|PWD|PASSPHRASE|CREDENTIALS?|AUTH|DSN|PRIVATE|SALT|PAT|APIKEY|WEBHOOK)(?:_|\d|$)/;
const BEGIN = /-----BEGIN (?:[A-Z0-9]{1,16} ){0,3}PRIVATE KEY(?: BLOCK)?-----/;
const END = /-----END (?:[A-Z0-9]{1,16} ){0,3}PRIVATE KEY(?: BLOCK)?-----/;
/** A line of what is inside such a block, also in a diff, a list of lines or a quoted text. */
const INSIDE = /^[\s+>|\-"'`#*]{0,24}(?:\d{1,6}[\s:|→]{1,4})?(?:[A-Za-z0-9+/=]{1,200}|(?:Proc-Type|DEK-Info|Version|Comment):.{0,200})?[\s"'`,;+\\nr]{0,8}$/;

const TYPES = new Set("string number boolean any unknown never null undefined true false none nil str int bytes bool text object required optional yes no char varchar self void".split(" "));

/** The value that begins at `at`: up to its closing quote, or to a space or what can't be in one. `last` is where the one before
 * ended: one that begins inside of it ends there too, so a line is read through only once. */
function valueAt(line: string, at: number, last: { from: number; to: number }): Value {
  const escaped = line[at] === "\\";
  const quote = line[escaped ? at + 1 : at];
  if (quote === '"' || quote === "'" || quote === "`") {
    const from = at + (escaped ? 2 : 1), end = Math.min(line.length, from + QUOTED);
    for (let i = from; i < end; i++) {
      if (line[i] !== quote) continue;
      const slash = i > from && line[i - 1] === "\\";
      if (slash === escaped) return { from, to: slash ? i - 1 : i, quoted: true, open: false };
    }
    if (line.length < from + QUOTED) return { from, to: line.length, quoted: true, open: true };
    at = from;
  }
  let to = at >= last.from && at < last.to ? last.to : at;
  while (to < line.length) {
    const c = line.charCodeAt(to);
    // A space, what isn't ASCII, and " ' ` ; , ) < >
    if (c <= 32 || c > 126 || c === 34 || c === 39 || c === 96 || c === 59 || c === 44 || c === 41 || c === 60 || c === 62) break;
    to++;
  }
  last.from = at;
  last.to = to;
  // {password: x} ends before the bracket.
  while (to > at && (line.charCodeAt(to - 1) === 125 || line.charCodeAt(to - 1) === 93)) to--;
  return { from: at, to, quoted: false, open: last.to === line.length };
}

/** Words of a text about passwords, not of one: labels, messages, questions. */
const ABOUT = /\b(?:pass(?:word|phrase|code)s?|secrets?|tokens?|keys?|enter|type|your|must|should|required?|invalid|choose|forgot(?:ten)?|please|new|old|current|confirm|repeat|show|hide|wrong|missing|incorrect|at least|characters?|is|are|for|to|of|the)\b/i;
/** What people call a variable with a password in it. */
const VARIABLE = /pass|pwd|hash|secret|value|input|token|field|param|config|string|text|plain|crypt|default|result|entry|user|data/i;

/** Something that stands for a value instead of being one: $NAME, ${name}, <your key>, xxxx, ****. */
const stands = (v: string) => /^(?:\$|<|\{|%[A-Z(]|@|\[|process\.|os\.|env\.|import\.|\.\.\.)/.test(v) || v.includes("${") || v.includes("{{") || /^(.)\1*$/.test(v) || /^(?:your|my|the|some|example)[-_ ]/i.test(v);

function namedIsSecret(line: string, m: RegExpExecArray, v: Value): boolean {
  const value = line.slice(v.from, v.to), name = m[1]!, sign = m[3]!;
  if (value === "" || stands(value)) return false;
  // n === 1 ? "token" : "tokens"
  if (sign === ":" && /\?[ ]{0,2}["'`]$/.test(line.slice(Math.max(0, m.index - 4), m.index))) return false;
  if (v.quoted) return value.length >= 4 && value.toLowerCase() !== name.toLowerCase() && !(/\s/.test(value) && ABOUT.test(value));
  if (value.length < 4 || TYPES.has(value.toLowerCase().replace(/[|?[\]!]+$/, "")) || /[([{|]/.test(value) || sign === "=>" || sign === ":=") return false;
  if (/^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)+$/.test(value)) return false; // req.body.password
  const digit = /[0-9]/.test(value), password = /^pass.|^pwd/i.test(name);
  // Where the whole name begins, and what is before it.
  let start = m.index;
  while (start > 0 && m.index - start < 64 && /[A-Za-z0-9_.-]/.test(line[start - 1]!)) start--;
  const before = line.slice(Math.max(0, start - 64), start), next = line[v.to] ?? "";
  if (sign === "=" && m[2] === "" && m[4] === "") {
    // f(password=pw, …) in code, against password=hunter2 anywhere else.
    if (/^[A-Za-z_$]+$/.test(value) && (/[(,][ ]*$/.test(before) || next === ")" || next === ",")) return false;
    return digit || password || /^pass$/i.test(name) || /[^A-Za-z_]/.test(value);
  }
  const first = start <= 64 && /^[\s"'>+*-]*$/.test(before);
  if (digit) return password || (value.length >= 8 && !/^[\d.]+$/.test(value) && (first || looksRandom(value)));
  // {user: a, password: correcthorse} in one line. In code there's mostly the name of a variable instead.
  if (password && sign === ":" && /[{,][ ]*$/.test(before) && value.length >= 8 && /^[a-z]+$/.test(value) && !VARIABLE.test(value)) return true;
  // password: correcthorse, as in YAML; not a type, and not a variable in a list of them.
  return first && password && sign === ":" && value.length >= 6 && next !== "," && next !== ";" && !/^[A-Z][a-z]+(?:[A-Z][a-z]+)*$/.test(value) && !/pass|pwd/i.test(value);
}

/** The secrets in one line. With `open` the line goes on: `hold` is from where nothing is decided yet. */
function find(line: string, exact: readonly string[], open: boolean): { spans: Span[]; hold: number } {
  const spans: Span[] = [];
  const last = { from: 0, to: 0 };
  let hold = line.length;
  const add = (from: number, to: number) => { if (to > from) spans.push({ from, to }); };
  const all = (re: RegExp, each: (m: RegExpExecArray) => void) => { re.lastIndex = 0; for (let m; (m = re.exec(line)); ) each(m); };
  if (open) while (hold > 0) { const c = line.charCodeAt(hold - 1); if (c <= 32 || c > 126) break; hold--; }
  const take = (at: number, test: (value: string, v: Value) => boolean) => {
    const v = valueAt(line, at, last);
    if (open && v.open) hold = Math.min(hold, at);
    if (test(line.slice(v.from, v.to), v)) add(v.from, v.to);
  };

  for (const secret of exact) for (let i = line.indexOf(secret); i >= 0; i = line.indexOf(secret, i + secret.length)) add(i, i + secret.length);
  all(KNOWN, (m) => add(m.index, m.index + m[0].length));
  all(HASH, (m) => add(m.index, m.index + m[0].length));
  all(SK, (m) => { if (looksRandom(m[0])) add(m.index, m.index + m[0].length); });
  all(BEARER, (m) => { if (/[0-9]/.test(m[1]!) || m[1]!.length > 40) add(m.index + m[0].length - m[1]!.length, m.index + m[0].length); });
  all(USERINFO, (m) => { if (!stands(m[1]!)) add(m.index + m[0].length - 1 - m[1]!.length, m.index + m[0].length - 1); });
  all(HEADER, (m) => {
    const at = m.index + m[0].length;
    const scheme = /^\\?["'`]?(?:Bearer|Basic|Token|Digest|ApiKey)[ ]/i.exec(line.slice(at, at + 12));
    take(at + (scheme?.[0].length ?? 0), (value, v) => value.length >= 6 && !stands(value) && !/^[A-Za-z_$][\w$]*[.([]/.test(value) && (!!scheme || v.quoted || (/cookie/i.test(m[0]) && value.includes("=")) || /[0-9]/.test(value)));
  });
  all(FLAG, (m) => take(m.index + m[0].length, (value, v) => value.length >= 3 && !value.startsWith("-") && !stands(value) && !(m[0].endsWith(" ") && !v.quoted && /^[a-z]+$/.test(value))));
  all(NAMED, (m) => take(m.index + m[0].length, (_, v) => namedIsSecret(line, m, v)));
  const few = (value: string) => value.length >= 3 && !stands(value);
  const curl = CURL.exec(line), mysql = MYSQL.exec(line);
  if (curl) all(USER, (m) => { if (m.index > curl.index) take(m.index + m[0].length, (value) => value !== "" && !stands(value) && !/^\d{1,5}$/.test(value)); });
  if (mysql) all(DASH_P, (m) => { if (m.index > mysql.index) take(m.index + 2, few); });
  all(SSHPASS, (m) => take(m.index + m[0].length, (value) => value !== "" && !stands(value)));
  all(NETRC, (m) => take(m.index + m[0].length, (value) => few(value) && (!/^[ \t]*password/.test(m[0]) || /[^A-Za-z.:=]/.test(value))));
  const pg = PGPASS.exec(line);
  if (pg) take(pg[0].length, few);
  all(SIGNED, (m) => take(m.index + m[0].length, (value) => value.split("&")[0]!.length >= 16));
  all(DOCKER, (m) => take(m.index + m[0].length, (value, v) => v.quoted && value.length >= 8 && /^[A-Za-z0-9+/]+={0,2}$/.test(value) && Buffer.from(value, "base64").includes(58)));
  const env = ENV.exec(line);
  if (env) take(env[0].length, (value) => value.length >= 3 && !stands(value) && !/^\d{1,9}$/.test(value) && !/[()]/.test(value)
    && (ENV_SECRET.test(env[1]!) ? !TYPES.has(value.toLowerCase()) : value.length >= 20 && /^[A-Za-z0-9+/=_-]+$/.test(value) && looksRandom(value) && /[a-z]/.test(value)));
  // What is given ends before a secret, never inside.
  for (let moved = true; moved; ) { moved = false; for (const s of spans) if (s.to > hold && s.from < hold) { hold = s.from; moved = true; } }
  return { spans, hold };
}

/** The line from `from` to `to`, with something else in place of the secrets. */
function hide(line: string, spans: Span[], from: number, to: number): string {
  spans.sort((a, b) => a.from - b.from);
  let out = "", at = from;
  for (const s of spans) {
    if (s.to <= at) continue;
    if (s.from >= to) break;
    out += line.slice(at, Math.max(at, s.from)) + HIDDEN;
    at = s.to;
  }
  return at < to ? out + line.slice(at, to) : out;
}

/** Hides what looks secret in a text that comes in pieces. `end` gives what was held back. */
export class Hider {
  private line = "";
  private given = 0;
  private block: "" | "begun" | "told" | "base64" = "";
  private readonly exact: readonly string[];
  constructor(exact: readonly string[] = []) { this.exact = exact.filter((s) => s.length >= 8); }

  push(text: string): string {
    let out = "", at = 0;
    for (;;) {
      const end = text.indexOf("\n", at), upto = end < 0 ? text.length : end;
      while (this.line.length + upto - at > LONGEST) {
        const room = LONGEST - this.line.length;
        const whole = this.line + text.slice(at, at + room);
        let cut = whole.length;
        while (cut > LONGEST / 2 && /[A-Za-z0-9_+/=.-]/.test(whole[cut - 1]!)) cut--;
        if (cut <= LONGEST / 2) cut = whole.length;
        out += this.over(whole.slice(0, cut), "");
        this.line = whole.slice(cut);
        at += room;
      }
      this.line += text.slice(at, upto);
      if (end < 0) break;
      out += this.over(this.line, "\n");
      this.line = "";
      at = end + 1;
    }
    if (this.block || this.line === "") return out;
    const { spans, hold } = find(this.line, this.exact, true);
    // What might be the beginning of a block, whole or with its content on the same line.
    const begin = this.line.indexOf("-----BEGIN");
    const upto = Math.max(this.given, begin >= 0 ? Math.min(hold, begin) : hold);
    out += hide(this.line, spans, this.given, upto);
    this.given = upto;
    return out;
  }

  /** What was held back, though the line may go on: nothing came for a while. A key block stays hidden. */
  settle(): string {
    if (this.block || this.line === "" || this.line.includes("-----BEGIN")) return "";
    const out = hide(this.line, find(this.line, this.exact, false).spans, this.given, this.line.length);
    this.given = this.line.length;
    return out;
  }

  end(): string {
    const out = this.line === "" ? "" : this.over(this.line, "");
    this.line = "";
    this.block = "";
    return out;
  }

  /** A line that is over, from where it was given. */
  private over(line: string, newline: string): string {
    const from = this.given;
    this.given = 0;
    if (this.block === "base64") {
      if (/^[\s+>|]{0,24}[A-Za-z0-9+/=]{16,200}\s*$/.test(line)) return "";
      this.block = "";
    }
    if (this.block) {
      const end = END.exec(line);
      if (!end && INSIDE.test(line)) {
        const first = this.block === "begun" && line.trim() !== "";
        if (first) this.block = "told";
        return first ? HIDDEN + newline : "";
      }
      this.block = "";
      if (end) return (/[A-Za-z0-9+/=]{16}/.test(line.slice(0, end.index)) ? HIDDEN : line.slice(0, end.index)) + line.slice(end.index) + newline;
    }
    const { spans } = find(line, this.exact, false);
    const begin = BEGIN.exec(line);
    if (begin) {
      const body = begin.index + begin[0].length, end = END.exec(line.slice(body)), to = end ? body + end.index : line.length;
      const inside = line.slice(body, to);
      if (/[A-Za-z0-9+/=]{16}/.test(inside)) spans.push({ from: body, to });
      else if (!end && /^[\s"'`,;+\\nr]*$/.test(inside)) this.block = "begun";
    }
    // The rest of it is on the next lines.
    if (newline && /LS0tLS1CRUdJTi[A-Za-z0-9+/=]{10,}\s*$/.test(line)) this.block = "base64";
    return hide(line, spans, from, line.length) + newline;
  }
}

export function hideSecrets(text: string, exact: readonly string[] = []): string {
  if (text === "") return "";
  const h = new Hider(exact);
  return h.push(text) + h.end();
}
