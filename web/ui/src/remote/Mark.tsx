import type { Tone } from "./words";
import "./remote.css";

/** The dot beside a state. The words say the same. */
export const Mark = ({ tone }: { tone: Tone }) => <span className="remote-mark" data-tone={tone} aria-hidden />;
