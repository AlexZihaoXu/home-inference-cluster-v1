// All artifacts on a page of their own. One that is opened shows beside the list, or over it on a phone (ArtifactsPanel.tsx).

import { Input } from "@/components/ui/input";
import { FileTile } from "@/files/FileIcon";
import { EntryMenu, FileMenuButton } from "@/files/FileMenu";
import "@/files/files.css";
import { labelOf } from "@/files/model";
import { useIsMobile } from "@/hooks/use-mobile";
import { lastUsedLabel, separatorLabel } from "@/lib/time";
import { SearchIcon } from "lucide-react";
import { useState } from "react";
import { ARTIFACT_MENU, useActs } from "./acts";
import "./artifacts.css";
import { Empty } from "./ArtifactsPanel";
import { openArtifact, useArtifacts, useArtifactTrouble, usePanel } from "./live";
import { found, sourceText } from "./model";

export function ArtifactsPage() {
  const list = useArtifacts(true);
  const trouble = useArtifactTrouble();
  const panel = usePanel();
  const act = useActs();
  const mobile = useIsMobile();
  const [query, setQuery] = useState("");
  const rows = list && found(list, query);
  return (
    <div className="thin-scroll artifact-page">
      <div className="artifact-page-in">
        <h1>Artifacts</h1>
        {!list ? (trouble ? <p className="file-note text-muted-foreground">{trouble}</p> : <div className="file-wait"><span className="pending-dot" aria-label="Loading" /></div>)
          : !list.length ? <Empty />
          : (
            <>
              <label className="artifact-search">
                <SearchIcon className="size-4" aria-hidden />
                <Input className="h-10 rounded-xl pl-9" value={query} maxLength={200} placeholder="Search" aria-label="Search artifacts" onChange={(e) => setQuery(e.target.value)} />
              </label>
              {rows!.length ? (
                <ul>
                  {rows!.map((a) => (
                    <EntryMenu key={a.id} groups={ARTIFACT_MENU} act={act(a)} button={mobile ? "large" : "small"}>
                      <li className="tree-row" data-on={(panel.open && panel.shown?.id === a.id) || undefined}>
                        <button type="button" className="tree-button" title={a.name} aria-current={panel.open && panel.shown?.id === a.id ? "true" : undefined} onClick={() => openArtifact({ id: a.id, n: null })}>
                          <FileTile path={a.name} />
                          <span className="min-w-0 flex-1">
                            <span className="tree-name">{a.title}</span>
                            <span className="tree-line">{sourceText(a.latest.source)}</span>
                          </span>
                          <span className="artifact-when" title={separatorLabel(a.updatedAt)}>
                            <span>{lastUsedLabel(a.updatedAt)}</span>
                            <span>{labelOf(a.name)}{a.version > 1 && `, version ${a.version}`}</span>
                          </span>
                        </button>
                        <FileMenuButton name={a.title} />
                      </li>
                    </EntryMenu>
                  ))}
                </ul>
              ) : <p className="file-note text-muted-foreground">Nothing found.</p>}
            </>
          )}
      </div>
    </div>
  );
}
