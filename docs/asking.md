# Questions of the model, and the location

In the web chat the model has two tools to ask the person something: `ask_user` asks a question with 2 to 4 choices, `ask_location` asks where they are. The server's part is in `web/server/src/ask/`, the page's in `web/ui/src/components/Asking.tsx`; what the model is told is in `web/server/src/tool-docs/asking.md`. Only replies in the web chat have the tools, also in incognito chats. The API and pi don't.

## How a question works

- The call ends the reply. The agent asks the model nothing more, and what it called after the question isn't run. So nothing waits: no slot, no open reply, nothing in memory. A restart or a deployment loses nothing.
- The page draws the card from the reply's step (`AskView`), under the reply's text.
- The answer is the next message, sent like any other, with `answer` in the request: `{ step, choice }`, or `{ step }` and own words as the text. So a new version of the answer, a retry, a branch and deleting work as always.
- The message's text is all that the model gets. `messages.answer` only says which question it answers and how to show it: as the answered card, or as one line for a location.
- Only the question right before it can be answered, and only once: a second page gets 409 and shows what was answered. Another answer is another version (`edit`).
- Who simply writes something else hasn't answered. The question becomes one quiet line, and the model goes on with what was written.

## The location

Nothing is asked of the browser before a tap. The card has the reason, **Once**, **Always in this chat** and **No**, and a switch for the exact place.

1. The page asks the browser, which may ask the person itself. An iPhone may do so each time.
2. It rounds the coordinates **before they are sent**: to 2 decimals (about 1 km), or 5 for the exact place. The server rounds again, whatever came.
3. The server adds the nearest town and writes the message: "My location: near Reykjavík, Capital Region, Iceland. Coordinates: 64.15, -21.94 (rounded, accurate to about 1 km)."
4. In the chat it's one line, "Shared your location: near Reykjavík", that opens to exactly this text.

**Always in this chat** is a mark on the chat (`chats.location_allowed`, "near" or "exact"). The next question for the location is then answered by the page that is open, without a tap, once it's looked at. A page that is opened later leaves it to a tap. The mark is taken back with "Ask again" in the opened line, with "Ask before sharing location" in the chat's menu, or by answering No. A chat that is branched off starts without it.

If the browser doesn't say where it is (not allowed, no signal, too slow, no https, not there at all), the card says so in plain words and takes the name of a town instead.

### Where it is kept

Only in that one message, which goes with its chat, also [from the backups](web-backups.md). It isn't in a log, an error, the usage or a notification, and a title is never made from it. Two things to know:

- The model can use it like everything else in the chat. A web search with it tells the search service the area; the card says so.
- What the model writes itself, in its answers, stays part of the chat too. And from another chat it can be found when the person [allows a search](chat-search.md).

Only the app's own page may ask the browser at all (`Permissions-Policy: geolocation=(self)`). Widgets, previews of files and shared pages can't.

## The towns

`web/server/src/places/` knows about 65,000 towns with 5,000 people or more, without asking anyone: `nearestTown` for a point, `findTowns` for a name. The list is made from [GeoNames](https://www.geonames.org), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). We left out parts of towns, doubles and a few that aren't towns, and all columns but the name, country, region, place and population, and rounded the coordinates to 3 decimals.

To make it new, download `cities5000.zip`, `admin1CodesASCII.txt` and `countryInfo.txt` from https://download.geonames.org/export/dump/ and run `bun src/places/make-list.ts FOLDER` in `web/server`. The script has the sizes and checksums of the files it was made from, and refuses others until they are changed there.
