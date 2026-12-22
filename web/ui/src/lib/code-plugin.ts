import { createCodePlugin } from "@streamdown/code";

// The -default themes: every code token is >= 4.5:1 on the code background, unlike github-light (#e36209 at
// 3.5:1). Measured against the theme files (INF-1 log). Each token carries both colours, and CSS picks,
// so switching the mode needs no new highlighting.
export const codePlugin = createCodePlugin({ themes: ["github-light-default", "github-dark-default"] });
