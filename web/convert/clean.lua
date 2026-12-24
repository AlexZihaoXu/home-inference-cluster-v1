-- Between pandoc's reader and its Markdown: only what is text. Tables become plain ones (no HTML), pictures and the
-- beginnings of a book's chapters become marks that word.go knows (U+001E can't be in a document's XML).
local RS, US = "\30", "\31"

local function flat(blocks)
  return { pandoc.Plain(pandoc.utils.blocks_to_inlines(blocks, { pandoc.Str(" / ") })) }
end

function Table(t)
  local ok, simple = pcall(pandoc.utils.to_simple_table, t)
  if not ok then return nil end
  simple.caption = {}
  for i = 1, #simple.widths do simple.widths[i] = 0 end
  for i, c in ipairs(simple.headers) do simple.headers[i] = flat(c) end
  for _, row in ipairs(simple.rows) do
    for i, c in ipairs(row) do row[i] = flat(c) end
  end
  return pandoc.utils.from_simple_table(simple)
end

function Image(i)
  local src = i.src:sub(1, 5) == "data:" and "" or i.src:sub(1, 300)
  return pandoc.Str(RS .. "p" .. US .. src .. US .. pandoc.utils.stringify(i.caption):sub(1, 300) .. RS)
end

function Span(s)
  if #s.content == 0 and s.identifier:match("%.x?html?$") then return pandoc.Str(RS .. "c" .. RS) end
  return s.content
end

function Link(l)
  -- Links inside of the document lead nowhere in its text.
  if l.target:sub(1, 1) == "#" or not l.target:match("^%a[%w+.-]*:") then return l.content end
  return pandoc.Link(l.content, l.target)
end

-- Word's own styles for a title and the like, which pandoc takes out of the text.
function Pandoc(d)
  if not d.meta.titled then return nil end
  local top = {}
  for _, key in ipairs({ "title", "subtitle", "author", "date", "abstract" }) do
    local text = d.meta[key] and pandoc.utils.stringify(d.meta[key]) or ""
    if text ~= "" then table.insert(top, key == "title" and pandoc.Header(1, text) or pandoc.Para(text)) end
  end
  for i, b in ipairs(top) do table.insert(d.blocks, i, b) end
  return d
end

function Div(d) return d.content end
function Header(h) return pandoc.Header(h.level, h.content) end
function CodeBlock(c) return pandoc.CodeBlock(c.text) end
function Code(c) return pandoc.Code(c.text) end
function Underline(u) return u.content end
function SmallCaps(s) return s.content end
function RawInline() return {} end
function RawBlock() return {} end
