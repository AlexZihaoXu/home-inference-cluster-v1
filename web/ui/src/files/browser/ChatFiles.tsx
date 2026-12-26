// The files of a chat on a phone: each folder is a page, and so is a file that is opened. On the first page the person's uploads and what the model made are parts of their own.

import type { FileInfo } from "@/lib/api";
import { useMemo, useState } from "react";
import { useFileActions } from "../FileActions";
import type { FilesApi } from "../FileCards";
import { FileMenu, FileMenuButton } from "../FileMenu";
import { nameOf } from "../model";
import { UPLOADS } from "../tree";
import "../files.css";
import { Find } from "./Find";
import { FolderPage, Nothing, Part, Said, ViewMenu } from "./Folder";
import { Items } from "./Items";
import { useLook } from "./look";
import { type By, chatFound, chatItems, count, filesIn, type Item, MANY, sorted, wayTo } from "./model";
import { type Page, Pages } from "./Pages";

const KNOWN: readonly By[] = ["name", "kind", "date", "size"];
/** In which folder one was, by chat, while the app is open. */
const places = new Map<string, string>();

interface ChatFilesProps {
  chatId: string;
  api: FilesApi;
  folders: readonly string[];
  /** A reply is being written, and nothing can be changed now. */
  busy: boolean;
  /** The folders are there. Else the file was opened from the chat, and there is nothing below it. */
  listed: boolean;
  /** The file that is open. */
  file: Omit<Page, "key"> | null;
  /** Closes the file. */
  onList: () => void;
  onClose: () => void;
}
export function ChatFiles({ chatId, api, folders, busy, listed, file, onList, onClose }: ChatFilesProps) {
  const [at, setAt] = useState(() => places.get(chatId) ?? "");
  const [query, setQuery] = useState<string | null>(null);
  const look = useLook();
  const start = useFileActions()!.start;
  const files = useMemo(() => api.files.filter((f) => !f.deleted), [api.files]);
  const words = query?.trim() ?? "";
  const way = ["", ...wayTo(files, folders, at)];
  const here = way.at(-1)!;
  const go = (folder: string) => {
    places.set(chatId, folder);
    setAt(folder);
    onList();
    if (folder !== here) setQuery(null);
  };
  const open = (i: Item) => (i.folder ? go(i.path) : api.toggle({ path: i.path, id: null }));
  const by = useMemo(() => new Map<string, FileInfo>(files.map((f) => [f.path, f])), [files]);
  const list = (items: readonly Item[], found = false) => (
    <Items
      items={items} view={found ? "list" : look.view} words={found ? words : undefined} onOpen={open} after={(i) => <FileMenuButton name={i.name} />}
      around={(i, el) => <FileMenu about={i.folder ? { kind: "folder", path: i.path, name: i.name, files: filesIn(files, i.path) } : { kind: "file", file: by.get(i.path)! }} open={false} onOpen={() => open(i)} button="large">{el}</FileMenu>}
    />
  );
  const inside = (folder: string) => {
    const parts = (folder ? [{ title: "", folder }] : [{ title: "Uploads", folder: UPLOADS }, { title: "Made in this chat", folder: "" }])
      .map((p) => ({ title: p.title, items: sorted(chatItems(files, folders, p.folder), look, KNOWN) })).filter((p) => p.items.length);
    if (!parts.length) return <Nothing>{folder ? "Empty folder" : "No files in this chat."}</Nothing>;
    return (
      <>
        {parts.map((p) => <Part key={p.title} title={parts.length > 1 ? p.title : undefined}>{list(p.items)}</Part>)}
        <Said>{count(parts.reduce((n, p) => n + p.items.length, 0))}</Said>
      </>
    );
  };
  const found = words ? chatFound(files, folders, words) : [];
  const titleOf = (folder: string) => (folder ? nameOf(folder) : "Files");
  const pages: Page[] = way.map((folder, i) => ({
    key: `/${folder}`, label: titleOf(folder), show: () => go(folder),
    node: (
      <FolderPage
        title={titleOf(folder)} above={way.slice(0, i).reverse().map((f) => ({ name: titleOf(f), show: () => go(f) }))} place={`${chatId}\n${folder}`} ready
        onBack={() => (i ? go(way[i - 1]!) : onClose())} menu={<ViewMenu can={KNOWN} folder={{ off: busy, make: () => start({ what: "folder", in: folder }) }} />}
        results={i === way.length - 1 && words ? (found.length ? <><Part>{list(found, true)}</Part><Said>{count(found.length)}</Said></> : <Nothing>Nothing found.</Nothing>) : undefined}
      >
        {inside(folder)}
      </FolderPage>
    ),
  }));
  return (
    <>
      <Pages pages={[...(listed || !file ? pages : []), ...(file ? [{ ...file, key: "file", full: true }] : [])]} />
      {(files.length > MANY || query !== null) && <Find label="Search" query={query} onQuery={setQuery} onEnter={() => found[0] && found.length === 1 && open(found[0])} />}
    </>
  );
}
