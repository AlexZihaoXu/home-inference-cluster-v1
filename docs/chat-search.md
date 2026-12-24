# Looking into one's other chats

In the web chat the model has two tools for the person's other chats: `search_chats` finds short pieces by words, `open_chat` reads one, some messages at a time. Both wait until the person allows it. The code is in `web/server/src/chat-search/`; what the model is told is in `web/server/src/tool-docs/chat-search.md`.

## Allowing it

The reply shows a card with the words to search for, or the title of the chat to read, and three answers:

- **Allow once:** this call only.
- **Allow in this chat:** also later calls in this chat, without a card. Kept in `chats.search_allowed_at`. It's taken back with "Ask before searching chats" in the chat's menu, or "Ask again" in an opened step. A chat that is branched off starts without it.
- **Deny:** nothing is read, and the model can't ask again in that reply.

How that is enforced (`approvals.ts`):

- `Finder.use` is the only way in, and it wants a permit. Permits are only made in `Approvals.permit`: after the owner's answer to the question of this very call, or when the chat has the standing permission. A permit holds what was on the card, works once and can't be changed or made up.
- Answers come only through `POST /api/chats/:chat/approval`, which only the chat's owner can use, with the question's id. The id is made by the server and goes to the page, never to the model. The first answer counts, any other gets 409.
- The question lives in memory. Stop, deleting the chat or a restart ends it, and nothing is read. A reload or a second tab shows the same card. After 10 minutes without an answer the reply goes on without it, because an open reply also holds up a deployment.
- While it waits, the reply holds neither a slot at the node nor its person's place among those who are answered at the same time. The chat does count as a running reply of that person.

One thing happens before the question: for `open_chat` the server looks up the title for the card. The model learns from it only whether such a chat exists.

## What is found

Titles and message texts of the person's own chats, on all their versions. Never incognito chats, the chat itself, other people's chats, thoughts, tool steps, files, or a reply that is still being written. Incognito chats, API keys and pi don't have the tools.

## Nothing stays behind

What was found isn't copied. `chat_finds` only says where it stands (chat, message, from, to), and the text is read from there when the model or the page needs it. So when a chat is deleted:

- its pieces are gone from every chat that found them, and from the backups with the same deletion (`docs/web-backups.md`); the page and the model see that a chat was deleted;
- the nodes are told to forget the conversations that had pieces of it, and know those by a new id (`keep_id`) from then on. A reply that is being written in one of them at that moment ends.

What the model wrote itself, in its answer, its thoughts or the words of a call, stays.
