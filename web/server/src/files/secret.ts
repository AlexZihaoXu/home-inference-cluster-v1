// Whether a file looks as if it has passwords or keys in it, so that someone hears it before they send it. A guess: it stops
// nothing, and what it misses goes unsaid.

const NAMES = /^(\.env(\..+)?|.+\.env|id_(rsa|dsa|ecdsa|ed25519)|.+\.(pem|key|p12|pfx|ppk|kdbx|jks)|\.(netrc|npmrc|pgpass|htpasswd|pypirc)|(credentials|secrets?)(\.[a-z]+)?)$/i;
const EXAMPLES = /example|sample|template|\.pub$/i;
const KEYS = /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----|\bAKIA[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{36}|\bxox[abprs]-[A-Za-z0-9-]{20}|\bsk-[A-Za-z0-9_-]{24}|\bAIza[A-Za-z0-9_-]{35}/;
const SETTING = /^[ \t]*(?:export[ \t]+)?["']?[\w.-]{0,40}(?:password|passwd|secret|api[_-]?key|access[_-]?token|private[_-]?key)["']?[ \t]*[:=][ \t]*["']?(?!["'\s]|(?:null|none|true|false|changeme|xxx+|your|<|\$\{)\b)[^\s"']{8}/im;

export function looksSecret(name: string, head: string | undefined, settings: boolean): boolean {
  if (EXAMPLES.test(name)) return false;
  return NAMES.test(name) || (head !== undefined && (KEYS.test(head) || (settings && SETTING.test(head))));
}
