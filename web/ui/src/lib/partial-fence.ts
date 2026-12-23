// While streaming, a code fence arrives a backtick at a time; until all three are in, the last line
// shows as a stray "`" or "``". Hide that line until it becomes a fence (or something else).
export function hidePartialFence(text: string) {
  const line = /(?:^|\n)( {0,3}(?:`{1,2}|~{1,2}))$/.exec(text.slice(-6))?.[1];
  return line ? text.slice(0, -line.length) : text;
}
