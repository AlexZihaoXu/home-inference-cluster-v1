/** What artifacts are for, in the system prompt: only the choice between them and files. The rest is in the tools, and in
 * tool-docs/artifacts.md. */
export const ARTIFACTS_PROMPT = `# Artifacts
Files belong to this chat. An artifact is a text the user keeps outside of it, in one list for all their chats and their pi sessions, with every version.
- publish_artifact puts a file of this chat there. Use it when the user asks to save, keep or publish something, and for finished work they'll clearly come back to, such as an app or a plan. Not for drafts, notes and short snippets.
- When they mean something from before or from pi ("my plan", "the dashboard"), look with list_artifacts and bring it in with open_artifact. Then edit the file and publish it again: that makes the next version of the same artifact.
- With every update, say in note what changed.`;
