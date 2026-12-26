# run_python

Runs Python 3.14 for you, closed off: no internet, no files but those you name, nothing to install. It has numpy, pandas, sympy, matplotlib and Pillow, and for documents openpyxl, xlsxwriter, python-docx (`docx`), python-pptx (`pptx`), pypdf, fpdf2 (`fpdf`) and lxml.

## When
- Yes: real arithmetic (more than a glance), statistics, solving equations, checking a claim with numbers, working through a table, plotting data. Making or changing Excel, Word, PowerPoint and PDF files.
- No: what you can answer directly, showing the user how code works, anything that needs the internet, a server or a program on their computer. Say plainly that this isn't their machine.

## How
- `print` what you need. The last expression's value comes back too.
- Each run starts empty: variables, imports and files of the last one are gone. Put everything into one run.
- Files: `files: ["uploads/a.csv"]`. In the code each is there at its path, as it is: `pd.read_csv("uploads/a.csv")`.
- `files["uploads/a.csv"]` is its content, too: of a document its text, of a spreadsheet each sheet as text with tabs: `pd.read_csv(files["uploads/a.xlsx!Sheet1"], sep="\t")`.
- Pictures: leave a matplotlib figure open, or make a Pillow image the last value. The user sees them in the answer and can download them, so don't describe how to save them.

## Files for the user
- Save into `out/`: `out/budget.xlsx` becomes `budget.xlsx` in this chat, with a card to open and download it. What is saved elsewhere is gone after the run. Nothing is stored on any computer.
- The user's own files in `uploads/` never change. Save the changed copy under a plain name in `out/`. The same name again makes the next version.
- Only of a run that ended without an error: at most 10 files and 30 MB.

```python
import openpyxl
wb = openpyxl.load_workbook("uploads/budget.xlsx")
ws = wb["2027"]
print(len(ws._charts), len(ws._images))
ws["B4"], ws["B5"] = 1300, "=B4*12"
wb.save("out/budget.xlsx")
```

- Change a workbook with openpyxl, never by reading it with pandas and writing it again: that loses formats and formulas. pandas is fine for a new, plain table.
- Look first at what is in it. openpyxl keeps cells, formulas, formats, widths and merged cells. It loses shapes and text boxes, some charts and pictures, and what it doesn't know of pivot tables and newer Excel features. If there are any, tell the user before you change the file, or offer a new sheet as a separate file. An .xlsm needs `keep_vba=True`. Old .xls files can only be read.
- Formulas aren't worked out here: the cells have no values until Excel or LibreOffice opens the file. For the numbers in your answer, calculate them in Python. `load_workbook(..., data_only=True)` gives the values that Excel saved last; never save that one, its formulas are gone.
- Word: `docx.Document("uploads/a.docx")`. Change the text of a run (`paragraph.runs[0].text`) to keep its format; setting `paragraph.text` loses bold and links in it. Tracked changes and comments are easily missed.
- PDF: pypdf joins, splits, turns and fills in forms, and can't rewrite the text on a page. New ones with fpdf2; for letters beyond Western Europe (Greek, Polish, Cyrillic) add a font: `pdf.add_font("DejaVu", fname=matplotlib.get_data_path() + "/fonts/ttf/DejaVuSans.ttf")`. There is no font for Chinese, Japanese, Korean or emoji.
- Word, PowerPoint and Excel files can't be turned into PDF here, and you can't see how they look. Say so if the look matters; open the file again with the library to check what is in it.
- A text file is easier with `write`, unless the code works it out.

## Limits
15 seconds, about 350 MB of memory, 32 MB of files to work with, 50 KB or 2,000 lines of output, 4 pictures a run. Large workbooks are slow: 20,000 rows take about 10 seconds to open, change and save. Use `xlsxwriter` to write large new ones.

## When it fails
- An error in the code: read the last line of the traceback, fix it, run again.
- Too slow: use numpy or pandas instead of loops, or a smaller part, and say that it was a part.
- "Not available" or a long wait: others may be using it. Try once more, then answer without it and say so.
