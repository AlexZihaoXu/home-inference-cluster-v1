import { describe, expect, test } from "bun:test";
import { HIDDEN, Hider, hideSecrets } from "../hic-core/src/secrets.ts";

// Put together here, so that no scanner takes them for real ones.
const A = "Ab3dE6gH1jK4mN7pQ0sT2vW5";
const KEY = "sk-" + "inf-" + "7Qm2" + A;
const PEM = ["-----BEGIN RSA PRIVATE KEY-----", ...Array(6).fill("MIIEowIBAAKCAQEAy8Dbv8prpJ/0kKhlGeJYozo2t60EG8L0561g13R29LvMR5hy"), "vGZlGJpmn65+A4xHXInJYiPuKzrKUnApeLZ+vw==", "-----END RSA PRIVATE KEY-----"].join("\n");

const secret: [string, string][] = [
  ["the HIC key", `here it is: ${KEY}.`],
  ["OpenAI", `sk-${"proj-"}${A}${A}`], ["GitHub", `git clone https://x:ghp_${A}${A}@github.com/a/b`], ["AWS", `id AKIA${"ABCDEFGH12345678"} ok`],
  ["JWT", `jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N`],
  ["a header", `curl -H "Authorization: Bearer ${A}" https://a.b`], ["basic", `Authorization: Basic dXNlcjpwYXNzd29yZA==`], ["a header with a key", `X-Api-Key: ${A}`], ["a cookie", "Cookie: session=abcdef0123456789"],
  ["password=", "mysql -u root password=hunter2 -h db"], ["--password=", "mysql --password=correcthorse db"], ["--token", `tool --token ${A}`], ["in an address", "postgres://app:s3cretpw@db:5432/x"], ["in a query", `https://a.b/c?token=${A}&x=1`],
  [".env", `STRIPE_KEY=${A}`], [".env in quotes", `export DB_PASSWORD="correct horse battery"`], [".env, any name", `FOO_ID=${A}`], [".env in a diff", `+SECRET_TOKEN=${A}`], [".env with numbers of lines", `   12 API_KEY=${A}`],
  ["JSON", `{"password": "hunter2!", "a": 1}`], ["JSON in JSON", `{"x":"{\\"apiKey\\":\\"${A}\\"}"}`], ["code", `const apiKey = "${A}";`], ["YAML", "  password: hunter2"], ["YAML, only letters", "db_password: correcthorse"], ["ini", `aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY`],
  ["curl -u", "curl -s -u admin:SuperSecret1 https://x"], ["curl --user", "curl --user='admin:SuperSecret1' https://x"], ["mysql -p", "mysql -uroot -pSuperSecret1 db"], ["mysqldump -p", "sudo mysqldump -u root -pSuperSecret1 db > x"], ["sshpass", "sshpass -p SuperSecret1 ssh x"], ["sshpass with quotes", "sshpass -p 'SuperSecret1' ssh x"],
  [".netrc", "machine api.x.com login me password SuperSecret1"], [".netrc, a line each", "  password SuperSecret1"], [".pgpass", "db:5432:app:me:SuperSecret1"], [".pgpass, any", "*:*:*:me:SuperSecret1"],
  ["shadow", `root:$6$abcdefgh$${A}.abcdef:19000:0:`], ["htpasswd", `alex:$apr1$abcd$${A}`], ["bcrypt", `x:$2y$10$${A}${A}`], ["ldap", `userPassword: {SSHA}${A}==`],
  ["Docker", `"auth": "${Buffer.from("alex:SuperSecret1").toString("base64")}"`], ["db_pass=", "db_pass=hunter2"], ["db-pass=, only letters", "db-pass=correcthorse"], ["pass=", "user=a pass=hunter2"], ["YAML in one line", "db: {user: a, password: correcthorse}"], ["several words", `{"password": "correct horse battery staple"}`], ["several words in YAML", `password: "correct horse battery staple"`],
  ["Discord", `x MTk4NjIyNDgzNDcxOTI1MjQ4.Cl2FMQ.${A}abcd y`], ["Telegram", `bot123456789:AA${A}${A.slice(0, 9)}`], ["Slack's hooks", `https://hooks.slack.com/services/T00000000/B00000000/${A}`], ["Discord's hooks", `https://discord.com/api/webhooks/123456789012/${A}`],
  ["a key in base64", `tls.key: ${Buffer.from(`-----BEGIN PRIVATE KEY-----\n${A}`).toString("base64")}`], ["a signed address", `https://b.s3.amazonaws.com/x?X-Amz-Signature=${A}&x=1`],
];
const values = [A, "SuperSecret1", Buffer.from("alex:SuperSecret1").toString("base64"), Buffer.from(A).toString("base64").slice(4, 20), "battery", "hunter2", "correcthorse", "s3cretpw", "horse", "abcdef0123456789", "dozjgNryP4J3jVmNHl0w5N", "ABCDEFGH12345678", "dXNlcjpwYXNzd29yZA", "wJalrXUtnFEMI"];

describe("hides", () => {
  for (const [name, text] of secret) test(name, () => {
    const out = hideSecrets(text, [KEY]);
    expect(out).toContain(HIDDEN);
    for (const v of values) expect(out).not.toContain(v);
  });
  test("a private key, and what is around it stays", () => {
    const out = hideSecrets(`before\n${PEM}\nafter`);
    expect(out).toBe(`before\n-----BEGIN RSA PRIVATE KEY-----\n${HIDDEN}\n-----END RSA PRIVATE KEY-----\nafter`);
    expect(hideSecrets(JSON.stringify({ k: PEM }))).toBe(`{"k":"-----BEGIN RSA PRIVATE KEY-----${HIDDEN}-----END RSA PRIVATE KEY-----"}`);
    expect(hideSecrets(PEM.split("\n").map((l) => "+" + l).join("\n"))).not.toContain("MIIE");
  });
  test("a key in base64 on several lines, and what follows stays", () => {
    const b = Buffer.from(PEM).toString("base64").match(/.{1,64}/g)!.join("\n");
    expect(hideSecrets(`tls:\n${b}\nafter it`)).toBe(`tls:\n${HIDDEN}\nafter it`);
  });
  test("the bracket after a value stays", () => expect(hideSecrets("db: {user: a, password: correcthorse}")).toBe(`db: {user: a, password: ${HIDDEN}}`));
  test("the HIC key wherever it is, also twice and without a space", () => expect(hideSecrets(`x${KEY}y${KEY}`, [KEY])).not.toContain(A));
});

const code = `import { token } from "./token.ts";
const token = getToken();
const password = req.body.password;
let secret: string;
interface Login { password: string; token?: string; apiKey: string | undefined }
function login(password: string, token: Token): Promise<void> {}
login({ user, password: password, token: tokens[0] });
connect(host=host, password=password, token=tok)
if (token === undefined || password == null) throw new Error("password is required");
max_tokens: 4096, "tokenCount": 512, tokens = 12000
const headers = { Authorization: \`Bearer \${key}\`, "x-api-key": process.env.KEY };
<div class="sk-fading-circle-container-large sk-cube-grid"></div>
PORT=3000
NODE_ENV=production
PATH=/usr/local/bin:/usr/bin
KEYBOARD=us
API_KEY=$OTHER_KEY
API_KEY=<your key>
password: <input type="password">
The token: a small unit of text. Your password: choose a long one.
git commit -m "feat: hide the password of the user"
commit 4e72ab0c1d2e3f405162738495a6b7c8d9e0f1a2
https://example.com:8080/a@b
--token-file x --password-stdin
label="Password" type="password" name="password"
case "token": return next;
for (const key of Object.keys(secrets)) print(key)
const s = "-----BEGIN PRIVATE KEY-----"; use(s);
next line stays
sha512-MiE3NO5Rx/b9waOtHjKyutQH39aPVHnS6i5aR1qx38mKu4XiTGrGO3Ohq24eGMntwFCY2/qNsgsJtc5wNG/5Gw==
secret = input("Secret: ")
token = next(tokens)
Token: Identifier
docker run -u 1000:1000 -p 8080:80 --name x image
curl -s https://a.b | sudo -u www-data tee x
curl -u $USER:$TOKEN https://a.b
mysql -P 3306 -p
src/index.ts:1234:const a = b;
index.ts:1204:56:error TS2304: x
10:42:07 login ok for alex password reset sent
login as root, then password
{ user, password: hashed, token: t }
createUser({ name: name, password: value });
"password": "Your password must have 8 characters"
password: "Enter a new password"
placeholder: "Password", label: 'Show password'
first_pass = compute(x); second_pass: done
28 pass, 0 fail; bypass=true
test_pass: true
replaced $1$2 and $5$6
"auth": "required", "auth": "oauth2login"
https://x.y/z?sig=short&signature=
passes: 12, compass: north
\${n} \${n === 1 ? "token" : "tokens"}
cookie: SessionCookie;
arr[i].pass = 1
{"passed": 12, "password": null}
export const pass = (x) => x;
`;
test("leaves ordinary code as it is", () => { for (const line of code.split("\n")) expect(hideSecrets(line, [KEY])).toBe(line); expect(hideSecrets(code, [KEY])).toBe(code); });

test("pieces give the same as the whole, wherever they're cut", () => {
  const all = [...secret.map((s) => s[1]), PEM, code, "Wörter 密码 password=hunter2密 und mehr", `x="${"a b ".repeat(200)}`, `password: "${"a b ".repeat(200)}`, "z".repeat(17_000) + ` ${KEY}`].join("\n");
  const whole = hideSecrets(all, [KEY]);
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 24; round++) {
    const h = new Hider([KEY]);
    let out = "";
    for (let at = 0; at < all.length; ) { const n = 1 + random(round % 3 ? 12 : 900); out += h.push(all.slice(at, at + n)); at += n; }
    expect(out + h.end() === whole).toBe(true);
  }
  for (const v of values) expect([v, whole.includes(v)]).toEqual([v, false]);
});

test("isn't slow on anything", () => {
  const bad = ["a".repeat(500_000), "password".repeat(60_000), "password=".repeat(50_000), "://a:".repeat(100_000), "eyJ".repeat(150_000), "-----BEGIN ".repeat(40_000), `"${"\\".repeat(400_000)}`, "Authorization: ".repeat(30_000), "--a".repeat(150_000), " ".repeat(400_000), "sk-".repeat(150_000), "-----BEGIN PRIVATE KEY-----\n" + "A".repeat(400_000), "token \t \t".repeat(50_000), `password="${"x".repeat(500)} `.repeat(800)];
  for (const text of bad) {
    const t = performance.now();
    hideSecrets(text, [KEY]);
    expect([text.slice(0, 12), performance.now() - t < 700]).toEqual([text.slice(0, 12), true]);
    // As it's written: 1000 pieces, of which there are ten a second.
    const h = new Hider([KEY]), t2 = performance.now();
    for (let i = 0; i < 60_000; i += 60) h.push(text.slice(i, i + 60));
    expect([text.slice(0, 12), performance.now() - t2 < 8000]).toEqual([text.slice(0, 12), true]);
  }
}, 60_000);
