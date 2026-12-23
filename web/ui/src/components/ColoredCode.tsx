import { codePlugin } from "@/lib/code-plugin";
import { useEffect, useState, type CSSProperties } from "react";

type Highlight = Parameters<typeof codePlugin.highlight>[0];
type Rows = NonNullable<ReturnType<typeof codePlugin.highlight>>["tokens"];

/** A short piece of code of ours in its colors, for inside a <pre>. Until the highlighter is there it's plain, in the same place. */
export function ColoredCode({ text, language }: { text: string; language: string }) {
  const [done, setDone] = useState<{ of: string; rows: Rows } | null>(null);
  const of = `${language}\n${text}`;
  useEffect(() => {
    let live = true;
    const got = (r: { tokens: Rows }) => live && setDone({ of, rows: r.tokens });
    const now = codePlugin.highlight({ code: text, language: language as Highlight["language"], themes: codePlugin.getThemes() }, got);
    if (now) got(now);
    return () => void (live = false);
  }, [of, text, language]);
  if (done?.of !== of) return text;
  return done.rows.map((row, i) => (
    <span key={i}>
      {row.map((t, k) => {
        const { color, ...dark } = (t.htmlStyle ?? {}) as Record<string, string>;
        return <span key={k} className="code-tk" style={{ "--c": color ?? t.color, ...dark } as CSSProperties}>{t.content}</span>;
      })}
      {i < done.rows.length - 1 && "\n"}
    </span>
  ));
}
