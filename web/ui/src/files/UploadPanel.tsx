// What the user uploaded, in the panel: what the model sees of it, part by part, and the original to download. Nothing in it
// runs: a page shows as its code.

import { MessageResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { api, type FileInfo, type UploadPart } from "@/lib/api";
import { ArrowLeftIcon, DownloadIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { CodeText, CopyTool, Drawing, Tool, ViewSwitch } from "./FileView";
import { aboutUpload, kindOf, nameOf } from "./model";
import { rowsOf } from "./table";
import "./files.css";

const MAX_ROWS = 500;
const low = (s = "") => s.charAt(0).toLowerCase() + s.slice(1);

export function UploadPanel({ file, compact, onClose }: { file: FileInfo; compact: boolean; onClose: () => void }) {
  const u = file.upload!;
  const [parts, setParts] = useState<UploadPart[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const busy = useRef(false);
  const picture = u.way === "picture";
  const load = useCallback(async (next: UploadPart["next"]) => {
    if (busy.current) return;
    busy.current = true;
    setLoading(true);
    setError(null);
    try {
      const p = await api.uploadPart(u.id, next);
      setParts((list) => (next ? [...list, p] : [p]));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }, [u.id]);
  useEffect(() => {
    if (!picture) void load(null);
  }, [load, picture]);

  const name = nameOf(file.path);
  const last = parts[parts.length - 1];
  // Parts of one long line go on where the one before ended; others begin a new line.
  const text = parts.map((p, i) => (i > 0 && !parts[i - 1]!.next?.position ? "\n" : "") + p.text).join("");
  const whole = !!last && last.next === null;
  const kind = kindOf(file.path);
  const nice = u.way === "text" && (kind === "table" || (whole && (kind === "document" || kind === "drawing")));
  const [code, setCode] = useState(false);
  const save = () => {
    const a = document.createElement("a");
    a.href = `/api/attachments/${u.id}?save`;
    a.download = name;
    a.click();
  };
  const viewSwitch = nice && <ViewSwitch code={code} disabled={false} compact={compact} onCode={setCode} />;
  const shown = parts.length > 1 ? last!.note.replace(/^Lines? [\d,]+ to/, "Lines 1 to") : last?.note;

  return (
    <div className="file-view" data-compact={compact || undefined}>
      <header className="file-head">
        {compact ? <Tool label="Back" big onClick={onClose}><ArrowLeftIcon className="size-5" /></Tool> : viewSwitch}
        <div className="file-name">
          <span className="file-name-title" title={file.path}>{name}</span>
          <span className="file-name-path" title={u.about}>{aboutUpload(file, compact)}</span>
        </div>
        {compact && viewSwitch}
        {!compact && u.way === "text" && <CopyTool text={whole ? text : null} />}
        <Tool label="Download the original" big={compact} onClick={save}><DownloadIcon className={compact ? "size-5" : "size-4"} /></Tool>
        {!compact && <Tool label="Close" onClick={onClose}><XIcon className="size-[18px]" /></Tool>}
      </header>
      <div className="file-body">
        {picture ? <div className="file-scroll upload-view"><div className="upload-picture"><img src={`/api/attachments/${u.id}`} alt={name} /></div></div>
          : error && !parts.length ? (
            <div className="file-note">
              <p>Couldn&apos;t load this file: {error}</p>
              <Button variant="outline" className="h-9 rounded-full px-4" onClick={() => void load(null)}>Try again</Button>
            </div>
          ) : !last ? <div className="file-wait"><span className="pending-dot" aria-label="Loading" /></div>
          : nice && !code && kind === "drawing" ? <Drawing text={text} name={name} />
          : (
            <div className="thin-scroll file-scroll">
              <div className="upload-view">
                {nice && !code && kind === "document" ? <div className="file-doc text-content"><MessageResponse>{text}</MessageResponse></div>
                  : nice && !code ? <Table text={text} separator={/\.tsv$/i.test(name) ? "\t" : undefined} whole={whole} />
                  : <div className="upload-code"><CodeText path={u.way === "binary" ? "bytes.txt" : file.path} text={text} /></div>}
                <div className="upload-more">
                  {last.next && <Button variant="outline" className="h-9 rounded-full px-4 text-foreground" disabled={loading} onClick={() => void load(last.next)}>Show more</Button>}
                  {error && <p>{error}</p>}
                  <p>
                    {u.way === "binary" ? `This isn't text. The model sees its kind and size, and bytes or readable words in it when it looks. Shown: ${low(shown)}.`
                      : whole && parts.length === 1 ? "This is what the model sees." : `The model can read and search all of it. Shown: ${low(shown)}.`}
                    {u.how && ` ${u.how}.`}
                  </p>
                </div>
              </div>
            </div>
          )}
      </div>
    </div>
  );
}

function Table({ text, separator, whole }: { text: string; separator?: string; whole: boolean }) {
  const all = rowsOf(text, separator, MAX_ROWS + 1);
  const rows = whole || all.length > MAX_ROWS ? all : all.slice(0, -1); // the last one may be cut
  const [head, ...body] = rows;
  if (!head) return null;
  return (
    <>
      <table className="upload-table">
        <thead><tr>{head.map((c, i) => <th key={i} title={c}>{c}</th>)}</tr></thead>
        <tbody>{body.slice(0, MAX_ROWS).map((r, i) => <tr key={i}>{head.map((_, k) => <td key={k} title={r[k]}>{r[k] ?? ""}</td>)}</tr>)}</tbody>
      </table>
      {all.length > MAX_ROWS && <p className="upload-more !pt-4 !pb-0">The table shows its first {MAX_ROWS} rows; the text has them all.</p>}
    </>
  );
}
