# How documents are read

People can put PDF, Word, Excel and other documents into a chat. The web server never opens them itself. It hands them to the
**converter**, a second container beside it (`web/convert`, Go), and gets back text and pictures.

`web/scripts/web.sh start` builds and starts both. Without the converter the app goes on: documents are kept, and the person
reads that they can't be read right now. What a run of Python makes for the chat (`python.md`) is read the same way, for its preview.

## What it reads

| Kind | With | Parts | As pictures |
|---|---|---|---|
| PDF | poppler | pages; two columns one after the other, tables as laid out | each page exactly, or a part of one |
| Word (docx, docm), odt, rtf | pandoc, as Markdown | one text | only the pictures inside |
| Excel (xlsx, xlsm), ods | own reader | sheets; line n is row n, tabs between cells, `5 {=B4+1}` for a formula | only the pictures inside |
| PowerPoint (pptx, pptm), odp | own reader | slides, with the speaker's notes | only the pictures inside |
| E-books (epub) | pandoc | chapters | only the pictures inside |
| Zip | own reader | its files: texts, and the kinds above | the pictures inside |
| Notebooks (ipynb), mail (eml) | own reader | one text | no |

- What a file is, is decided by its content, never by its name. The converter isn't told the name.
- Only a PDF can be seen exactly as it looks. There is no office suite here on purpose; for the rest the way is "save it as PDF".
- Not read: doc, xls, ppt and xlsb (older formats), files with a password, copy-protected books. Each gets a plain sentence.
- Videos, sounds and moving pictures (GIF, WebP, AVIF) aren't read, but the page plays them: `GET /api/attachments/ID?show` gives them with their own type, and parts of them (`Range`), as a player asks for them. Without `?show` the original is saved.
- Limits: 31 MB a file, 24 MB of text, 2,000 pages, 1,000 files of a zip, 45 s. What is left out is said.

## Why it's safe to give it anyone's file

Programs that read documents have holes, and some are known and not mended yet. So the converter is built as if they'd be used:

1. **A box around each file** (`box.go`). Each is read in a process of its own that sees the programs and the folder with this
   one file (Landlock). It can't open a connection, start a program it brought along, or touch another process (a system call
   filter). It has limits for time, processor, memory and size, and ends with everything it started. Its folder is deleted.
   The converter tries all of this at its start, and doesn't read anything on a machine where the box isn't closed.
2. **The container:** no internet and no way to the host's network, only a network with the web container; the converter itself
   gives up opening connections once it listens. Read-only, no rights, an account of its own, nothing mounted, no shell or other
   tools in the image. No key or name is ever in it. Its log says how a job went, and nothing about the file.
3. **The web server** takes the answers as a stranger's (`web/server/src/convert/client.ts`): sizes, time and numbers are
   checked, pictures by their bytes, and of the converter's words only known ones become a sentence.

## Keeping it up to date

- The image's Debian packages come from Debian's signed archive as it was on one day (`DAY` in `web/convert/Dockerfile`). For
  security updates, move the day forward, run `web/convert/try/try.sh` on a machine with Docker, and put it live.
- The base images are pinned by digest. Which versions are inside: `/usr/share/convert/packages.txt` in the image.
- `try.sh` sends it about 85 normal, large, broken and hostile files and looks for anything left behind. It takes two minutes.
