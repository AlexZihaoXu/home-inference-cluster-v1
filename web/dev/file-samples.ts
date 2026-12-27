// File-tool scenarios for the mock node (INF-6): what it calls, round by round, and what it says at the end.
// The tools themselves run in the web server, on the chat's own files.

export interface FileCall { name: string; args: Record<string, unknown> }
export interface FilePlan {
  key: string;
  about: string;
  /** Each round's calls; `say` is text before them. */
  rounds: Array<{ say?: string; calls: FileCall[] }>;
  answer: string;
}

const SNAKE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Snake</title>
<style>
  :root { --bg: #111827; --cell: #22c55e; --food: #ef4444; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: #f9fafb; font-family: system-ui, sans-serif; }
  .panel { text-align: center; }
  .row { display: flex; justify-content: space-between; margin-bottom: 8px; font-size: 16px; }
  canvas { background: #1f2937; border-radius: 8px; touch-action: none; }
  button { margin-top: 12px; padding: 8px 16px; border: 0; border-radius: 6px; background: var(--cell); color: #052e16; font-size: 14px; cursor: pointer; }
</style>
</head>
<body>
<div class="panel">
  <div class="row"><span>Score: <b id="score">0</b></span></div>
  <canvas id="board" width="400" height="400"></canvas>
  <div><button id="restart">Restart</button></div>
</div>
<script>
const board = document.getElementById("board");
const ctx = board.getContext("2d");
const scoreEl = document.getElementById("score");
const SIZE = 20;
const CELLS = board.width / SIZE;
const SPEED = 120;

let snake, dir, nextDir, food, score, timer, over;

function randomCell() {
  return { x: Math.floor(Math.random() * CELLS), y: Math.floor(Math.random() * CELLS) };
}

function placeFood() {
  do {
    food = randomCell();
  } while (snake.some((s) => s.x === food.x && s.y === food.y));
}

function start() {
  snake = [{ x: 10, y: 10 }, { x: 9, y: 10 }, { x: 8, y: 10 }];
  dir = { x: 1, y: 0 };
  nextDir = dir;
  score = 0;
  over = false;
  scoreEl.textContent = score;
  placeFood();
  clearInterval(timer);
  timer = setInterval(tick, SPEED);
  draw();
}

function tick() {
  dir = nextDir;
  const head = { x: snake[0].x + dir.x, y: snake[0].y + dir.y };
  const hitWall = head.x < 0 || head.y < 0 || head.x >= CELLS || head.y >= CELLS;
  const hitSelf = snake.some((s) => s.x === head.x && s.y === head.y);
  if (hitWall || hitSelf) {
    gameOver();
    return;
  }
  snake.unshift(head);
  if (head.x === food.x && head.y === food.y) {
    score += 1;
    scoreEl.textContent = score;
    placeFood();
  } else {
    snake.pop();
  }
  draw();
}

function gameOver() {
  over = true;
  clearInterval(timer);
  ctx.fillStyle = "rgba(0, 0, 0, 0.6)";
  ctx.fillRect(0, 0, board.width, board.height);
  ctx.fillStyle = "#f9fafb";
  ctx.font = "28px system-ui";
  ctx.textAlign = "center";
  ctx.fillText("Game over", board.width / 2, board.height / 2);
}

function draw() {
  ctx.clearRect(0, 0, board.width, board.height);
  ctx.fillStyle = "#ef4444";
  ctx.fillRect(food.x * SIZE, food.y * SIZE, SIZE - 1, SIZE - 1);
  ctx.fillStyle = "#22c55e";
  for (const s of snake) {
    ctx.fillRect(s.x * SIZE, s.y * SIZE, SIZE - 1, SIZE - 1);
  }
}

const KEYS = {
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
};

document.addEventListener("keydown", (e) => {
  const next = KEYS[e.key];
  if (!next) return;
  e.preventDefault();
  if (next.x === -dir.x && next.y === -dir.y) return;
  nextDir = next;
});

document.getElementById("restart").addEventListener("click", start);
start();
</script>
</body>
</html>
`;

const TRIP = `# Montréal weekend

Three days, two people, by train from Toronto.

## Getting there

- Train leaves Union at 8:32 and arrives at 13:47.
- Return on Sunday at 17:00.

## Friday

- 14:30: drop the bags at the hotel
- 15:30: walk through Old Montréal
- 19:00: dinner at a bistro — book ahead

## Saturday

- 9:00: bagels in Mile End
- 11:00: hike up Mount Royal
- 14:00: Museum of Fine Arts
- 19:00: dinner in Little Italy

## Sunday

- 10:00: Jean-Talon Market
- 13:00: lunch
- 17:00: train home

## Budget

| Item | Cost |
|---|---|
| Train | $240 |
| Hotel | $380 |
| Food | $300 |
| Museum | $50 |
| **Total** | **$970** |

## To pack

- [ ] Passport or ID
- [ ] Rain jacket
- [ ] Walking shoes
`;

const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 120" role="img" aria-label="Mountain logo">
  <rect width="240" height="120" rx="16" fill="#0f766e"/>
  <path d="M30 95 85 35l28 32 22-24 50 52Z" fill="#ccfbf1"/>
  <circle cx="188" cy="34" r="12" fill="#fde68a"/>
  <script>document.title = "must never run"</script>
</svg>
`;

const NOTE = "# Shopping\n\n- [ ] Milk\n- [ ] Bread\n";
const PLAIN = `<h1>Reading list</h1>
<p>A page without any style of its own, and <a href="https://example.com/">a link that must not go anywhere</a>.</p>
<p><a href="#end">Jump to the end</a></p>
<button onclick="this.textContent = 'Clicked'">Press</button>
<form><label>Name <input name="n"></label></form>
${Array.from({ length: 40 }, (_, i) => `<p>Book ${i + 1}</p>`).join("\n")}
<p id="end">The end.</p>
`;
const LONG = `# Long table of days\n\n${Array.from({ length: 900 }, (_, i) => `- Day ${i + 1}: a line of text that makes this document long enough to need several reads.`).join("\n")}\n`;
const code = (n: number) => Array.from({ length: n }, (_, i) => `def step_${i + 1}(value: int) -> int:\n    """Step ${i + 1} of the pipeline."""\n    return value * ${i + 2} + ${i}\n`).join("\n");

const write = (path: string, content: string, versions?: boolean): FileCall => ({ name: "write", args: { path, content, ...(versions === undefined ? {} : { versions }) } });
const edit = (path: string, ...edits: Array<[string, string]>): FileCall => ({ name: "edit", args: { path, edits: edits.map(([oldText, newText]) => ({ oldText, newText })) } });

const PLOT = `import numpy as np
import matplotlib.pyplot as plt

years = np.arange(0, 31)
rates = {"3%": 0.03, "5%": 0.05, "7%": 0.07}

fig, ax = plt.subplots(figsize=(8, 5))
for name, r in rates.items():
    # $200 a month, paid at the end of each month
    balance = 200 * ((1 + r / 12) ** (years * 12) - 1) / (r / 12)
    ax.plot(years, balance / 1000, label=name)
    print(f"{name}: \${balance[-1]:,.0f}")

ax.set(title="Saving $200 a month", xlabel="Years", ylabel="Thousand dollars")
ax.legend(title="Return per year")
ax.grid(alpha=0.3)
plt.show()
`;
/** Long enough to be seen growing; prints for some 6 s, also a line bit by bit and one to the errors. */
const SEARCH = `import random
import sys
import time

random.seed(7)

# Towns on a map, as x and y in kilometres
towns = {f"Town {i + 1}": (random.uniform(0, 100), random.uniform(0, 100)) for i in range(24)}
names = list(towns)


def distance(a: str, b: str) -> float:
    (x1, y1), (x2, y2) = towns[a], towns[b]
    return ((x1 - x2) ** 2 + (y1 - y2) ** 2) ** 0.5


def length(route: list[str]) -> float:
    """The whole way round, back to where it began."""
    return sum(distance(a, b) for a, b in zip(route, route[1:] + route[:1]))


def improve(route: list[str], tries: int) -> list[str]:
    """Turns parts of the route around and keeps what is shorter."""
    best = length(route)
    for _ in range(tries):
        i, j = sorted(random.sample(range(len(route)), 2))
        other = route[:i] + route[i:j + 1][::-1] + route[j + 1:]
        if (now := length(other)) < best:
            route, best = other, now
    return route


route = names[:]
print(f"{len(names)} towns, first route: {length(route):.1f} km")
for n in range(1, 25):
    route = improve(route, 400)
    print(f"round {n:2}: {length(route):7.1f} km, starts with {', '.join(route[:3])}")
    time.sleep(0.2)
print("checking ", end="")
for _ in range(10):
    print(".", end="")
    time.sleep(0.12)
print(" done")
print("The seed is fixed, so another run gives the same route.", file=sys.stderr)
round(length(route), 1)
`;
const python = (code: string, files?: string[]): FileCall => ({ name: "run_python", args: { code, ...(files ? { files } : {}) } });
const BUDGET = `import openpyxl
from openpyxl.styles import Font

wb = openpyxl.Workbook()
ws = wb.active
ws.title = "Budget"
for row in [("Item", "Cost"), ("Rent", 1200), ("Food", 400), ("Travel", 150)]:
    ws.append(row)
ws.append(("Total", "=SUM(B2:B4)"))
for cell in ws[1] + ws[5]:
    cell.font = Font(bold=True)
ws.column_dimensions["A"].width = 24
wb.save("out/budget.xlsx")
`;
const LETTER = `import docx
from fpdf import FPDF

d = docx.Document()
d.add_heading("Moving in March", 0)
d.add_paragraph("Dear neighbours, we move in on Saturday. It may be loud until noon.")
d.save("out/letter.docx")

pdf = FPDF()
for n in range(1, 4):
    pdf.add_page()
    pdf.set_font("Helvetica", size=28)
    pdf.cell(text=f"Page {n}")
pdf.output("out/plans/moving.pdf")
`;

export const FILE_PLANS: FilePlan[] = [
  { key: "/python", about: "runs Python: numbers and a plot", rounds: [{ say: "I'll work it out for three rates and draw it.", calls: [python(PLOT)] }], answer: "After 30 years you'd have about **$116,500** at 3% a year, **$166,500** at 5% and **$244,000** at 7%. You'd have paid in $72,000 yourself, so the rate matters more the longer you wait." },
  { key: "/pylive", about: "runs Python: longer code, and it prints for some seconds", rounds: [{ say: "I'll look for a short route and tell you how it goes.", calls: [python(SEARCH)] }], answer: "The route got much shorter in the first rounds and then hardly changed, so this is close to the best one." },
  { key: "/pyplots", about: "runs Python: three pictures, one of them tall", rounds: [{ calls: [python("import matplotlib.pyplot as plt\nplt.figure(); plt.bar([\"tea\", \"coffee\", \"cocoa\"], [12, 30, 7])\nplt.figure(); plt.pie([3, 5, 2], labels=[\"a\", \"b\", \"c\"])\nplt.figure(figsize=(3, 8)); plt.plot([1, 4, 2, 5], range(4))")] }], answer: "Here they are: the units, the shares and the depth." },
  { key: "/pypixels", about: "Python makes very small pictures: a cursor, a tile, a wide strip", rounds: [{ say: "Three small ones.", calls: [python("from PIL import Image\n\ncursor = Image.new(\"RGBA\", (16, 16))\nfor y in range(12):\n    for x in range(y + 1):\n        cursor.putpixel((x, y), (255, 255, 255, 255) if 0 < x < y < 11 else (20, 20, 20, 255))\ncursor.show()\ntile = Image.new(\"RGB\", (32, 24))\nfor y in range(24):\n    for x in range(32):\n        tile.putpixel((x, y), (40, 140, 60) if (x // 4 + y // 4) % 2 else (220, 190, 90))\ntile.show()\nImage.linear_gradient(\"L\").resize((64, 8)).show()")] }], answer: "The cursor is 16 by 16, the tile 32 by 24 and the strip 64 by 8." },
  { key: "/pymend", about: "Python with a mistake, then mended", rounds: [{ say: "I'll add it up.", calls: [python("import pandas as pd\n\nsales = pd.DataFrame({\"item\": [\"tea\", \"coffee\"], \"units\": [12, 30]})\nprint(sales)\nsales[\"unit\"].sum()")] }, { calls: [python("import pandas as pd\n\nsales = pd.DataFrame({\"item\": [\"tea\", \"coffee\"], \"units\": [12, 30]})\nsales[\"units\"].sum()")] }], answer: "42 units were sold in all." },
  { key: "/pyloop", about: "Python that never ends: stopped after 15 s", rounds: [{ calls: [python("print(\"counting\")\nn = 0\nwhile True:\n    n += 1")] }], answer: "That ran for too long, so it was stopped." },
  { key: "/pycsv", about: "Python on uploads/orders.csv (add it first)", rounds: [{ calls: [python("import io\nimport pandas as pd\n\norders = pd.read_csv(io.BytesIO(files[\"uploads/orders.csv\"]))\norders.groupby(\"item\").units.agg([\"count\", \"sum\", \"mean\"]).round(2)", ["uploads/orders.csv"])] }], answer: "Those are the units by item." },
  { key: "/file", about: "makes snake.html (keeps versions)", rounds: [{ calls: [{ ...write("snake.html", SNAKE, true), args: { path: "snake.html", title: "Snake Game", content: SNAKE, versions: true } }] }], answer: "I made a Snake game you can play with the arrow keys. It counts your score and has a restart button." },
  { key: "/faster", about: "edits snake.html: speed (needs /file first)", rounds: [{ calls: [edit("snake.html", ["const SPEED = 120;", "const SPEED = 70;"])] }], answer: "The snake moves faster now." },
  { key: "/blue", about: "edits snake.html twice in one reply", rounds: [{ calls: [edit("snake.html", ['ctx.fillStyle = "#22c55e";', 'ctx.fillStyle = "#3b82f6";'])] }, { calls: [edit("snake.html", ["--cell: #22c55e", "--cell: #3b82f6"], ["<title>Snake</title>", "<title>Blue Snake</title>"])] }], answer: "The snake and the button are blue now." },
  { key: "/doc", about: "makes trip.md (keeps versions)", rounds: [{ calls: [write("trip.md", TRIP, true)] }], answer: "Your weekend plan is ready, with a budget and a packing list." },
  { key: "/hotel", about: "reads and edits trip.md", rounds: [{ calls: [{ name: "read", args: { path: "trip.md" } }] }, { calls: [edit("trip.md", ["$380", "$420"], ["**$970**", "**$1,010**"])] }], answer: "The hotel is $420 now, and the total $1,010." },
  { key: "/note", about: "makes shopping.md without versions", rounds: [{ calls: [write("shopping.md", NOTE, false)] }], answer: "Here's a short shopping list." },
  { key: "/eggs", about: "edits shopping.md (no versions)", rounds: [{ calls: [edit("shopping.md", ["- [ ] Bread\n", "- [ ] Bread\n- [ ] Eggs\n"])] }], answer: "I added eggs." },
  { key: "/office", about: "Python makes an Excel workbook, a Word document and a PDF", rounds: [{ say: "I'll make the workbook first.", calls: [python(BUDGET)] }, { calls: [python(`import os\nos.makedirs("out/plans", exist_ok=True)\n${LETTER}`)] }], answer: "The budget, the letter and the plan are ready. The total is worked out when Excel opens the file." },
  { key: "/raise", about: "Python changes two cells of budget.xlsx (needs /office first)", rounds: [{ calls: [python("import openpyxl\n\nwb = openpyxl.load_workbook(\"budget.xlsx\")\nws = wb[\"Budget\"]\nws[\"B2\"] = 1300\nws[\"B3\"] = 450\nwb.save(\"out/budget.xlsx\")", ["budget.xlsx"])] }], answer: "Rent is 1,300 and food 450 now. Everything else is as it was." },
  { key: "/link", about: "a link to download budget.xlsx (needs /office first)", rounds: [{ calls: [{ name: "download_link", args: { path: "budget.xlsx" } }] }], answer: "Here it is: [budget.xlsx]({link}). It works for 24 hours, and only for you." },
  { key: "/manyfiles", about: "five files of different kinds in one go", rounds: [{ say: "I'll put this together.", calls: [write("site/index.html", PLAIN, true), write("logo.svg", LOGO, false), write("data/prices.csv", "item,price\ntea,3.50\ncoffee,4.25\n", false), write("tools/pipeline.py", code(60), true), write("a-file-with-quite-a-long-name-that-has-to-be-shortened-on-a-phone.txt", "Plain text.\nTwo lines.\n")] }], answer: "I made a page, a logo, a price list, a script and a note." },
  { key: "/plainpage", about: "a page with no colours of its own, links and a form", rounds: [{ calls: [write("reading.html", PLAIN, true)] }], answer: "Your reading list is a page now." },
  { key: "/longfile", about: "a long document, then reads it back in parts", rounds: [{ calls: [write("long.md", LONG)] }, { calls: [{ name: "read", args: { path: "long.md" } }] }, { calls: [{ name: "read", args: { path: "long.md", offset: 700, limit: 20 } }, { name: "ls", args: {} }] }], answer: "The document is there, and I checked it." },
  { key: "/deletefile", about: "asks to delete snake.html", rounds: [{ calls: [{ name: "delete", args: { path: "snake.html" } }] }], answer: "I can delete snake.html. Please confirm below." },
  { key: "/badfiles", about: "file calls that go wrong, then one that works", rounds: [{ calls: [write("../etc/passwd", "x"), edit("missing.md", ["a", "b"]), write("report.pdf", "x")] }, { calls: [write("report.md", "# Report\n\nIt worked in the end.\n")] }], answer: "Two names didn't work, so it's in report.md." },
  // For uploads/notes.md, uploads/server.log and uploads/photo.png (INF-19): every tool once, one that goes wrong, and folders.
  { key: "/publish", about: "makes trip.md and publishes it as an artifact", rounds: [{ calls: [write("trip.md", TRIP, true)] }, { calls: [{ name: "publish_artifact", args: { path: "trip.md", title: "Weekend in Montreal" } }] }], answer: "Your weekend plan is in your artifacts, so you can open it from any chat." },
  { key: "/republish", about: "edits trip.md and publishes it again (needs /publish first)", rounds: [{ calls: [edit("trip.md", ["$380", "$420"], ["**$970**", "**$1,010**"])] }, { calls: [{ name: "publish_artifact", args: { path: "trip.md", note: "A dearer hotel in the old town" } }] }], answer: "The new version has the dearer hotel." },
  { key: "/tour", about: "every file tool on notes.md, server.log and photo.png (add them first)", rounds: [
    { say: "I'll look through your files first.", calls: [{ name: "ls", args: {} }, { name: "read", args: { path: "uploads/server.log", offset: 1200, limit: 40 } }, { name: "search", args: { query: "error", path: "*.log" } }, { name: "view", args: { path: "uploads/photo.png" } }] },
    { calls: [edit("uploads/notes.md", ["a", "b"])] },
    { calls: [{ name: "copy", args: { path: "uploads/notes.md", to: "work/notes.md" } }, write("work/draft/summary.md", "# Summary\n\nThree errors, all in the evening.\n"), { name: "move", args: { path: "work/notes.md", to: "work/plan.md" } }] },
    { calls: [{ name: "delete", args: { path: "work/draft" } }] },
  ], answer: "Your log has a few errors, all in the evening. I put a copy of your notes in work/plan.md, and I'd delete the drafts folder." },
  // Questions to the person (INF-38). What the mock says to the answer is in mock-node.ts (answered).
  { key: "/ask", about: "asks a question with three short choices", rounds: [{ say: "Happy to plan that.", calls: [{ name: "ask_user", args: { question: "How many people are coming?", choices: ["2", "3 or 4", "More than 4"] } }] }], answer: "" },
  { key: "/asklong", about: "a question with long choices, and nothing said before it", rounds: [{ calls: [{ name: "ask_user", args: { question: "The old bike needs a new chain, brakes and a wheel. What would you rather do with it?", choices: ["Repair it myself, step by step", "Take it to a shop and compare the prices first", "Sell it as it is and buy a used one"] } }] }], answer: "" },
  { key: "/asktwice", about: "two questions and a search in one go: only the first is asked", rounds: [{ calls: [{ name: "ask_user", args: { question: "Tea or coffee?", choices: ["Tea", "Coffee"] } }, { name: "ask_user", args: { question: "With milk?", choices: ["Yes", "No"] } }, { name: "web_search", args: { query: "tea" } }] }], answer: "" },
  { key: "/askbad", about: "a question with one choice (refused), then a right one", rounds: [{ calls: [{ name: "ask_user", args: { question: "Is it fine?", choices: ["Yes"] } }] }, { calls: [{ name: "ask_user", args: { question: "Which size?", choices: ["Small", "Large"] } }] }], answer: "" },
  { key: "/location", about: "asks where the person is", rounds: [{ say: "Let me see what's close to you.", calls: [{ name: "ask_location", args: { reason: "To find pharmacies near you" } }] }], answer: "" },
  // Looking places up (docs/maps.md), only where there are map files. The mock can't put what was found into its map.
  { key: "/places", about: "looks up places for a map: several, one that isn't there, then the nearest of a kind", rounds: [{ say: "I'll look up where they are.", calls: [{ name: "find_place", args: { places: ["Reykjavík, Iceland", "Akureyri, Iceland", "Selfoss, Iceland", "Quillonmere"] } }] }, { calls: [{ name: "find_place", args: { places: ["library"], near: "Reykjavík" } }] }, { calls: [{ name: "find_place", args: { places: ["Quillonmere"] } }] }], answer: "Reykjavík and Akureyri are about 250 km apart in a straight line." },
  { key: "/silentfile", about: "makes a file and says nothing", rounds: [{ calls: [write("quiet.md", "# Quiet\n\nNo words with it.\n")] }], answer: "" },
];
