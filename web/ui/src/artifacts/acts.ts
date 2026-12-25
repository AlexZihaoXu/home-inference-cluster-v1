// The menu of an artifact in a list, the same in the panel and on the page.

import type { Act } from "@/files/FileMenu";
import { LABELS, type Entry } from "@/files/menu";
import { loadOnce, saveFile } from "@/files/text";
import { copyTextLater } from "@/lib/clipboard";
import { useApp } from "@/state";
import { artifacts } from "./calls";
import { openArtifact, startDoing } from "./live";
import type { Artifact } from "./types";

const ENTRIES = (["open", "download", "copy-text", "share", "rename"] as const).map((entry: Entry) => ({ entry, label: LABELS[entry] }));
export const ARTIFACT_MENU = [ENTRIES, [{ entry: "delete" as const, label: LABELS.delete }]];
const textOf = (a: Artifact) => loadOnce(`${a.id}@${a.version}`, () => artifacts.text(a.id, a.version));

export function useActs(): (a: Artifact) => Act {
  const { notify } = useApp();
  return (a) => (entry, copy, leads) => {
    switch (entry) {
      case "open": return openArtifact({ id: a.id, n: null }, true);
      case "download": return void textOf(a).then((text) => saveFile(a.name, text), (err: Error) => notify(err.message));
      case "copy-text": return copy(copyTextLater(textOf(a)));
      case "rename": case "delete": case "share":
        leads();
        return startDoing({ what: entry, artifact: a });
    }
  };
}
