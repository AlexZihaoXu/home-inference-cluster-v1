// Finding a setting by what it's called or about, and showing it (settings/SettingsPage.tsx).

export interface Entry {
  /** The section's id. */
  section: string;
  /** As it's called there (data-setting); without it the entry stands for the whole section. */
  title?: string;
  /** Other words people may look for. */
  words: string;
  /** Only there with this way of signing in. */
  way?: "password" | "google";
  /** Only admins have it, though everybody has its section. */
  admin?: true;
}

/** Each section and each setting. A new <Row> gets an entry here. */
export const ENTRIES: Entry[] = [
  { section: "general", words: "look appearance answers" },
  { section: "general", title: "Color mode", words: "dark light system night appearance" },
  { section: "general", title: "Theme", words: "colors colours neutral black preset appearance" },
  { section: "general", title: "Accent", words: "color colour buttons links appearance" },
  { section: "general", title: "Reset to defaults", words: "undo original colors appearance" },
  { section: "general", title: "Model", words: "ai llm" },
  { section: "general", title: "Even pace", words: "smooth steady speed bursts pauses waiting turn streaming text" },
  { section: "general", title: "Even pace for API keys", words: "smooth steady speed bursts pauses programs pi opencode streaming" },
  { section: "general", title: "Voice", words: "read aloud speech sound listen speak tts audio answers" },
  { section: "general", title: "Widgets", words: "graphs charts calculators quizzes diagrams apps interactive answers" },
  { section: "account", words: "profile me" },
  { section: "account", title: "Name", words: "rename profile" },
  { section: "account", title: "Email", words: "mail address sign in" },
  { section: "account", title: "Time zone", words: "clock date time hour local region" },
  { section: "account", title: "Password", words: "change security login", way: "password" },
  { section: "account", title: "Sign out everywhere", words: "log out logout devices sessions security" },
  { section: "notifications", words: "push alerts phone notify messages pi" },
  { section: "notifications", title: "This device", words: "push alerts phone notify notifications browser turn on off enable test" },
  { section: "notifications", title: "Test", words: "push notify notifications send try" },
  { section: "notifications", title: "Answers", words: "notify notifications chat chats answer reply ready done finished" },
  { section: "notifications", title: "Questions", words: "notify notifications pi needs answer permission asks waits" },
  { section: "notifications", title: "Errors", words: "notify notifications pi stopped ended failed error" },
  { section: "notifications", title: "Messages from pi", words: "notify notifications sends agent tell own done finished work" },
  { section: "notifications", title: "Node offline", words: "notify notifications nodes machine model down back engine watchdog memory", admin: true },
  { section: "notifications", title: "Show names", words: "notifications session sessions chats titles lock screen private privacy" },
  { section: "notifications", title: "Your devices", words: "push notify notifications phones computers list remove" },
  { section: "keys", words: "api openai programs apps scripts developer token secret client sdk" },
  { section: "keys", title: "Create key", words: "new api add" },
  { section: "keys", title: "Address", words: "api url base endpoint server" },
  { section: "keys", title: "Model name", words: "api id llm" },
  { section: "keys", title: "Example", words: "api curl python code how to use" },
  { section: "keys", title: "Install pi", words: "coding agent get download command terminal cli mac macos linux windows powershell" },
  { section: "keys", title: "Set up a coding agent", words: "api pi opencode script command terminal install connect harness cli mac macos linux windows powershell" },
  { section: "usage", words: "my tokens cost price statistics cache requests chart electricity power energy kwh watts" },
  { section: "shared", words: "sharing artifacts files public private people access open turn off stop" },
  { section: "all-usage", words: "everyone all people tokens cost price statistics cache requests ranking chart electricity power energy kwh watts" },
  { section: "requests", words: "all every log history calls api keys tokens cache hot cold prefill first token time speed failed running" },
  { section: "people", words: "users accounts admin members api keys" },
  { section: "people", title: "Add person", words: "new user create account invite temporary password", way: "password" },
  { section: "people", title: "Add people", words: "new user email address whitelist allow list invite google", way: "google" },
  { section: "models", words: "context thinking node" },
  { section: "models", title: "Model for replies", words: "default llm ai choose" },
  { section: "models", title: "Prices", words: "cost dollars input output cached savings" },
  { section: "nodes", words: "machines computers gpu engine context slots sizes conversation length same time restart stop start log keys address web access memory temperature electricity power watts idle supply efficiency place location" },
  { section: "server", words: "configuration" },
  { section: "server", title: "App name", words: "rename title installed home screen icon sign in product" },
  { section: "server", title: "Slice length", words: "tokens turns queue waiting fair" },
  { section: "server", title: "People at the same time", words: "users maximum concurrent active queue line waiting limit" },
  { section: "server", title: "Public links", words: "share sharing shared artifacts anyone turn off" },
  { section: "server", title: "Electricity", words: "power energy kwh watts cost" },
  { section: "server", title: "Power now", words: "electricity watts energy draws consumption" },
  { section: "server", title: "Places", words: "electricity prices kwh location nodes" },
  { section: "server", title: "Place name", words: "electricity prices rename location" },
  { section: "server", title: "Price of a kWh", words: "electricity energy cost cents tariff" },
  { section: "server", title: "Prices", words: "electricity kwh cost cents tariff time weekend weekday losses tax rebate" },
  { section: "server", title: "Holidays", words: "electricity prices kwh weekend days" },
  { section: "server", title: "Time zone", words: "electricity prices kwh clock" },
  { section: "server", title: "Currency", words: "electricity prices kwh money dollars euro" },
];

const plain = (s: string) => s.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");

/** What fits every word of `query`, best first within the sections' order: those that have it in their name, then the others. */
export function findSettings(query: string, sections: ReadonlyArray<{ id: string; title: string }>, way: Entry["way"] = "password"): Array<{ section: string; titles: string[] }> {
  const asked = plain(query).split(/\s+/).filter(Boolean);
  if (!asked.length) return [];
  const admin = sections.some((s) => s.id === "nodes");
  return sections.flatMap(({ id, title }) => {
    const own = ENTRIES.filter((e) => e.section === id && (e.way ?? way) === way && (admin || !e.admin));
    const fits = (text: string) => asked.every((w) => plain(text).split(/[^\p{L}\p{N}]+/u).some((x) => x.startsWith(w)));
    const rows = own.filter((e) => e.title && fits(`${e.title} ${e.words}`));
    const named = (e: Entry) => (fits(e.title!) ? 0 : 1);
    const whole = own.some((e) => !e.title && fits(`${title} ${e.words}`));
    return rows.length || whole ? [{ section: id, titles: rows.sort((a, b) => named(a) - named(b)).map((e) => e.title!) }] : [];
  });
}

let looking = 0;
/** Scrolls to a setting and lights it up for a moment, once its section is there. */
export function reveal(title: string) {
  const mine = ++looking;
  const until = performance.now() + 3000;
  const look = () => {
    if (mine !== looking) return;
    const el = document.querySelector<HTMLElement>(`.set-scroll [data-setting="${CSS.escape(title)}"]`);
    if (!el) return void (performance.now() < until && requestAnimationFrame(look));
    el.scrollIntoView({ block: "center" });
    el.classList.remove("set-found");
    void el.offsetWidth; // so that it lights up again
    el.classList.add("set-found");
    el.addEventListener("animationend", () => el.classList.remove("set-found"), { once: true });
  };
  requestAnimationFrame(look);
}
