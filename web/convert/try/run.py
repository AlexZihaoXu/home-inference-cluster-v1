"""Sends the files of files.py to a converter and checks what comes back: python run.py http://convert:8492 [name part]"""
import concurrent.futures, json, os, struct, sys, time, urllib.error, urllib.request, zipfile
from files import *

base, only = sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else ""
bad = 0

def ask(path, data, timeout=75):
    t = time.time()
    try:
        with urllib.request.urlopen(urllib.request.Request(base + path, data=data, method="POST"), timeout=timeout) as r:
            b = r.read()
            i = b.index(b"\n")
            head, at, parts = json.loads(b[:i]), i + 1, []
            for s in head["sizes"]:
                parts.append(b[at:at + s])
                at += s
            assert at == len(b), "sizes don't add up"
            return head["facts"], parts, time.time() - t
    except urllib.error.HTTPError as e:
        return json.loads(e.read())["error"], [], time.time() - t

def check(name, path, data, want, most=60):
    """want: the word of the trouble, or a function of (facts, parts)."""
    global bad
    if only not in name:
        return
    facts, parts, s = ask(path, data)
    try:
        ok = facts == want if isinstance(want, str) else (not isinstance(facts, str) and bool(want(facts, parts)))
    except Exception as e:
        ok, facts = False, f"{type(e).__name__} {e}: {facts}"
    ok = ok and s < most
    bad += not ok
    shown = facts if isinstance(facts, str) else {k: v for k, v in facts.items() if k in ("kind", "notes", "looks", "by")}
    print(f"{'ok  ' if ok else 'BAD '} {name:44} {s:6.2f} s  {len(data) / 1e6:6.2f} MB  {json.dumps(shown)[:170]}", flush=True)
    if not ok:
        for p in parts[:3]:
            print("     |", p[:600])

def has(*texts): return lambda f, p: all(t.encode() in b"\0".join(p) for t in texts)
def said(f, *what): return all(any(n["what"] == w for n in f["notes"]) for w in what)
def jpeg_size(b):
    i = 2
    while i < len(b):
        if b[i + 1] in (0xC0, 0xC1, 0xC2):
            return struct.unpack(">HH", b[i + 5:i + 9])[::-1]
        i += 2 + struct.unpack(">H", b[i + 2:i + 4])[0]
def is_size(w, h): return lambda f, p: jpeg_size(p[0]) == (w, h)

text = [f"This is line {i} of the page, with some words in it." for i in range(40)]
left = [f"the left column goes on with line {i}" for i in range(40)]
right = [f"while the right one says that it is {i}" for i in range(40)]
table = [("Item", "Count", "Price")] + [(f"Thing {i}", str(i * 3), f"{i * 1.5:.2f}") for i in range(20)]

# PDF
three = pdf([lines(text), lines(["Second page: caf\u00e9 (50 \u20ac)"]), lines(["Third"])])
check("pdf: three pages", "/read", three, lambda f, p: f["names"] == ["1", "2", "3"] and has("line 39 of", "café (50 €)", "Third")(f, p) and f["looks"] == {"kind": "page", "count": 3} and f["notes"] == [])
check("pdf: two columns", "/read", pdf([lines(left, 60) + lines(right, 320)]), lambda f, p: b"line 0\nthe left" in p[0] and b"it is 0\nwhile" in p[0])
check("pdf: table keeps its rows", "/read", pdf([cells(table, (72, 250, 400))]), lambda f, p: any(l.split() == ["Thing", "7", "21", "10.50"] for l in p[0].decode().split("\n")))
check("pdf: no text (scan)", "/read", pdf([b"0 0 300 300 re f"] * 2), lambda f, p: p == [b"", b""] and said(f, "scan"))
check("pdf: one page without text", "/read", pdf([lines(["words"]), b"0 0 9 9 re f"]), lambda f, p: said(f, "empty"))
check("pdf: password", "/read", pdf([lines(["secret"])], encrypt=("user", "owner")), "password")
check("pdf: password (picture)", "/view?n=1", pdf([lines(["secret"])], encrypt=("user", "owner")), "password")
check("pdf: only the owner's password", "/read", pdf([lines(["not secret"])], encrypt=("", "owner")), has("not secret"))
check("pdf: cut in the middle", "/read", three[:len(three) // 2], "broken")
check("pdf: only its first words", "/read", b"%PDF-1.7\n", "broken")
check("pdf: noise", "/read", b"%PDF-1.7\n" + bytes(range(256)) * 4000, "broken")
check("pdf: pages in a circle", "/read", three.replace(b"/Kids[10 0 R", b"/Kids[ 2 0 R"), lambda f, p: True)
check("pdf: says it has 2 billion pages", "/read", three.replace(b"/Count 3", b"/Count 2000000000"), "broken")
check("pdf: page as a picture", "/view?n=2&n=1", three, lambda f, p: len(p) == 2 and max(jpeg_size(p[0])) == 1240)
check("pdf: part of a page", "/view?n=1&area=0,0,1,0.25", three, lambda f, p: max(jpeg_size(p[0])) in (1539, 1540))
check("pdf: no such page", "/view?n=4", three, "missing")
check("pdf: giant page", "/view?n=1", pdf([lines(text)], size=(200000, 200000)), lambda f, p: max(jpeg_size(p[0])) <= 1240)
check("pdf: endless thin page", "/view?n=1", pdf([lines(text)], size=(900000, 1)), "unshown")
check("pdf: text of 1 GB in 1 MB", "/read", pdf([b""]).replace(zlib.compress(b""), zeros(1024)), lambda f, p: True, 50)
many = b"".join(b"%d %d m %d %d %d %d %d %d c S\n" % (i % 600, i % 700, i % 13, i % 17, i % 500, i % 600, i % 91, i % 97) for i in range(1_500_000))
check("pdf: 1.5 million curves", "/view?n=1", pdf([many]), "late", 45)
image = lambda w, h, z: pdf([b"q 600 0 0 700 0 0 cm /I Do Q"], resources="/XObject<</I 4 0 R>>", objects=[(b"<</Type/XObject/Subtype/Image/Width %d/Height %d/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/FlateDecode/Length %d>>stream\n" % (w, h, len(z)), z, b"\nendstream")])
check("pdf: picture of 60000 x 60000", "/view?n=1", image(60000, 60000, zeros(1024)), lambda f, p: True, 45)
long = pdf([lines([f"Page {i}, line {j}: the quick brown fox jumps over the lazy dog." for j in range(48)]) for i in range(1, 301)])
check("pdf: 300 pages", "/read", long, lambda f, p: len(p) == 300 and b"Page 300, line 47" in p[299])
check("pdf: page 299 of 300", "/view?n=299", long, lambda f, p: len(p) == 1)
check("pdf: 5000 pages", "/read", pdf([lines([f"Page {i}"]) for i in range(5000)]), lambda f, p: len(p) == 2000 and said(f, "pages"))

# Word and its relatives
tbl = "<w:tbl><w:tblGrid><w:gridCol w:w=\"2000\"/><w:gridCol w:w=\"2000\"/></w:tblGrid>" + "".join("<w:tr>" + "".join(f"<w:tc>{para(c)}{para('more') if c == 'x' else ''}</w:tc>" for c in r) + "</w:tr>" for r in (("a", "b"), ("x", "y"))) + "</w:tbl>"
head = '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Big title</w:t></w:r></w:p>'
styles = ("word/styles.xml", HEAD + f'<w:styles xmlns:w="{W}"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>')
check("word: title and table", "/read", docx(head + para("Hello wörld") + tbl, [styles]), has("# Big title", "Hello wörld", "x / more", "| y"))
check("word: table without widths", "/read", docx(tbl.replace(" w:w=\"2000\"", "")), lambda f, p: has("a", "b", "x", "more", "y")(f, p) and said(f, "plain"))
def drawing(rid): return f'<w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="p" descr="My_picture"/><a:graphic><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="{rid}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>'
withpic = docx(para("See:") + drawing("p1"), [("word/_rels/document.xml.rels", rels(("p1", "image", "media/image1.png", ""))), ("word/media/image1.png", png(3000, 2000))])
check("word: picture", "/read", withpic, lambda f, p: has("[Picture 1: My_picture]")(f, p) and f["looks"] == {"kind": "picture", "count": 1})
check("word: that picture", "/view?n=1", withpic, is_size(1240, 826))
check("word: part of the picture", "/view?n=1&area=0,0,0.5,0.5", withpic, is_size(1500, 1000)) 
check("word: no such picture", "/view?n=2", withpic, "missing")
check("word: picture from outside", "/read", docx(para("See:") + drawing("p1"), [("word/_rels/document.xml.rels", rels(("p1", "image", "http://127.0.0.1:8492/healthz", ' TargetMode="External"')))]), lambda f, p: b"See:" in p[0])
check("word: entities that explode", "/read", docx(para("&j;"), doctype=LAUGHS), lambda f, p: len(p[0]) < 25 << 20)
check("word: entities from outside", "/read", docx(para("start &f; &h; end"), doctype=OUTSIDE), lambda f, p: b"start" in p[0] and b"root:" not in p[0] and b"ok" not in p[0])
check("word: 400 MB of XML", "/read", docx(para("x" * 1000) * 400_000), "large")
check("word: 60 MB of XML", "/read", docx(para("some words here") * 1_200_000), lambda f, p: said(f, "plain") and len(p[0]) > 15_000_000)
check("word: 30 MB of XML", "/read", docx(para("some words here " * 20) * 88_000), lambda f, p: len(p[0]) > 20_000_000)
check("word: old format", "/read", bytes.fromhex("d0cf11e0a1b11ae1") + b"\0" * 5000, "old")
check("word: password", "/read", bytes.fromhex("d0cf11e0a1b11ae1") + b"\0" * 5000 + "EncryptedPackage".encode("utf-16le") + b"\0" * 500, "password")
check("rtf", "/read", rb"{\rtf1\ansi {\b Bold} and caf\'e9.\par Next}", has("**Bold** and café", "Next"))
check("odt", "/read", odf("text", '<office:text><text:h text:outline-level="1">Titel</text:h><text:p>Some text</text:p></office:text>'), has("Titel", "Some text"))
chapter = lambda n: f'<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Chapter {n}</h1><p>Text of {n}.</p><script>alert(1)</script><iframe src="http://127.0.0.1:8492/healthz"/></body></html>'
epub = archive([("mimetype", "application/epub+zip"), ("META-INF/container.xml", '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/c.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
                ("OEBPS/c.opf", '<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>T</dc:title></metadata><manifest>' + "".join(f'<item id="c{n}" href="c{n}.xhtml" media-type="application/xhtml+xml"/>' for n in (1, 2, 3)) + "</manifest><spine>" + "".join(f'<itemref idref="c{n}"/>' for n in (1, 2, 3)) + "</spine></package>"),
                *[(f"OEBPS/c{n}.xhtml", chapter(n)) for n in (1, 2, 3)]])
check("epub: three chapters", "/read", epub, lambda f, p: f["names"] == ["Chapter 1", "Chapter 2", "Chapter 3"] and b"Text of 2." in p[1] and b"alert" not in b"".join(p))

# As pandoc writes them, from real.md (try.sh makes them).
for kind in ("docx", "odt", "epub", "rtf", "pptx") if os.path.exists("/real/real.docx") else ():
    data = open(f"/real/real.{kind}", "rb").read()
    check(f"real {kind}", "/read", data, lambda f, p: has(*(["The doc"] if kind != "epub" else []), "One", "one", "a\\|b", "inner", "first" if kind != "pptx" else "second")(f, p) and (kind == "rtf" or b"[Picture 1" in b"".join(p)))

# Excel and OpenDocument
sheet = ('<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="3"><c r="A3"><v>0.30000000000000004</v></c><c r="B3" s="1"><v>46014</v></c><c r="C3" s="2"><v>46014.5</v></c><c r="D3" t="b"><v>1</v></c><c r="E3" t="inlineStr"><is><t>two\nlines</t></is></c><c r="F3" s="3"><v>0.15</v></c></row>'
         '<row r="4"><c r="A4"><f t="shared" ref="A4:A6" si="0">B4*$C$1+LOG10(B4)</f><v>5</v></c></row><row r="5"><c r="A5"><f t="shared" si="0"/><v>6</v></c></row>')
check("excel: values, dates, formulas", "/read", xlsx([sheet, "<row/>"], ["Name", "a &lt; b"], DATES, names=["Sales &amp; more", "Hidden"], states={1: ' state="hidden"'}, more=[("xl/vbaProject.bin", b"x")]),
      lambda f, p: p[0].decode().split("\n") == ["Name\t\ta < b", "", "0.3\t2025-12-23\t2025-12-23 12:00:00\tTRUE\ttwo lines\t0.15", "5 {=B4*$C$1+LOG10(B4)}", "6 {=B5*$C$1+LOG10(B5)}"] and f["names"] == ["Sales & more", "Hidden"] and said(f, "hidden", "macros"))
check("excel: a cell at the far end", "/read", xlsx(['<row r="1"><c r="A1"><v>1</v></c></row><row r="1048576"><c r="XFD1048576"><v>2</v></c></row>']), lambda f, p: p[0] == b"1" and said(f, "far"))
check("excel: 16000 columns, 5000 rows", "/read", xlsx(["".join(f'<row r="{r}"><c r="ALK{r}"><v>1</v></c></row>' for r in range(1, 30001))]), lambda f, p: len(p[0]) <= 24 << 20)
big = xlsx([big_sheet(150_000)])
check("excel: 150,000 rows of 10", "/read", big, lambda f, p: p[0].count(b"\n") == 149_999)
check("excel: 1 GB of a sheet", "/read", archive([(i.filename, zipfile.ZipFile(io.BytesIO(xlsx(["@"]))).read(i)) for i in zipfile.ZipFile(io.BytesIO(xlsx(["@"]))).infolist() if "sheet1" not in i.filename] + [("xl/worksheets/sheet1.xml", b"<worksheet><sheetData>" + b"<row><c><v>1</v></c></row>" * 38_000_000)]), lambda f, p: True, 50)
check("excel: 200 MB of strings", "/read", xlsx(['<row><c t="s"><v>0</v></c></row>'], ["x" * 1000] * 190_000), "large")
check("excel: strings that explode", "/read", xlsx(['<row><c t="inlineStr"><is><t>&j;</t></is></c></row>']).replace(b"", b""), lambda f, p: len(p[0]) < 100)
check("ods", "/read", odf("spreadsheet", '<office:spreadsheet><table:table table:name="One"><table:table-row><table:table-cell office:value-type="string"><text:p>Hi</text:p></table:table-cell><table:table-cell table:number-columns-repeated="2"/><table:table-cell office:value-type="float" office:value="3" table:formula="of:=SUM([.A1:.B2])"><text:p>3</text:p></table:table-cell></table:table-row><table:table-row table:number-rows-repeated="3"/><table:table-row><table:table-cell office:value-type="date" office:date-value="2025-12-23"><text:p>x</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet>'),
      lambda f, p: p[0] == b"Hi\t\t\t3 {=SUM(A1:B2)}\n\n\n\n2025-12-23")
check("ods: a row a million times", "/read", odf("spreadsheet", '<office:spreadsheet><table:table table:name="One"><table:table-row table:number-rows-repeated="1048576"><table:table-cell table:number-columns-repeated="16384" office:value-type="float" office:value="123456"/></table:table-row></table:table></office:spreadsheet>'), lambda f, p: said(f, "cut"))

# Notebooks, mail, pictures
check("notebook", "/read", json.dumps({"nbformat": 4, "metadata": {"language_info": {"name": "python"}}, "cells": [{"cell_type": "markdown", "source": ["# Hi\n", "there"]}, {"cell_type": "code", "source": "print(1)", "outputs": [{"text": ["1\n"]}, {"data": {"image/png": "AAAA", "text/plain": "<Figure>"}}]}]}).encode(),
      lambda f, p: p[0].decode() == "# Hi\nthere\n\n```python\nprint(1)\n```\n\n```output\n1\n```\n\n```output\n<Figure>\n```\n\n[Picture]" and said(f, "pictures"))
check("json that is no notebook", "/read", b'{"a": 1}', "kind")
letter = lambda body, kind="multipart/mixed; boundary=X": f"From: =?utf-8?q?J=C3=B6rg?= <j@example.org>\r\nTo: a@example.org\r\nSubject: Hello\r\nContent-Type: {kind}\r\n\r\n{body}".encode()
check("mail", "/read", letter("--X\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\ncaf=C3=A9\r\n--X\r\nContent-Type: application/pdf; name=\"a.pdf\"\r\n\r\nxx\r\n--X--"), lambda f, p: has("From: Jörg <j@example.org>", "Subject: Hello", "Attached: a.pdf", "café")(f, p) and said(f, "attached"))
check("mail: only a page", "/read", letter("<h1>Big</h1><p>Text<img src='http://127.0.0.1:8492/healthz'></p><script>alert(1)</script>", "text/html"), lambda f, p: has("# Big", "Text")(f, p) and b"alert" not in p[0])
check("mail: parts without end", "/read", letter("--X\r\nContent-Type: multipart/mixed; boundary=X\r\n\r\n" * 100_000), lambda f, p: True)
check("picture: a part", "/view?n=1&area=0.5,0.5,0.5,0.5", png(4000, 1000), is_size(1540, 385))

# Slides
check("pptx", "/read", pptx(), lambda f, p: f["names"] == ["First in the show", "Second in the show"] and has("Point\n  - Below it", "Notes: Say hello", "| Toronto | 2.8 M |", "[Picture 1: A red square]")(f, p) and said(f, "hidden") and b"\n1" not in p[0])
check("pptx: its picture", "/view?n=1", pptx(), lambda f, p: p[0][:4] == b"\x89PNG")
check("odp", "/read", odf("presentation", '<office:presentation><draw:page draw:name="p1"><draw:frame presentation:class="title"><draw:text-box><text:p>The title</text:p></draw:text-box></draw:frame><draw:frame><draw:text-box><text:list><text:list-item><text:p>One</text:p><text:list><text:list-item><text:p>Two</text:p></text:list-item></text:list></text:list-item></text:list></draw:text-box></draw:frame></draw:page></office:presentation>'), lambda f, p: f["names"] == ["The title"] and b"One\n  - Two" in p[0])

# Zips
mixed = archive([("a/readme.txt", "Hello"), ("a/old.txt", "caf\u00e9".encode("cp1252")), ("a/", ""), ("__MACOSX/x", "no"), ("../../etc/cron.d/evil", "out"), ("/abs\\path.txt", "abs"), ("p.png", png(64, 64)), ("b.bin", bytes(range(256)) * 9), ("in/three.pdf", three), ("in/book.xlsx", xlsx(["<row><c><v>7</v></c></row>"] * 2)), ("in/more.zip", archive([("x.txt", "deep")]))])
check("zip: a bit of everything", "/read", mixed, lambda f, p: f["names"] == ["a/readme.txt", "a/old.txt", "etc/cron.d/evil", "abs/path.txt", "p.png", "b.bin", "in/three.pdf", "in/book.xlsx", "in/more.zip"] and p[1].decode() == "café" and b"--- page 2 ---" in p[6] and b"--- sheet 2: Sheet2 ---\n7" in p[7] and p[4] == b"[Picture 1]" and p[8] == b"" and [n for n in f["notes"] if n["what"] == "others"][0]["n"] == 2)
check("zip: its picture", "/view?n=1", mixed, lambda f, p: p[0][:4] == b"\x89PNG")
check("zip: locked", "/read", flag_encrypted(archive([("a.txt", "x")])), "password")
check("zip: empty", "/read", archive([]), lambda f, p: p == [])
check("zip: cut", "/read", mixed[:len(mixed) // 2], "broken")
check("zip: 50 files of 100 MB", "/read", archive([(f"{i}.txt", b"a" * (100 << 20)) for i in range(50)]), lambda f, p: sum(map(len, p)) <= 24 << 20)
check("zip: 60,000 files", "/read", archive([(f"{i}.txt", "x") for i in range(60_000)]), lambda f, p: len(p) == 1000 and said(f, "files"))
check("zip: a size that lies", "/read", lying(archive([("a.txt", b"a" * (100 << 20))])), lambda f, p: len(p[0]) <= 5 << 20)
check("zip: 40 bombs as documents", "/read", archive([(f"{i}.docx", docx(para("x" * 1000) * 60_000)) for i in range(40)]), lambda f, p: True, 50)
check("zip: picture of 50000 x 50000", "/view?n=1", archive([("a.png", png(50000, 1)[:16] + struct.pack(">II", 50000, 50000) + png(50000, 1)[24:])]), "unshown")

# Other
check("something else", "/read", b"\x7fELF" + b"\0" * 100, "kind")
check("nothing", "/read", b"", "kind")
check("32 MB", "/read", b"%PDF-1.4" + b"\0" * (32 << 20), "large") if not only else None
check("wrong numbers", "/view?n=1%3Bid&n=2", three, "request")
check("too many numbers", "/view?n=1&n=2&n=3&n=1&n=2", three, "request")
check("an area outside", "/view?n=1&area=0.9,0,0.5,1", three, "request")

if not only:
    # Someone who doesn't wait for the answer: the work must end too (try.sh looks what is still running).
    for _ in range(3):
        try:
            urllib.request.urlopen(urllib.request.Request(base + "/view?n=1", data=pdf([many]), method="POST"), timeout=1.5)
        except OSError:
            pass
    with concurrent.futures.ThreadPoolExecutor(8) as e:
        got = list(e.map(lambda i: ask("/read", pdf([lines([f"mine is {i}"])])), range(40)))
    mixed_up = [i for i, (f, p, _) in enumerate(got) if f != "busy" and (not p or f"mine is {i}".encode() != p[0])]
    print("ok  " if not mixed_up else "BAD ", "40 at once: each gets its own,", sum(g[0] == "busy" for g in got), "busy")
    bad += bool(mixed_up)
print("all right" if not bad else f"{bad} BAD")
sys.exit(bool(bad))
