// What the user uploaded, or a file made with Python, in the panel: what the model sees of it, part by part, and the original
// to download. Nothing in it runs: a page shows as its code.

import { MessageResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { api, type FileInfo, type UploadPart, type UploadView } from "@/lib/api";
import { sharpen } from "@/lib/tiny";
import { cn } from "@/lib/utils";
import { ArrowLeftIcon, DownloadIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CodeText, CopyTool, Drawing, type FileViewProps, Fits, OldBar, ToList, Tool, VersionMenu, ViewSwitch } from "./FileView";
import { MediaView } from "./MediaView";
import { aboutUpload, kindOf, nameOf, playsAs } from "./model";
import { saveFrom } from "./text";
import { columnsOf, hasHeading, narrowHex, numberColumns, rowsOf } from "./table";
import "./files.css";

const MAX_ROWS = 500;
const low = (s = "") => s.charAt(0).toLowerCase() + s.slice(1);

/** How it's shown besides its plain text. */
type Nice = "table" | "document" | "drawing" | "looks" | "sheet" | null;

/** `file`: as it is in the version that `target` names (atVersion). */
export function UploadPanel({ file, target, compact, busy, onTarget, onRestore, onClose, onList }: { file: FileInfo } & Pick<FileViewProps, "target" | "compact" | "busy" | "onTarget" | "onRestore" | "onClose" | "onList">) {
  const { path } = target;
  const id = target.id ?? file.id;
  const at = file.history.findIndex((h) => h.id === id) + 1;
  const versions = file.versions && file.history.length > 1;
  const u = file.upload!;
  const [parts, setParts] = useState<UploadPart[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sheet, setSheet] = useState(1);
  const [code, setCode] = useState(false);
  const asked = useRef(0);
  const plays = playsAs(path, u);
  const picture = u.way === "picture" || plays === "picture";
  const start = u.unit === "sheet" ? sheet : 0;
  const load = useCallback(async (next: UploadPart["next"], more: boolean) => {
    const n = ++asked.current;
    setLoading(true);
    setError(null);
    try {
      const p = await api.uploadPart(u.id, next);
      if (n === asked.current) setParts((list) => (more ? [...list, p] : [p]));
    } catch (err) {
      if (n === asked.current) setError((err as Error).message);
    } finally {
      if (n === asked.current) setLoading(false);
    }
  }, [u.id]);
  const again = useCallback(() => void load(start ? { part: start } : null, false), [load, start]);
  useEffect(() => {
    if (!picture && !plays) again();
  }, [again, picture, plays]);

  const name = nameOf(file.path);
  const last = parts[parts.length - 1];
  const whole = !!last && last.next === null;
  const kind = kindOf(file.path);
  const nice: Nice = u.way === "document" ? (u.unit === "sheet" ? "sheet" : u.looks && u.looks.kind !== "picture" ? "looks" : u.unit === "document" || u.unit === "chapter" ? "document" : null)
    : u.way !== "text" ? null : kind === "table" ? "table" : whole && kind === "document" ? "document" : whole && kind === "drawing" ? "drawing" : null;
  // Parts of one long line go on where the one before ended, rows of a sheet under the same letters; others begin a new line.
  const text = parts.map((p, i) => (i > 0 && !parts[i - 1]!.next?.position ? "\n" : "") + (i > 0 && u.unit === "sheet" ? p.text.slice(p.text.indexOf("\n") + 1) : p.text)).join("");
  const save = () => saveFrom(`/api/attachments/${u.id}?save`, name);
  const viewSwitch = nice && nice !== "sheet" && <ViewSwitch code={code} disabled={false} compact={compact} onCode={setCode} />;
  const shown = parts.length > 1 ? last!.note.replace(/([Ll]ine|[Pp]age|[Rr]ow|[Ss]lide|[Cc]hapter)s? [\d,]+(?: to)? /, (_, w: string) => `${w}s 1 to `).replace(/ to of /, " to ") : last?.note;
  const showing = code ? null : nice;

  return (
    <div className="file-view" data-compact={compact || undefined}>
      <header className="file-head">
        {compact ? <Tool label="Back" big onClick={onClose}><ArrowLeftIcon className="size-5" /></Tool> : <><ToList onList={onList} />{viewSwitch}</>}
        <div className="file-name">
          <span className="file-name-title" title={file.path}>{name}</span>
          {versions && <VersionMenu file={file} at={at} compact={compact} onPick={(v) => onTarget({ path, id: v === file.id ? null : v })} />}
          {!compact ? <Fits title={u.about}>{aboutUpload(file)}</Fits> : !versions && <span className="file-name-line truncate">{aboutUpload(file)}</span>}
        </div>
        {compact && viewSwitch}
        {!compact && u.way === "text" && <CopyTool text={whole ? text : null} />}
        <Tool label={path.startsWith("uploads/") ? "Download the original" : "Download"} big={compact} onClick={save}><DownloadIcon className={compact ? "size-5" : "size-4"} /></Tool>
        {!compact && <Tool label="Close" onClick={onClose}><XIcon className="size-[18px]" /></Tool>}
      </header>
      {(file.deleted || (versions && id !== file.id)) && (
        <OldBar file={file} at={at} deleted={file.deleted} busy={busy} onLatest={() => onTarget({ path, id: null })}
          onRestore={async () => { if (await onRestore(path, id)) onTarget({ path, id: null }); }} />
      )}
      {u.sheets && u.sheets.length > 1 && <Sheets names={u.sheets} at={sheet} onPick={(n) => { setParts([]); setSheet(n); }} />}
      <div className="file-body">
        {picture ? <div className="file-drawing !bg-transparent"><img src={`/api/attachments/${u.id}${plays ? "?show" : ""}`} alt={name} onLoad={(e) => sharpen(e.currentTarget, null)} /></div>
          : plays === "video" || plays === "audio" ? <MediaView key={u.id} src={`/api/attachments/${u.id}?show`} name={name} media={plays} onSave={save} />
          : showing === "looks" ? <Looks u={u} name={name} />
          : error && !parts.length ? (
            <div className="file-note">
              <p>Couldn&apos;t load this file: {error}</p>
              <Button variant="outline" className="h-9 rounded-full px-4" onClick={again}>Try again</Button>
            </div>
          ) : !last ? <div className="file-wait"><span className="pending-dot" aria-label="Loading" /></div>
          : showing === "drawing" ? <Drawing text={text} name={name} />
          : (
            <div className="thin-scroll file-scroll">
              <div className="upload-view">
                {showing === "document" ? <div className="file-doc text-content"><MessageResponse>{text}</MessageResponse></div>
                  : showing === "sheet" ? <Cells text={text} />
                  : showing === "table" ? <Table text={text} separator={/\.tsv$/i.test(name) ? "\t" : undefined} whole={whole} />
                  : u.way === "binary" ? <Hex text={text} />
                  : <div className="upload-code"><CodeText path={u.way === "text" ? file.path : "text.txt"} text={text} /></div>}
                <div className="upload-more">
                  {(showing === "table" || showing === "sheet") && text.split("\n", MAX_ROWS + 2).length > MAX_ROWS + 1 && <p>The table shows its first {MAX_ROWS} rows. The text has them all.</p>}
                  {last.next && <Button variant="outline" className="h-9 rounded-full px-4 text-foreground" disabled={loading} onClick={() => void load(last.next, true)}>Show more</Button>}
                  {error && <p>{error}</p>}
                  <p>
                    {u.way === "binary" ? `${u.problem ?? "This isn't text."} The model sees its kind and size, and bytes or readable words in it when it looks. Shown: ${low(shown)}.`
                      : whole && parts.length === 1 && !(u.sheets && u.sheets.length > 1) ? "This is what the model sees." : `The model can read and search all of it. Shown: ${low(shown)}.`}
                    <Hints u={u} />
                  </p>
                </div>
              </div>
            </div>
          )}
      </div>
    </div>
  );
}

/** What read it and what was left out, for those who want to know. */
const Hints = ({ u }: { u: UploadView }) => <>{[u.how && `${u.how}.`, ...(u.notes ?? [])].filter(Boolean).map((s) => ` ${s}`).join("")}</>;

function Sheets({ names, at, onPick }: { names: string[]; at: number; onPick: (n: number) => void }) {
  return (
    <div className="upload-sheets thin-scroll" role="group" aria-label="Sheets">
      {names.map((s, i) => <button key={s} type="button" aria-pressed={at === i + 1} onClick={() => at !== i + 1 && onPick(i + 1)}>{s}</button>)}
    </div>
  );
}

/** Pages as they look: the pictures that the model gets, too. Each is made when it comes into sight. */
function Looks({ u, name }: { u: UploadView; name: string }) {
  const { kind, count } = u.looks!;
  return (
    <div className="thin-scroll file-scroll upload-looks">
      <div>
        {Array.from({ length: count }, (_, i) => <LookAt key={i} id={u.id} n={i + 1} label={`${kind === "slide" ? "Slide" : "Page"} ${i + 1} of ${name}`} wide={kind === "slide"} />)}
        <p className="upload-more">The model gets these pictures when it looks at the {kind}s, and their text when it reads.<Hints u={u} /></p>
      </div>
    </div>
  );
}

function LookAt({ id, n, label, wide }: { id: string; n: number; label: string; wide: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [there, setThere] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || src || error) return;
    let timer = 0;
    // Not for pages that only fly by. Several changes can come at once: the last one counts.
    const seen = new IntersectionObserver((all) => {
      window.clearTimeout(timer);
      if (all.at(-1)?.isIntersecting) timer = window.setTimeout(() => api.uploadLook(id, n).then((r) => setSrc(r.url), (err: Error) => setError(err.message)), 150);
    }, { rootMargin: "300px" });
    seen.observe(el);
    return () => {
      window.clearTimeout(timer);
      seen.disconnect();
    };
  }, [id, n, src, error]);
  return (
    <div ref={ref} className="upload-look" data-wide={wide || undefined} data-there={there || undefined}>
      {src ? <img src={src} alt={label} onLoad={() => setThere(true)} /> : <span>{error ?? n}</span>}
    </div>
  );
}

/** Longer cells are cut here; the whole text is in the tooltip and under Code. */
const CELL = 200;

/** Set like a table in an answer (.markdown table), with numbers to the right, and a heading that stays in sight. */
function Grid({ heading, rows, places }: { heading: string[] | null; rows: string[][]; /** The first column and the heading only say where a cell is. */ places?: boolean }) {
  const right = numberColumns(rows);
  const width = Math.max(columnsOf(rows), heading?.length ?? 0);
  const cell = (c: string, k: number) => ({ className: cn(c.length <= 20 && "cell-nowrap", right[k] && "cell-num"), title: c.length > CELL ? c.slice(0, 2000) : undefined });
  const columns = Array.from({ length: width }, (_, k) => k);
  return (
    <div className="markdown upload-table" data-places={places || undefined}>
      <table>
        {heading && <thead><tr>{columns.map((k) => <th key={k} {...cell(heading[k] ?? "", k)}>{heading[k]}</th>)}</tr></thead>}
        <tbody>{rows.map((r, i) => <tr key={i}>{columns.map((k) => { const c = r[k] ?? ""; return <td key={k} {...cell(c, k)}>{c.length > CELL ? `${c.slice(0, CELL)}…` : c}</td>; })}</tr>)}</tbody>
      </table>
    </div>
  );
}

function Cells({ text }: { text: string }) {
  const [head, ...rows] = text.split("\n").slice(0, MAX_ROWS + 1).map((l) => l.split("\t"));
  if (!head || head.length < 2) return <p className="upload-more upload-empty">This sheet is empty.</p>;
  return <Grid heading={head} rows={rows} places />;
}

function Table({ text, separator, whole }: { text: string; separator?: string; whole: boolean }) {
  const all = rowsOf(text, separator, MAX_ROWS + 1);
  const rows = whole || all.length > MAX_ROWS ? all : all.slice(0, -1); // the last one may be cut
  const named = hasHeading(rows);
  if (!rows.length) return null;
  return <Grid heading={named ? rows[0]! : null} rows={rows.slice(named ? 1 : 0, MAX_ROWS)} />;
}

/** Bytes as hex and text: 16 in a row, or 8 where there is less room, so that nothing has to scroll sideways. */
function Hex({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const look = () => setNarrow(el.clientWidth < HEX_WIDTH);
    look();
    const size = new ResizeObserver(look);
    size.observe(el);
    return () => size.disconnect();
  }, []);
  return <div ref={ref} className="upload-code"><CodeText path="bytes.txt" text={narrow ? narrowHex(text) : text} /></div>;
}
/** 77 letters of 13 px with the padding of .file-plain. */
const HEX_WIDTH = 660;
