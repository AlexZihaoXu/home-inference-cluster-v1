// The menu of a file, wherever it shows: by a right click, a long press or the menu key on what it wraps, and in the panel
// also by a button. What is in it: menu.ts.

import { MENU_ITEM } from "@/components/ChatMenu";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { api } from "@/lib/api";
import { canCopyImages, copyImage, copyTextLater } from "@/lib/clipboard";
import { cn } from "@/lib/utils";
import {
  CheckIcon, CopyIcon, DownloadIcon, EllipsisIcon, EyeIcon, FolderInputIcon, FolderPlusIcon, ImageIcon, LibraryIcon, type LucideIcon, PencilIcon, RotateCwIcon, Share2Icon, Trash2Icon, XIcon,
} from "lucide-react";
import { type ComponentType, createContext, Fragment, type ReactElement, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { type Thing, useFileActions } from "./FileActions";
import { type About, type Entry, type Line, menuOf } from "./menu";
import { nameOf } from "./model";
import { loadText } from "./text";

const ICONS: Record<Entry, LucideIcon> = {
  open: EyeIcon, close: XIcon, download: DownloadIcon, "copy-text": CopyIcon, "copy-image": ImageIcon, share: Share2Icon, artifact: LibraryIcon, folder: FolderPlusIcon, rename: PencilIcon, move: FolderInputIcon, delete: Trash2Icon,
  retry: RotateCwIcon, remove: XIcon,
};
const RED: ReadonlySet<Entry> = new Set(["delete"]);

type Item = ComponentType<{ className?: string; disabled?: boolean; onSelect?: (e: Event) => void; children?: ReactNode }>;
interface Menu { lines: (Item: Item, Separator: ComponentType) => ReactNode; onOpenChange: (open: boolean) => void; onCloseAutoFocus: (e: Event) => void }
const Around = createContext<{ menu: Menu; large: boolean } | null>(null);

/** Closes the open menu, as Escape does: the menus can't be told in another way. */
export const closeMenu = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

/**
 * `about`: null has no menu, and no menu of the browser's either. `open`: whether it's shown; null when it can't be.
 * `button`: there is a FileMenuButton inside, for the same menu.
 */
export function FileMenu({ about, open = null, onOpen, onRetry, onRemove, button, children }: {
  about: About | null;
  open?: boolean | null;
  onOpen?: () => void;
  onRetry?: () => void;
  onRemove?: () => void;
  button?: "small" | "large";
  children: ReactElement;
}) {
  const actions = useFileActions();
  const act: Act = (entry, copy, leads) => {
    const start = (what: "rename" | "move" | "delete", row: Thing) => {
      leads();
      actions?.start({ what, row });
    };
    const id = about?.kind === "sent" ? about.id : about?.kind === "file" ? (about.version ?? about.file.id) : "";
    const upload = about?.kind === "sent" ? about.id : about?.kind === "file" ? about.file.upload?.id : undefined;
    const row: Thing | null = about?.kind === "file" ? { kind: "file", path: about.file.path, name: nameOf(about.file.path), files: 0 } : about?.kind === "folder" ? about : null;
    switch (entry) {
      case "open": case "close": return onOpen?.();
      case "retry": return onRetry?.();
      case "remove": return onRemove?.();
      case "download": return about?.kind === "picture" ? save(about.save!) : upload ? save(`/api/attachments/${upload}?save`) : actions?.api.download(id);
      case "copy-image": return copy(copyImage(about?.kind === "picture" ? about.src : `/api/attachments/${upload}`));
      case "copy-text": return copy(copyTextLater(upload ? api.uploadPart(upload, null).then((p) => p.text) : loadText(actions!.chatId, id)));
      case "share":
        leads();
        return about?.kind === "file" ? actions?.start({ what: "share", file: about.file, version: id }) : undefined;
      case "artifact": return about?.kind === "file" ? actions?.start({ what: "artifact", file: about.file, version: id }) : undefined;
      case "folder":
        leads();
        return row ? actions?.start({ what: "folder", in: row.path }) : undefined;
      default: return row ? start(entry, row) : undefined;
    }
  };

  const groups = about ? menuOf(about, { open, busy: actions?.busy ?? false, incognito: actions?.incognito ?? false, images: canCopyImages() }) : [];
  return <EntryMenu groups={groups} act={act} button={button}>{children}</EntryMenu>;
}

/** What an entry does. `copy`: the menu stays a moment, to say how it went. `leads`: a window opens, which takes the focus itself. */
export type Act = (entry: Entry, copy: (done: Promise<boolean>) => void, leads: () => void) => void;

/** The menu itself, with these entries around `children`; without any there is none, and none of the browser's either. */
export function EntryMenu({ groups, act, button, children }: { groups: Line[][]; act: Act; button?: "small" | "large"; children: ReactElement }) {
  const [copied, setCopied] = useState<{ entry: Entry; ok: boolean } | null>(null);
  const leads = useRef(false);
  const timer = useRef(0);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    window.clearTimeout(timer.current);
    stop.current?.();
  }, []);
  const run = (l: Line, e: Event) => act(l.entry, (done) => {
    e.preventDefault();
    void done.then((ok) => {
      setCopied({ entry: l.entry, ok });
      timer.current = window.setTimeout(closeMenu, ok ? 700 : 1500);
    });
  }, () => (leads.current = true));

  const menu: Menu = {
    lines: (Item, Separator) => groups.map((g, i) => (
      <Fragment key={g[0]!.entry}>
        {/* (Delete is set apart; the others are one list.) */}
        {i > 0 && i === groups.length - 1 && <Separator />}
        {g.map((l) => {
          const said = copied?.entry === l.entry ? copied : null;
          const Icon = said?.ok ? CheckIcon : ICONS[l.entry];
          return (
            <Item key={l.entry} className={cn(MENU_ITEM, RED.has(l.entry) && "text-destructive focus:text-destructive [&_svg]:!text-destructive")} disabled={l.disabled} onSelect={(e) => run(l, e)}>
              <Icon />
              {said ? (said.ok ? "Copied" : "Couldn't copy") : l.label}
            </Item>
          );
        })}
      </Fragment>
    )),
    onOpenChange: (now) => {
      stop.current?.();
      stop.current = null;
      window.clearTimeout(timer.current);
      if (!now) return;
      setCopied(null);
      leads.current = false;
      // Scrolling means that someone goes on with something else.
      const away = (e: globalThis.Event) => !(e.target instanceof Element && e.target.closest("[role=menu]")) && closeMenu();
      window.addEventListener("wheel", away, { capture: true, passive: true });
      window.addEventListener("scroll", away, true);
      stop.current = () => {
        window.removeEventListener("wheel", away, true);
        window.removeEventListener("scroll", away, true);
      };
    },
    onCloseAutoFocus: (e) => leads.current && e.preventDefault(),
  };

  if (!groups.length) return <ContextMenu><ContextMenuTrigger asChild disabled onContextMenu={(e) => e.preventDefault()}>{children}</ContextMenuTrigger></ContextMenu>;
  return (
    <Around.Provider value={button ? { menu, large: button === "large" } : null}>
      <ContextMenu onOpenChange={menu.onOpenChange}>
        <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
        <ContextMenuContent onCloseAutoFocus={menu.onCloseAutoFocus}>{menu.lines(ContextMenuItem as Item, ContextMenuSeparator)}</ContextMenuContent>
      </ContextMenu>
    </Around.Provider>
  );
}

/** The original of something that was uploaded. */
function save(url: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = "";
  a.click();
}

/** The same menu by a button at the end of a row. */
export function FileMenuButton({ name }: { name: string }) {
  const around = useContext(Around);
  if (!around) return null;
  const { menu, large } = around;
  return (
    <DropdownMenu onOpenChange={menu.onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" className={cn("tree-more text-muted-foreground hover:text-foreground", large ? "size-[44px]" : "size-9")} aria-label={`More for ${name}`}><EllipsisIcon className="size-4" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44 rounded-2xl p-1.5" onCloseAutoFocus={menu.onCloseAutoFocus}>{menu.lines(DropdownMenuItem as Item, DropdownMenuSeparator)}</DropdownMenuContent>
    </DropdownMenu>
  );
}
