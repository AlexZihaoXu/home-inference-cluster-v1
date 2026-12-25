// The settings: a window over the dimmed chat, with a list of sections at the side; on a phone it fills the screen, and the
// list comes first, then the section. Each section has an address, /settings/<section>. Closing brings back the chat as
// it was left.

import { IconButton } from "@/components/Sidebar";
import { googleSignIn } from "@/lib/session";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/hooks/use-mobile";
import { SETTINGS_PATH, useApp } from "@/state";
import { Nodes } from "@/nodes/Nodes";
import { AllUsage } from "@/usage/AllUsage";
import { OwnUsage } from "@/usage/OwnUsage";
import { Requests } from "@/usage/Requests";
import { ArrowLeftIcon, BellIcon, BoxIcon, ChartColumnIcon, ChevronRightIcon, CpuIcon, KeyRoundIcon, LogsIcon, SearchIcon, ServerIcon, Share2Icon, SlidersHorizontalIcon, UserRoundIcon, UsersRoundIcon, XIcon, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AccountSettings } from "./Account";
import { GeneralSettings } from "./General";
import { KeySettings } from "./Keys";
import { ModelSettings } from "./Models";
import { NotificationSettings } from "./Notifications";
import { forgetPlaces, Head, SETTINGS_BUTTON, useLink } from "./parts";
import { PeopleSettings } from "./People";
import { findSettings, reveal } from "./search";
import { ServerSettings } from "./Server";
import { SharedSettings } from "./Shared";
import "./settings.css";

interface Section {
  id: string;
  title: string;
  Icon: LucideIcon;
  /** Under the title. A section without it brings its own head. */
  description?: string;
  /** What the way back from one of its pages is called. */
  all?: string;
  /** `rest`: what follows the section in the address. */
  Body: (p: { rest: string }) => ReactNode;
}
const YOURS: Section[] = [
  { id: "general", title: "General", Icon: SlidersHorizontalIcon, description: "How the app looks and answers.", Body: GeneralSettings },
  { id: "account", title: "Account", Icon: UserRoundIcon, description: "You, on all your devices.", Body: AccountSettings },
  { id: "notifications", title: "Notifications", Icon: BellIcon, description: "Know when pi needs you, also with HIC closed.", Body: NotificationSettings },
  { id: "usage", title: "Usage", Icon: ChartColumnIcon, Body: OwnUsage },
  { id: "keys", title: "API keys", Icon: KeyRoundIcon, Body: KeySettings },
  { id: "shared", title: "Shared links", Icon: Share2Icon, description: "Files and artifacts that others can open. A link that is turned off never works again.", Body: SharedSettings },
];
/** Only admins have these; the server refuses everyone else too. */
const ADMIN: Section[] = [
  { id: "all-usage", title: "Usage", Icon: ChartColumnIcon, all: "Everyone", Body: AllUsage },
  { id: "requests", title: "Requests", Icon: LogsIcon, Body: Requests },
  { id: "people", title: "People", Icon: UsersRoundIcon, Body: PeopleSettings },
  { id: "models", title: "Models", Icon: BoxIcon, description: "What the nodes offer. The prices only serve to estimate what the same tokens would have cost elsewhere, also in the past: nobody is charged, and electricity isn't counted.", Body: ModelSettings },
  { id: "nodes", title: "Nodes", Icon: CpuIcon, all: "All nodes", Body: Nodes },
  { id: "server", title: "Server", Icon: ServerIcon, description: "For everyone here. Changes apply right away.", Body: ServerSettings },
];

const FADE_MS = 160;
/** Where Escape has another meaning. */
const KEEPS_ESCAPE = 'input, textarea, select, [role="dialog"], [role="alertdialog"], [role="menu"]';

export function SettingsLayer() {
  const { settings, closeSettings } = useApp();
  const open = settings !== null;
  // While it fades out it goes on showing what it showed.
  const [path, setPath] = useState(settings?.path ?? null);
  if (settings && settings.path !== path) setPath(settings.path);
  const layer = useRef<HTMLDivElement>(null);
  const was = useRef(open);
  useEffect(() => {
    // Typing finds a setting right away; on a phone that would open the keyboard.
    if (open) (window.matchMedia("(min-width: 768px) and (hover: hover)").matches ? (layer.current?.querySelector<HTMLElement>("[data-settings-search]") ?? layer.current) : layer.current)?.focus({ preventScroll: true });
    else if (was.current) document.getElementById(SETTINGS_BUTTON)?.focus({ preventScroll: true });
    was.current = open;
    if (open) return;
    const t = window.setTimeout(() => setPath(null), FADE_MS + 30);
    return () => window.clearTimeout(t);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const keeps = (e.target as Element).closest?.(KEEPS_ESCAPE);
      if (!keeps || keeps.classList.contains("set-window")) closeSettings();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, closeSettings]);
  // A press on the dimmed chat closes them, but not a selection that only ends there.
  const outside = useRef(false);
  return (
    <div
      ref={layer}
      className="set-layer"
      data-open={open}
      inert={!open}
      tabIndex={-1}
      onPointerDown={(e) => void (outside.current = e.target === e.currentTarget)}
      onClick={(e) => outside.current && e.target === e.currentTarget && closeSettings()}
    >
      {path !== null && <Pages path={path} />}
    </div>
  );
}

function Pages({ path }: { path: string }) {
  const { user, settings, navigate, goUp, closeSettings } = useApp();
  const search = settings?.search ?? "";
  const mobile = useIsMobile();
  const groups = [{ title: null, sections: YOURS }, ...(user.role === "admin" ? [{ title: "Admin", sections: ADMIN }] : [])];
  const [id = "", ...more] = path.slice(SETTINGS_PATH.length + 1).split("/");
  const rest = more.join("/");
  const asked = groups.flatMap((g) => g.sections).find((s) => s.id === id);
  // On a desktop the list isn't a page: the first section is open beside it.
  const now = asked ?? (mobile ? null : YOURS[0]!);
  const unknown = id !== "" && !asked;
  const [query, setQuery] = useState("");
  const find = <SearchField query={query} onQuery={setQuery} onEscape={closeSettings} />;
  const found = query.trim() ? <Results query={query} sections={groups.flatMap((g) => g.sections)} now={now} /> : null;
  useEffect(() => {
    if (unknown) navigate(SETTINGS_PATH, true);
  }, [unknown, navigate]);

  if (mobile) {
    return (
      <div role="region" aria-label="Settings" className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-1 px-2">
          {now ? (
            <IconButton label={rest ? (now.all ?? now.title) : "All settings"} onClick={() => goUp(rest ? `${SETTINGS_PATH}/${now.id}${search}` : SETTINGS_PATH)}>
              <ArrowLeftIcon />
            </IconButton>
          ) : (
            <span className="w-2" />
          )}
          <h1 className="min-w-0 flex-1 truncate text-[16px] font-semibold">{now ? (ADMIN.includes(now) && now.title === "Usage" ? "Usage of everyone" : now.title) : "Settings"}</h1>
          <IconButton label="Close settings" onClick={closeSettings}>
            <XIcon />
          </IconButton>
        </header>
        {now ? (
          <SectionPage key={now.id} section={now} rest={rest} />
        ) : (
          <nav aria-label="Settings" className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-2 pb-8">
            <div className="px-1 pt-1 pb-3">{find}</div>
            {found ?? groups.map((g) => (
              <section key={g.title ?? ""} className="mt-1 not-first:mt-5">
                {g.title && <h2 className="px-2.5 pb-1 text-[13px] leading-5 text-muted-foreground">{g.title}</h2>}
                {g.sections.map((s) => (
                  <SectionLink key={s.id} section={s} className="h-12 gap-3 text-[15px] active:bg-accent [&_svg]:size-[18px]">
                    <ChevronRightIcon className="-mr-0.5 ml-auto text-muted-foreground" aria-hidden />
                  </SectionLink>
                ))}
              </section>
            ))}
          </nav>
        )}
      </div>
    );
  }
  return (
    <div className="set-window" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <header className="set-bar">
        <span id="settings-title">Settings</span>
        <IconButton label="Close settings" onClick={closeSettings}>
          <XIcon />
        </IconButton>
      </header>
      <div className="flex min-h-0 flex-1">
        <nav aria-label="Settings" className="set-side thin-scroll">
          {find}
          {found ?? groups.map((g) => (
            <section key={g.title ?? ""}>
              {g.title && <h2>{g.title}</h2>}
              {g.sections.map((s) => (
                <SectionLink key={s.id} section={s} active={s === now} className={cn("h-8 gap-2.5 [&_svg]:size-4", s === now ? "bg-sidebar-active" : "hover:bg-sidebar-hover")} />
              ))}
            </section>
          ))}
        </nav>
        {now && <SectionPage key={now.id} section={now} rest={rest} />}
      </div>
    </div>
  );
}

function SearchField({ query, onQuery, onEscape }: { query: string; onQuery: (q: string) => void; onEscape: () => void }) {
  return (
    <label className="set-find">
      <SearchIcon aria-hidden />
      <input
        type="search"
        value={query}
        placeholder="Search"
        aria-label="Search settings"
        autoComplete="off"
        spellCheck={false}
        data-settings-search
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          const results = [...(e.currentTarget.closest("nav")?.querySelectorAll<HTMLElement>("a") ?? [])];
          if (e.key === "Escape") {
            e.preventDefault();
            if (query) onQuery("");
            else onEscape();
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            results[0]?.focus();
          } else if (e.key === "Enter" && query.trim()) (results.find((a) => a.dataset.row !== undefined) ?? results[0])?.click();
        }}
      />
    </label>
  );
}

/** The sections with something that fits, and those settings under them. */
function Results({ query, sections, now }: { query: string; sections: Section[]; now: Section | null }) {
  const found = findSettings(query, sections, googleSignIn() ? "google" : "password");
  if (!found.length) return <p className="px-2.5 py-2 text-[13px] leading-[18px] text-muted-foreground">Nothing found for “{query.trim()}”.</p>;
  return found.map(({ section, titles }) => {
    const s = sections.find((x) => x.id === section)!;
    return (
      <div key={section} className="set-result">
        <SectionLink section={ADMIN.includes(s) && s.title === "Usage" ? { ...s, title: "Usage of everyone" } : s} className={cn("h-8 gap-2.5 hover:bg-sidebar-hover [&_svg]:size-4 max-md:h-11 max-md:text-[15px]", s === now && !titles.length && "bg-sidebar-active")} />
        {titles.map((t) => <SettingLink key={t} section={section} title={t} />)}
      </div>
    );
  });
}
function SettingLink({ section, title }: { section: string; title: string }) {
  const link = useLink(`${SETTINGS_PATH}/${section}`, forgetPlaces);
  return (
    <a
      {...link}
      data-row
      onClick={(e) => {
        link.onClick(e);
        if (e.defaultPrevented) reveal(title);
      }}
      className="flex h-8 items-center truncate rounded-lg pr-2.5 pl-9 text-[13px] text-muted-foreground transition-colors outline-none hover:bg-sidebar-hover hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset max-md:h-10 max-md:text-[14px]"
    >
      {title}
    </a>
  );
}

function SectionLink({ section: { id, title, Icon }, active, className, children }: { section: Section; active?: boolean; className: string; children?: ReactNode }) {
  return (
    <a {...useLink(`${SETTINGS_PATH}/${id}`, forgetPlaces)} aria-current={active ? "page" : undefined} className={cn("flex w-full items-center rounded-lg px-2.5 transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset", className)}>
      <Icon className="shrink-0" aria-hidden />
      <span className="truncate">{title}</span>
      {children}
    </a>
  );
}

function SectionPage({ section: { title, description, Body }, rest }: { section: Section; rest: string }) {
  return (
    <main key={rest} data-settings-scroll className="thin-scroll set-scroll min-h-0 min-w-0 flex-1 overflow-y-auto">
      <div className="set-column">
        {description && <Head title={title}>{description}</Head>}
        <Body rest={rest} />
      </div>
    </main>
  );
}
