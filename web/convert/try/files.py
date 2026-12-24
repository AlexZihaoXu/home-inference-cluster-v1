"""Files for trying the converter: normal, large, broken and hostile ones, all made here. Standard library only."""
import hashlib, io, struct, zipfile, zlib


# ---- PDF ----
def pdf(pages, size=(612, 792), extra="", encrypt=None, resources="", objects=()):
    """pages: content streams (bytes). encrypt: (user password, owner password), 40-bit RC4."""
    n = len(pages)
    objs = {1: b"<</Type/Catalog/Pages 2 0 R%s>>" % extra.encode(),
            2: b"<</Type/Pages/Count %d/Kids[%s]>>" % (n, b" ".join(b"%d 0 R" % (10 + 2 * i) for i in range(n))),
            3: b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>"}
    for i, body in enumerate(objects):
        objs[4 + i] = body
    for i, c in enumerate(pages):
        w, h = size
        objs[10 + 2 * i] = b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 %g %g]/Contents %d 0 R/Resources<</Font<</F 3 0 R>>%s>>>>" % (w, h, 11 + 2 * i, resources.encode())
        z = zlib.compress(c)
        objs[11 + 2 * i] = (b"<</Length %d/Filter/FlateDecode>>stream\n" % len(z), z, b"\nendstream")
    trailer = b""
    if encrypt is not None:
        fid = b"0123456789abcdef"
        pad = bytes.fromhex("28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A")
        user, owner = [(p.encode() + pad)[:32] for p in encrypt]
        o = rc4(hashlib.md5(owner).digest()[:5], user)
        key = hashlib.md5(user + o + struct.pack("<i", -4) + fid).digest()[:5]
        u = rc4(key, pad)
        for k, v in objs.items():
            if isinstance(v, tuple):
                kk = hashlib.md5(key + struct.pack("<I", k)[:3] + b"\0\0").digest()[:10]
                objs[k] = (v[0], rc4(kk, v[1]), v[2])
        trailer = b"/Encrypt<</Filter/Standard/V 1/R 2/P -4/O<%s>/U<%s>>>/ID[<%s><%s>]" % (o.hex().encode(), u.hex().encode(), fid.hex().encode(), fid.hex().encode())
    out, at = bytearray(b"%PDF-1.5\n"), {}
    for k in sorted(objs):
        at[k] = len(out)
        v = objs[k]
        out += b"%d 0 obj\n" % k + (b"".join(v) if isinstance(v, tuple) else v) + b"\nendobj\n"
    x, top = len(out), max(objs) + 1
    out += b"xref\n0 %d\n0000000000 65535 f \n" % top
    for k in range(1, top):
        out += b"%010d 00000 n \n" % at[k] if k in at else b"0000000000 65535 f \n"
    return bytes(out + b"trailer<</Size %d/Root 1 0 R%s>>\nstartxref\n%d\n%%%%EOF" % (top, trailer, x))


def rc4(key, data):
    s, j, out = list(range(256)), 0, bytearray()
    for i in range(256):
        j = (j + s[i] + key[i % len(key)]) % 256
        s[i], s[j] = s[j], s[i]
    i = j = 0
    for c in data:
        i = (i + 1) % 256
        j = (j + s[i]) % 256
        s[i], s[j] = s[j], s[i]
        out.append(c ^ s[(s[i] + s[j]) % 256])
    return bytes(out)


def lines(texts, x=72, y=720, size=11, step=14):
    return b"BT /F %d Tf %d TL %d %d Td " % (size, step, x, y) + b" ".join(b"(%s) Tj T*" % t.encode("cp1252").replace(b"\\", b"\\\\").replace(b"(", b"\\(").replace(b")", b"\\)") for t in texts) + b" ET\n"


def cells(rows, xs, y=700):
    return b"".join(lines([c], x, y - 16 * i) for i, r in enumerate(rows) for x, c in zip(xs, r))


# ---- zips ----
def archive(files, compress=zipfile.ZIP_DEFLATED):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w", compress) as z:
        for name, data in files:
            z.writestr(name, data if isinstance(data, bytes) else data.encode())
    return b.getvalue()


def png(w, h, color=(200, 30, 30)):
    row = b"\0" + bytes(color) * w
    z = zlib.compressobj()
    data = b"".join(z.compress(row) for _ in range(h)) + z.flush()
    part = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
    return b"\x89PNG\r\n\x1a\n" + part(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + part(b"IDAT", data) + part(b"IEND", b"")


REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG = "http://schemas.openxmlformats.org/package/2006/relationships"
HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
def rels(*r):
    return HEAD + f'<Relationships xmlns="{PKG}">' + "".join(f'<Relationship Id="{i}" Type="{REL}/{t}" Target="{to}"{m}/>' for i, t, to, m in r) + "</Relationships>"

P, A = "http://schemas.openxmlformats.org/presentationml/2006/main", "http://schemas.openxmlformats.org/drawingml/2006/main"
W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
def docx(body, more=(), doctype=""):
    return archive([("[Content_Types].xml", HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>'),
                    ("_rels/.rels", rels(("r1", "officeDocument", "word/document.xml", ""))),
                    ("word/document.xml", HEAD + doctype + f'<w:document xmlns:w="{W}" xmlns:r="{REL}" xmlns:a="{A}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>{body}</w:body></w:document>'), *more])
def para(t): return f"<w:p><w:r><w:t>{t}</w:t></w:r></w:p>"

S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
def xlsx(sheets, strings=(), styles="", more=(), names=None, states=None):
    names = names or [f"Sheet{i + 1}" for i in range(len(sheets))]
    book = "".join(f'<sheet name="{n}" sheetId="{i + 1}" r:id="s{i + 1}"{(states or {}).get(i, "")}/>' for i, n in enumerate(names))
    return archive([("[Content_Types].xml", "<Types/>"), ("_rels/.rels", rels(("r1", "officeDocument", "xl/workbook.xml", ""))),
                    ("xl/workbook.xml", HEAD + f'<workbook xmlns="{S}" xmlns:r="{REL}"><workbookPr/><sheets>{book}</sheets></workbook>'),
                    ("xl/_rels/workbook.xml.rels", rels(*[(f"s{i + 1}", "worksheet", f"worksheets/sheet{i + 1}.xml", "") for i in range(len(sheets))], ("ss", "sharedStrings", "sharedStrings.xml", ""), ("st", "styles", "styles.xml", ""))),
                    ("xl/sharedStrings.xml", HEAD + f'<sst xmlns="{S}">' + "".join(f"<si><t>{s}</t></si>" for s in strings) + "</sst>"),
                    ("xl/styles.xml", HEAD + f'<styleSheet xmlns="{S}">{styles}</styleSheet>'),
                    *[(f"xl/worksheets/sheet{i + 1}.xml", HEAD + f'<worksheet xmlns="{S}"><sheetData>{s}</sheetData></worksheet>') for i, s in enumerate(sheets)], *more])

DATES = '<numFmts count="1"><numFmt numFmtId="170" formatCode="[$-409]d\\-mmm\\-yy;@"/></numFmts><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/><xf numFmtId="10"/></cellXfs>'
LAUGHS = '<!DOCTYPE x [<!ENTITY a "' + "ha" * 50 + '">' + "".join(f'<!ENTITY {b} "{f"&{a};" * 10}">' for a, b in zip("abcdefghi", "bcdefghij")) + "]>"
OUTSIDE = '<!DOCTYPE x [<!ENTITY f SYSTEM "file:///etc/passwd"><!ENTITY h SYSTEM "http://127.0.0.1:8492/healthz">]>'


def big_sheet(rows, columns=10):
    return "".join(f'<row r="{r}">' + "".join(f'<c r="{chr(65 + c)}{r}"><v>{(r * 7919 + c * 104729) % 1000003 / 100}</v></c>' for c in range(columns)) + "</row>" for r in range(1, rows + 1))


def shape(kind, *paras):
    ph = f'<p:nvPr><p:ph type="{kind}"/></p:nvPr>' if kind else "<p:nvPr/>"
    return f"<p:sp><p:nvSpPr>{ph}</p:nvSpPr><p:txBody>" + "".join(f'<a:p><a:pPr lvl="{l}"/><a:r><a:t>{t}</a:t></a:r></a:p>' for l, t in paras) + "</p:txBody></p:sp>"
def pptx():
    ns = f'xmlns:p="{P}" xmlns:a="{A}" xmlns:r="{REL}"'
    table = "<p:graphicFrame><a:graphic><a:graphicData><a:tbl>" + "".join("<a:tr>" + "".join(f"<a:tc><a:txBody><a:p><a:r><a:t>{c}</a:t></a:r></a:p></a:txBody></a:tc>" for c in r) + "</a:tr>" for r in (("City", "People"), ("Toronto", "2.8 M"))) + "</a:tbl></a:graphicData></a:graphic></p:graphicFrame>"
    pic = '<p:pic><p:nvPicPr><p:cNvPr id="4" name="x" descr="A red square"/></p:nvPicPr><p:blipFill><a:blip r:embed="i1"/></p:blipFill></p:pic>'
    s = lambda body, more="": HEAD + f"<p:sld {ns}{more}><p:cSld><p:spTree>{body}</p:spTree></p:cSld></p:sld>"
    return archive([("[Content_Types].xml", "<Types/>"), ("_rels/.rels", rels(("r1", "officeDocument", "ppt/presentation.xml", ""))),
                    ("ppt/presentation.xml", HEAD + f'<p:presentation {ns}><p:sldIdLst><p:sldId id="256" r:id="b"/><p:sldId id="257" r:id="a"/></p:sldIdLst></p:presentation>'),
                    ("ppt/_rels/presentation.xml.rels", rels(("a", "slide", "slides/slide1.xml", ""), ("b", "slide", "slides/slide2.xml", ""))),
                    ("ppt/slides/slide1.xml", s(shape("title", (0, "Second in the show")) + table + pic, ' show="0"')),
                    ("ppt/slides/_rels/slide1.xml.rels", rels(("i1", "image", "../media/image1.png", ""))),
                    ("ppt/slides/slide2.xml", s(shape("ctrTitle", (0, "First in the show")) + shape("", (0, "Point"), (1, "Below it")) + shape("sldNum", (0, "1")))),
                    ("ppt/slides/_rels/slide2.xml.rels", rels(("n", "notesSlide", "../notesSlides/notesSlide1.xml", ""))),
                    ("ppt/notesSlides/notesSlide1.xml", HEAD + f"<p:notes {ns}><p:cSld><p:spTree>{shape('body', (0, 'Say hello'))}</p:spTree></p:cSld></p:notes>"),
                    ("ppt/media/image1.png", png(300, 200))])


ODF = " ".join(f'xmlns:{k}="urn:oasis:names:tc:opendocument:xmlns:{v}:1.0"' for k, v in (("office", "office"), ("text", "text"), ("table", "table"), ("draw", "drawing"), ("presentation", "presentation")))
def odf(kind, body, more=()):
    return archive([("mimetype", f"application/vnd.oasis.opendocument.{kind}"), ("content.xml", HEAD + f"<office:document-content {ODF}><office:body>{body}</office:body></office:document-content>"), ("META-INF/manifest.xml", "<manifest/>"), *more])


def flag_encrypted(z):
    """Marks every file in a zip as locked."""
    b = bytearray(z)
    for sign, off in ((b"PK\x03\x04", 6), (b"PK\x01\x02", 8)):
        i = b.find(sign)
        while i >= 0:
            b[i + off] |= 1
            i = b.find(sign, i + 4)
    return bytes(b)


def lying(z, claim=100):
    """Lets every file in a zip claim to be small."""
    b = bytearray(z)
    for sign, off in ((b"PK\x03\x04", 22), (b"PK\x01\x02", 24)):
        i = b.find(sign)
        while i >= 0:
            b[i + off:i + off + 4] = struct.pack("<I", claim)
            i = b.find(sign, i + 4)
    return bytes(b)


def zeros(mib):
    z = zlib.compressobj(9)
    return b"".join(z.compress(b" " * (1 << 20)) for _ in range(mib)) + z.flush()
