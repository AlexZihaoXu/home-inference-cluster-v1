// The player itself: a chunk of its own (MediaView.tsx), as most people never open a video here.

import { Audio, AudioPlayer, AudioSkin } from "@videojs/react/audio";
import "@videojs/react/audio/skin.css";
import { Video, VideoPlayer, VideoSkin } from "@videojs/react/video";
import "@videojs/react/video/skin.css";
import { MusicIcon } from "lucide-react";
import { type CSSProperties, type SyntheticEvent, useState } from "react";
import type { Media } from "./model";
import "./player.css";

export default function Player({ src, name, media, onFailed }: { src: string; name: string; media: Media; onFailed: () => void }) {
  if (media === "audio") {
    return (
      <div className="player player-audio">
        <span className="player-sign" aria-hidden><MusicIcon strokeWidth={1.5} /></span>
        <p className="player-name" title={name}>{name}</p>
        <AudioPlayer><AudioSkin><Audio src={src} preload="metadata" onError={onFailed} /></AudioSkin></AudioPlayer>
      </div>
    );
  }
  return <Film src={src} name={name} onFailed={onFailed} />;
}

/** As large as there's room for in the video's own shape, so that nothing black is around it. */
function Film({ src, name, onFailed }: { src: string; name: string; onFailed: () => void }) {
  const [shape, setShape] = useState(16 / 9);
  const read = (e: SyntheticEvent<HTMLVideoElement>) => { const { videoWidth: w, videoHeight: h } = e.currentTarget; if (w && h) setShape(w / h); };
  return (
    <div className="player" style={{ "--shape": shape } as CSSProperties}>
      <div className="player-room">
        <VideoPlayer><VideoSkin aria-label={name}><Video src={src} preload="metadata" playsInline onLoadedMetadata={read} onError={onFailed} /></VideoSkin></VideoPlayer>
      </div>
    </div>
  );
}
