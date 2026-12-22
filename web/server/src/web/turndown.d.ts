// Just the part of turndown 7.2.5's API that extract.ts uses (the package ships no types).
declare module "turndown" {
  interface TurndownNode {
    getAttribute?(name: string): string | null;
  }
  interface Rule {
    filter: string | string[] | ((node: TurndownNode) => boolean);
    replacement: (content: string, node: TurndownNode) => string;
  }
  interface Options {
    headingStyle?: "setext" | "atx";
    codeBlockStyle?: "indented" | "fenced";
    bulletListMarker?: "-" | "+" | "*";
  }
  export default class TurndownService {
    constructor(options?: Options);
    turndown(html: string): string;
    addRule(key: string, rule: Rule): this;
    remove(filter: string | string[]): this;
  }
}
