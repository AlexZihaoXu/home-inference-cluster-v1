// The settings: a page of its own at /settings/<section>, with a list of sections at the side; on a phone the list comes
// first, then the section. It lies over the chat, so closing it brings back the chat as it was left.

import { IconButton } from "@/components/Sidebar";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/hooks/use-mobile";
import { SETTINGS_PATH, useApp } from "@/state";
import { AllUsage } from "@/usage/AllUsage";
import { OwnUsage } from "@/usage/OwnUsage";
import { ArrowLeftIcon, BoxIcon, ChartColumnIcon, ChevronRightIcon, ServerIcon, SlidersHorizontalIcon, UserRoundIcon, UsersRoundIcon, XIcon, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { AccountSettings } from "./Account";
import { GeneralSettings } from "./General";
import { ModelSettings } from "./Models";
import { forgetPlaces, Head, SETTINGS_BUTTON, useLink } from "./parts";
import { PeopleSettings } from "./People";
import { ServerSettings } from "./Server";
import "./settings.css";

interface Section {
  id: string;
  title: string;
  Icon: LucideIcon;
  /** Under the title. A section without it brings its own head. */
  description?: string;
  /** `rest`: what follows the section in the address. */
  Body: (p: { rest: string }) => ReactNode;
}
const YOURS: Section[] = [
  { id: "general", title: "General", Icon: SlidersHorizontalIcon, description: "How the app looks and answers.", Body: GeneralSettings },
  { id: "account", title: "Account", Icon: UserRoundIcon, description: "You, on all your devices.", Body: AccountSettings },
  { id: "usage", title: "Usage", Icon: ChartColumnIcon, Body: OwnUsage },
];
/** Only admins have these; the server refuses everyone else too. */
const ADMIN: Section[] = [
  { id: "all-usage", title: "Usage", Icon: ChartColumnIcon, Body: AllUsage },
  { id: "people", title: "People", Icon: UsersRoundIcon, Body: PeopleSettings },
  { id: "models", title: "Models", Icon: BoxIcon, description: "What the node offers. The prices only serve to estimate what the same tokens would have cost elsewhere, also in the past: nobody is charged, and electricity isn't counted.", Body: ModelSettings },
  { id: "server", title: "Server", Icon: ServerIcon, description: "For everyone here. Changes apply right away.", Body: ServerSettings },
];

const FADE_MS = 140;
/** Where Escape has another meaning. */
const KEEPS_ESCAPE = 'input, textarea, select, [role="dialog"], [role="alertdialog"], [role="menu"]';

export function SettingsLayer({ sideWidth }: { sideWidth: number }) {
  const { settings, closeSettings } = useApp();
  const open = settings !== null;
  // While it fades out it goes on showing what it showed.
  const [path, setPath] = useState(settings?.path ?? null);
  if (settings && settings.path !== path) setPath(settings.path);
  const layer = useRef<HTMLDivElement>(null);
  const was = useRef(open);
  useEffect(() => {
    if (open) layer.current?.focus({ preventScroll: true });
    else if (was.current) document.getElementById(SETTINGS_BUTTON)?.focus({ preventScroll: true });
    was.current = open;
    if (open) return;
    const t = window.setTimeout(() => setPath(null), FADE_MS + 30);
    return () => window.clearTimeout(t);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !(e.target as Element).closest?.(KEEPS_ESCAPE)) closeSettings();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, closeSettings]);
  return (
    <div ref={layer} className="set-layer" data-open={open} inert={!open} tabIndex={-1} role="region" aria-label="Settings">
      {path !== null && <Pages path={path} sideWidth={sideWidth} />}
    </div>
  );
}

function Pages({ path, sideWidth }: { path: string; sideWidth: number }) {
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
  useEffect(() => {
    if (unknown) navigate(SETTINGS_PATH, true);
  }, [unknown, navigate]);

  if (mobile) {
    return (
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-1 px-2">
          {now ? (
            <IconButton label={rest ? "Everyone" : "All settings"} onClick={() => goUp(rest ? `${SETTINGS_PATH}/${now.id}${search}` : SETTINGS_PATH)}>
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
            {groups.map((g) => (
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
    <>
      {/* As wide as the sidebar it covers, with everything in the same places. */}
      <aside className="flex shrink-0 flex-col border-r bg-sidebar" style={{ width: "var(--side)", "--side": `${sideWidth}px` } as CSSProperties}>
        <div className="flex h-14 shrink-0 items-center px-2">
          <IconButton label="Back to the chat" onClick={closeSettings}>
            <ArrowLeftIcon />
          </IconButton>
          <span className="truncate font-serif text-[20px] leading-7 font-medium">Settings</span>
        </div>
        <nav aria-label="Settings" className="thin-scroll min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {groups.map((g) => (
            <section key={g.title ?? ""} className="not-first:mt-4">
              {g.title && <h2 className="px-2.5 pb-1.5 text-muted-foreground">{g.title}</h2>}
              {g.sections.map((s) => (
                <SectionLink key={s.id} section={s} active={s === now} className={cn("h-9 gap-2.5 [&_svg]:size-4", s === now ? "bg-sidebar-active" : "hover:bg-sidebar-hover")} />
              ))}
            </section>
          ))}
        </nav>
      </aside>
      {now && <SectionPage key={now.id} section={now} rest={rest} />}
    </>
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
