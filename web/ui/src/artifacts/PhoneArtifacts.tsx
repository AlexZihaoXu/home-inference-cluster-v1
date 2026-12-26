// The artifacts in what covers a phone's screen: the list, which looks like a chat's files there (files/browser/), and one of them as a page over it. On the page of all
// artifacts, that page is the list.

import { Find } from "@/files/browser/Find";
import { FolderPage, Nothing, Part, Said, Waits } from "@/files/browser/Folder";
import { Items } from "@/files/browser/Items";
import { type Item, MANY } from "@/files/browser/model";
import { type Page, Pages } from "@/files/browser/Pages";
import { EntryMenu, FileMenuButton } from "@/files/FileMenu";
import { labelOf } from "@/files/model";
import { lastUsedLabel } from "@/lib/time";
import { useState } from "react";
import { ARTIFACT_MENU, useActs } from "./acts";
import { Empty } from "./ArtifactsPanel";
import { closeArtifacts, openArtifact, openList, useArtifactTrouble } from "./live";
import { found, sourceAfter } from "./model";
import type { Artifact } from "./types";

/** `one`: what is open. `listed`: it was opened from the list, or there is only that. `open`: it isn't closing. */
export function PhoneArtifacts({ list, one, listed, onPage, open }: { list: Artifact[] | null; one: Omit<Page, "key"> | null; listed: boolean; onPage: boolean; open: boolean }) {
  const act = useActs();
  const trouble = useArtifactTrouble();
  const [query, setQuery] = useState<string | null>(null);
  const page: Page[] = one ? [{ ...one, key: "one", full: true }] : [];
  if (onPage) return <Pages over pages={[{ key: "page", label: "Artifacts", node: null, show: closeArtifacts }, ...(open ? page : [])]} />;

  const words = query?.trim() ?? "";
  const rows = (of: readonly Artifact[]) => {
    const by = new Map(of.map((a) => [a.id, a]));
    const items = of.map((a): Item => ({ key: a.id, path: a.name, name: a.title, folder: false, kind: labelOf(a.name), about: `${lastUsedLabel(a.updatedAt)}, ${sourceAfter(a.latest.source)}` }));
    return (
      <Part>
        <Items
          items={items} view="list" words={words || undefined} onOpen={(i) => openArtifact({ id: i.key, n: null }, true)} after={(i) => <FileMenuButton name={i.name} />}
          around={(i, el) => <EntryMenu groups={ARTIFACT_MENU} act={act(by.get(i.key)!)} button="large">{el}</EntryMenu>}
        />
        <Said>{`${of.length.toLocaleString("en-US")} ${of.length === 1 ? "artifact" : "artifacts"}`}</Said>
      </Part>
    );
  };
  const hits = list && words ? found(list, query!) : null;
  const all: Page = {
    key: "list", label: "Artifacts", show: openList,
    node: (
      <FolderPage title="Artifacts" place="artifacts" ready={list !== null} onBack={closeArtifacts} results={hits ? (hits.length ? rows(hits) : <Nothing>Nothing found.</Nothing>) : undefined}>
        {!list ? (trouble ? <Nothing>{trouble}</Nothing> : <Waits />) : list.length ? rows(list) : <Empty />}
      </FolderPage>
    ),
  };
  return (
    <>
      <Pages pages={[...(listed || !one ? [all] : []), ...page]} />
      {((list && list.length > MANY) || query !== null) && <Find label="Search" query={query} onQuery={setQuery} />}
    </>
  );
}
