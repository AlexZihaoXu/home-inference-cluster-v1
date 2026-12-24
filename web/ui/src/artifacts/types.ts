// A person's artifacts as the server tells of them (server: artifacts/store.ts; docs/artifacts.md).

export interface ArtifactVersion {
  n: number;
  at: number;
  /** The file's name then: its ending says what this version is. */
  name: string;
  /** What changed, in the words of whoever made it. */
  note: string | null;
  size: number;
  lines: number;
  added?: number;
  removed?: number;
  source: ArtifactSource;
}
/** Where a version came from. Null: that is gone. */
export interface ArtifactSource {
  /** `hand`: the person did it here. */
  kind: "chat" | "session" | "hand" | "key";
  /** The chat it was made in, or by hand from. */
  chat?: { id: string; title: string | null } | null;
  /** By hand: the version that was restored. */
  restored?: number;
  /** `id`: it's on Code's list. */
  session?: { id?: string; computer: string; name: string; folder: string };
  key?: string | null;
}
export interface Artifact {
  id: string;
  title: string;
  /** Its file name: the ending says what it is. */
  name: string;
  version: number;
  createdAt: number;
  updatedAt: number;
  latest: ArtifactVersion;
}
/** What the panel shows: an artifact as it is now (`n: null`), or one of its versions. */
export interface Shown { id: string; n: number | null }
