// The cards of what a reply published, under its files. Like a file's card; it opens that version in the panel.

import { Changes } from "@/files/Changes";
import { FileTile } from "@/files/FileIcon";
import "@/files/files.css";
import { cn } from "@/lib/utils";
import { useState } from "react";
import { closeArtifacts, isShown, openArtifact, usePanel } from "./live";
import type { PublishedCard } from "./model";

export function ArtifactCards({ cards, live }: { cards: readonly PublishedCard[]; /** The reply is being written, or just was: new cards fade in. */ live: boolean }) {
  if (!cards.length) return null;
  return <div className="not-prose file-cards">{cards.map((c) => <Card key={c.id} card={c} live={live} />)}</div>;
}

function Card({ card, live }: { card: PublishedCard; live: boolean }) {
  const [appears] = useState(live);
  const open = isShown(usePanel(), card.id, card.n);
  const toggle = () => (open ? closeArtifacts() : openArtifact({ id: card.id, n: card.n }));
  return (
    <div className={cn("file-card", appears && "file-in")} data-open={open || undefined}>
      <button type="button" className="file-card-button" aria-pressed={open} aria-label={open ? `Close ${card.title}` : `Open ${card.title}`} onClick={toggle} />
      <FileTile path={card.name} />
      <span className="file-card-text">
        <span className="file-card-title" title={card.name}>{card.title}</span>
        <span className="file-card-line">{card.created && card.n === 1 ? "New artifact" : `Artifact, version ${card.n}`}<Changes added={card.added} removed={card.removed} /></span>
      </span>
    </div>
  );
}
