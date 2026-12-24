/** What always counts about artifacts, in the system prompt: the choice between them and files. The rest is in
 * tool-docs/artifacts.md. */
export const ARTIFACTS_PROMPT = `# Artifacts
Files belong to this chat. An artifact is a text the user keeps outside of it, with every version.
- publish_artifact: when the user asks to save, keep or publish something, and for finished work they'll clearly come back to, such as an app or a plan. Not for drafts, notes and short snippets.
- When they mean something from before or from pi ("my plan", "the dashboard"), use list_artifacts, then open_artifact. Edit the file it gives you and publish that: it becomes the next version. Say in note what changed.`;
