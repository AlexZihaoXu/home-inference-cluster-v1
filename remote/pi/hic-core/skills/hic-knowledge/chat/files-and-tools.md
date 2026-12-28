# Files and tools in the web chat
Uploads (which files, size limits), files the model makes, Python, web search, pictures and widgets.

## Files the user adds

With "+", by dropping them on the chat, or by pasting.

- **Limits:** 30 MB a file, pictures 10 MB (the server's setup can change that one), 20 files a message, 200 files a chat, 1 GB for all chats of a person. When that is full, delete old chats with files.
- **Read:** PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), OpenDocument (.odt, .ods, .odp), .rtf, .epub, .eml, .ipynb, .zip, pictures, code, CSV and every other text.
- **Not read:** .doc, .xls, .ppt (save as .docx, .xlsx, .pptx), files with a password, .7z, .rar, .tar, .gz, audio, video, programs. They are kept, but the model only sees their name, kind and size.
- **Videos, sounds and GIFs** can be played: click the file. MP4, WebM, MP3, WAV and the like; which of them depends on the browser, and otherwise there is Download. A GIF added as a picture becomes a still one.
- **Very large documents** are read in part: at most 2,000 PDF pages, 1,000 files in a zip. The model is told what is missing. Long files are searched and read piece by piece.
- **How it looks:** the model can look at PDF pages as pictures, so scans work. Of Word, Excel, PowerPoint and e-books it reads the text (with a presentation's notes) and can look at the pictures inside, but doesn't see the layout: save them as PDF if that matters. Looking needs a model that takes images.
- Comments, macros and the attachments of a mail aren't read.
- The user's file is never changed. The model works on a copy: of a text, or with Python of an Excel, Word, PowerPoint or PDF file.

## Files the model makes

Ask for a page, an app, a document, a table as CSV, a drawing as SVG, or code. A card under the answer opens the file beside the chat: "Preview" or "Code", Copy, Download and Share. Older versions are there only if the model kept them for this file: ask for that.

- Texts up to 256 KB written at once. No generated images.
- **Excel, Word, PowerPoint, PDF and other files** come from Python (below), if the server has it: up to 10 files and 30 MB a run. The card has Download, and opens a preview of the content. A changed file is a new version, and the older ones can be brought back.
- **What that can't do:** formulas show their results only once Excel or LibreOffice opens the file. Changing a workbook can lose shapes, some charts and pivot tables, so keep the original. Office files can't be turned into PDF, the text on a PDF's page can't be rewritten, and the model doesn't see how the result looks.
- **Link to download:** ask for one. It works for 24 hours, only for the user and only signed in. To give a file to someone else, download it and send it.
- Everything happens in the chat. The model can't reach files on the user's computer or the server; for that there is pi.
- An `.html` page is one file and runs closed off: no network, no outside scripts. 3D works, and it can keep data in that browser.
- The button **Files** at the top right lists all files of the chat. Right click, long press or "…" has Rename, Move to…, Delete, Save to artifacts and more.
- The model can't delete a file by itself: a card asks "Keep" or "Delete".
- Files are deleted with their chat. To keep one, use "Save to artifacts" (`chat/artifacts-and-sharing.md`).

## Tools of the model in the web chat

It picks them by itself; the user can also ask for one. Steps fold into a line above the answer, and a click shows them.

| Tool | For | Limits |
|---|---|---|
| **Python** | exact numbers, data in files, charts as pictures, making and changing Excel, Word, PowerPoint and PDF files | numpy, pandas, sympy, matplotlib, Pillow, openpyxl, XlsxWriter, python-docx, python-pptx, pypdf, fpdf2; no internet, nothing to install; 15 seconds and about 350 MB a run; each run starts empty |
| **Web search** | recent facts, anything to check | 5 results a search; opens only pages from results or from the user's messages; no PDFs, logins or forms. Sources are listed under the answer |
| **Photos** | showing what something looks like | from an image search, 1 to 4 at a time; the model doesn't see them |
| **Questions** | what only the user knows: 2 to 4 choices, or where they are | one at a time, and it ends the answer; the location only after a tap (`chat/using-the-chat.md`) |
| **Widgets** | something to try or see in the answer: calculator, chart, function graph, diagram, checklist, timeline, quiz, flashcards, map | part of the answer, not a file; the model reads what was set in it with the next message |

- While the model writes Python and while it runs, the step shows the code and what it prints, live. A click on the step makes the box taller, and later opens it again.
- Python runs on HIC's server, not on the user's computer. Python or web search can be missing if the server isn't set up for it.
- pi's web search is another one, from the package `pi-web-access` (`pi/setup.md`).
- The words of a web search go to an outside search service. Files and Python stay on the server.
- Widgets can be turned off in Settings, General, "Widgets", for this browser.
- **Maps** are there only if the server has the map files (whoever runs it adds them). One finger scrolls the chat; a tap, or two fingers, moves the map. On a computer: drag, and Ctrl or ⌘ + scroll zooms. The button at the top right makes it large. They come from HIC's own server, no map service sees what is looked at, and nothing about it is kept. Streets show only in the area whoever runs the server chose, elsewhere towns and main roads. The model looks the places up on HIC's server ("Looked up on the map"; tap the step to see what was found): towns everywhere, streets, stations, parks and many buildings in the area with streets. Addresses with a house number only in the United States, from a public address service (`account/privacy.md`), and not every shop or sight; what isn't there it may place from memory, roughly. No directions or traffic, and nothing to search on the map itself.

## Which one when

- A number has to be right: Python.
- Understand, compare or play with something in the answer: a widget.
- Keep, reopen or change it: a file. Keep it after the chat is deleted: an artifact.
- News, prices, versions: web search.
- Install packages, run programs, work in a project folder, or run longer than 15 seconds: pi on the user's computer.
