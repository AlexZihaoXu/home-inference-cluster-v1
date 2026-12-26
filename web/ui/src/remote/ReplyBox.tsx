// The box for a message to pi, in the look of the chat's (Composer.tsx). It sends while pi works, too.

import { DropHint, ImageTile } from "@/components/Attached";
import { writes } from "@/components/Composer";
import { ImagePreview } from "@/components/ImagePreview";
import { FileChip } from "@/files/FileChip";
import { FileMenu } from "@/files/FileMenu";
import { pastedFiles, useFileDrop } from "@/lib/file-drop";
import { maybeImage, prepareImage } from "@/lib/images";
import { cn } from "@/lib/utils";
import { typeToFocus } from "@/lib/type-to-focus";
import { useStable } from "@/lib/use-stable";
import { useApp } from "@/state";
import { ArrowUpIcon, PlusIcon, SquareIcon } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CommandMenu, optionId } from "./CommandMenu";
import { type Choice, choicesFor, commandOf, refusesFiles } from "./commands";
import { changeFiles, draftOf, saveDraft, useDraftFiles } from "./drafts";
import { forget } from "./pictures";
import type { Attached } from "./session";
import type { Command } from "./types";

const MOST_PX = 240;
/** The server takes this many characters. */
export const MOST = 64_000;
/** The files of one message, and what they have together: as the server takes them (remote/limits.ts there). */
const MAX_FILES = 20;
const MAX_BYTES = 30 * 1024 * 1024;

export function ReplyBox({ id, where, working, off, commands, files: takes, onSend, onStop }: {
  id: string;
  where: string;
  working: boolean;
  /** Nothing can be sent just now. */
  off: boolean;
  /** Slash commands; null: pi's package doesn't take any. */
  commands: Command[] | null;
  /** Whether it takes files. */
  files: boolean;
  /** Rejects if it should stay in the box. */
  onSend: (text: string, files: readonly Attached[]) => Promise<void>;
  onStop: () => Promise<unknown>;
}) {
  const [text, setText] = useState(() => draftOf(id));
  const { notify } = useApp();
  const [stopping, setStopping] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const touch = matchMedia("(hover: none)").matches;

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MOST_PX)}px`;
  }, [text]);
  useEffect(() => saveDraft(id, text), [id, text]);
  useEffect(() => {
    if (!touch) area.current?.focus({ preventScroll: true });
  }, [touch]);
  useEffect(() => typeToFocus(() => area.current), []);
  useEffect(() => {
    if (!working) setStopping(false);
  }, [working]);

  const over = text.trim().length - MOST;
  const files = useDraftFiles(id);
  const waits = files.some((f) => !f.file);
  const pictures = files.filter((f) => f.picture !== undefined);
  const [preview, setPreview] = useState<number | null>(null);
  /** Someone wanted to add files, and the package is too old for them. */
  const [asked, setAsked] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const can = !off && (text.trim() !== "" || files.length > 0) && over <= 0 && !waits;

  const add = useStable((list: File[]) => {
    if (!takes) return setAsked(true);
    let room = MAX_FILES - files.length;
    let bytes = files.reduce((n, f) => n + f.size, 0);
    for (const f of list) {
      if (room-- <= 0) return notify(`At most ${MAX_FILES} files per message.`);
      if (!f.size) {
        notify(`${f.name} is empty, or a folder.`);
        continue;
      }
      if ((bytes += f.size) > MAX_BYTES) return notify(`The files of a message can have ${MAX_BYTES / 1024 / 1024} MB together.`);
      const key = Math.random().toString(36).slice(2);
      const image = maybeImage(f);
      changeFiles(id, (now) => [...now, { key, name: f.name, size: f.size, file: image ? null : f, ...(image ? { picture: "" } : {}) }]);
      if (!image) continue;
      const change = (to: (was: Attached) => Attached) => changeFiles(id, (now) => now.map((x) => (x.key === key ? to(x) : x)));
      // What this browser can't read as an image goes along as a file.
      prepareImage(f).then(
        (ready) => change((x) => ({ ...x, name: ready.name, size: ready.size, file: ready, picture: URL.createObjectURL(ready) })),
        () => change((x) => ({ ...x, file: f, picture: undefined })),
      );
    }
  });
  const remove = (f: Attached) => {
    forget([f]);
    changeFiles(id, (now) => now.filter((x) => x.key !== f.key));
  };
  const dragged = useFileDrop(area, add);
  const give = (what: string) => {
    if (files.length && refusesFiles(what, commands)) return notify("Files can't go along with this command. Send them with a message.");
    setText("");
    changeFiles(id, () => []);
    area.current?.focus({ preventScroll: true });
    onSend(what, files).catch(() => {
      setText((now) => now || what);
      changeFiles(id, (now) => (now.length ? now : files));
    });
  };
  const send = () => {
    if (!can) return;
    const what = text.trim();
    // What has to come after it is chosen or written first.
    if (commandOf(what, commands)?.needs && !/\s/.test(what)) return setText(`${what} `);
    give(what);
  };

  const menu = useId();
  const [focused, setFocused] = useState(false);
  /** The text for which Escape closed the menu. */
  const [closed, setClosed] = useState<string | null>(null);
  const choices = useMemo(() => choicesFor(text, commands), [text, commands]);
  const [active, setActive] = useState(0);
  useLayoutEffect(() => setActive(Math.max(0, /\s$/.test(text) ? choices.findIndex((c) => c.now) : 0)), [text, choices]);
  const suggests = focused && !off && closed !== text && choices.length > 0;
  const at = Math.min(active, choices.length - 1);
  const pick = (c: Choice) => {
    if (c.whole) return give(c.text);
    setText(c.text);
    area.current?.focus({ preventScroll: true });
  };
  /** Whether the menu took the key. */
  const inMenu = (key: string): boolean => {
    const c = choices[at];
    if (!suggests || !c) return false;
    if (key === "ArrowDown" || key === "ArrowUp") setActive((at + (key === "ArrowDown" ? 1 : choices.length - 1)) % choices.length);
    else if (key === "Enter") pick(c);
    else if (key === "Tab") setText(c.takes && c.whole ? `${c.text} ` : c.text);
    else if (key === "Escape") setClosed(text);
    else return false;
    return true;
  };
  const stop = () => {
    setStopping(true);
    onStop().catch(() => setStopping(false));
  };
  const box = (
    // On a phone the text has the first line for itself, and the buttons are below it, as in the chat.
    <div className="flex items-end gap-1.5 p-2 max-md:flex-wrap max-md:gap-2 max-md:p-2.5" onClick={(e) => touch && writes(e, area.current)}>
      <button type="button" onClick={() => (takes ? picker.current?.click() : setAsked(true))} aria-label="Add files" className="flex size-9 shrink-0 items-center justify-center rounded-full text-foreground/80 hover:bg-muted max-md:mr-auto max-md:bg-muted max-md:text-foreground">
        <PlusIcon className="size-5" strokeWidth={1.75} />
      </button>
      <textarea
        ref={area}
        value={text}
        rows={1}
        aria-label="Message"
        placeholder={working ? "pi reads it after this step" : where.length > 18 ? "Message pi" : `Message pi on ${where}`}
        aria-autocomplete="list"
        aria-controls={suggests ? menu : undefined}
        aria-activedescendant={suggests ? optionId(menu, at) : undefined}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => {
          setText(e.target.value);
          setClosed(null);
        }}
        onPaste={(e) => {
          const pasted = pastedFiles(e.clipboardData, takes && files.length < MAX_FILES);
          if (!pasted.length) return;
          e.preventDefault();
          add(pasted);
        }}
        onKeyDown={(e) => {
          if (!e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !e.nativeEvent.isComposing && inMenu(e.key)) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          if (e.key === "Enter" && !e.shiftKey && !touch && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
        className="thin-scroll block min-h-9 min-w-0 flex-1 resize-none bg-transparent px-1 py-1.5 text-16 leading-6 outline-none placeholder:text-muted-foreground max-md:order-first max-md:basis-full max-md:pt-1 max-md:pr-1.5 md:text-15"
      />
      {working && (
        <button
          type="button"
          onClick={stop}
          disabled={stopping || off}
          aria-label="Stop"
          title="Stop what pi is doing"
          className="remote-in flex size-9 shrink-0 items-center justify-center rounded-full bg-foreground text-background transition-opacity hover:opacity-85 disabled:opacity-40 max-md:bg-muted max-md:text-foreground"
        >
          <SquareIcon className="size-3.5 fill-current" />
        </button>
      )}
      <button
        type="button"
        onClick={send}
        disabled={!can}
        aria-label="Send"
        className={cn("flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-icon transition-opacity hover:opacity-90", !can && "bg-disabled text-disabled-foreground hover:opacity-100")}
      >
        <ArrowUpIcon className="size-[18px]" strokeWidth={2.25} />
      </button>
    </div>
  );
  return (
    <div className="relative">
      {suggests && <CommandMenu id={menu} choices={choices} active={at} onActive={setActive} onPick={pick} />}
      {dragged && <DropHint main={area.current?.closest("main") ?? null} />}
      <div className={cn("remote-in rounded-[28px] border bg-card shadow-[0_2px_12px_rgba(0,0,0,0.05)] transition-colors", dragged && "border-primary")}>
        <input
          ref={picker} type="file" multiple hidden
          onChange={(e) => {
            add(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        {files.length > 0 && (
          <div className="flex flex-wrap gap-2 px-3 pt-3 max-md:px-2.5 max-md:pt-2.5">
            <ImagePreview images={pictures.map((f) => ({ src: f.picture!, alt: "Image to send" }))} at={preview} onAt={setPreview} />
            {files.map((f) => (
              <FileMenu key={f.key} about={{ kind: "waiting", failed: false }} onRemove={() => remove(f)}>
                {f.picture === undefined
                  ? <FileChip path={f.name} size={f.size} onRemove={() => remove(f)} />
                  : <ImageTile src={f.picture} waits={!f.file} onShow={() => setPreview(pictures.indexOf(f))} onRemove={() => remove(f)} />}
              </FileMenu>
            ))}
          </div>
        )}
        {box}
      </div>
      {asked && !takes && <p role="status" className="remote-in px-2 pt-2 text-13 leading-5 text-pretty text-muted-foreground">To send images and other files from here, update HIC on {where}: run the command in Settings &gt; API keys there again, then type /reload in pi.</p>}
      {commands === null && text.startsWith("/") && <p className="remote-late px-2 pt-2 text-13 leading-5 text-pretty text-muted-foreground">To use pi's commands from here, update HIC on {where}: run the command in Settings &gt; API keys there again, then type /reload in pi.</p>}
      <TooLong by={over} />
    </div>
  );
}

export const TooLong = ({ by }: { by: number }) => by > 0 && <p role="alert" className="px-2 pt-2 text-13 leading-5 text-destructive">Too long by {by.toLocaleString("en-US")} {by === 1 ? "character" : "characters"}. A message can have {MOST.toLocaleString("en-US")}.</p>;
