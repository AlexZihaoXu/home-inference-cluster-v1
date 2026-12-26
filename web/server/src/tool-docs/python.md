# run_python

Runs Python 3.14 for you, closed off: no internet, no files but those you name, nothing to install. It has numpy, pandas, sympy, matplotlib and Pillow.

## When
- Yes: real arithmetic (more than a glance), statistics, solving equations, checking a claim with numbers, working through a table, plotting data.
- No: what you can answer directly, showing the user how code works, anything that needs the internet, a server or a program on their computer. Say plainly that this isn't their machine.

## How
- `print` what you need. The last expression's value comes back too.
- Each run starts empty: variables, imports and files of the last one are gone. Put everything into one run.
- Files: `files: ["uploads/a.csv"]`, and in the code `files["uploads/a.csv"]` is the content as bytes that can be read like an open file:

```python
import pandas as pd
df = pd.read_csv(files["uploads/a.csv"])
print(df.describe())
```

- A document gives its text. A spreadsheet gives each sheet as text with tabs: `pd.read_csv(files["uploads/a.xlsx!Sheet1"], sep="\t")`.
- Pictures: leave a matplotlib figure open, or make a Pillow image the last value. The user sees them in the answer and can download them, so don't describe how to save them.
- A text file you want to give the user: print it, then `write` it as a file.

## Limits
15 seconds, 512 MB of memory, 20 MB of files, 50 KB or 2,000 lines of output, 4 pictures a run.

## When it fails
- An error in the code: read the last line of the traceback, fix it, run again.
- Too slow: use numpy or pandas instead of loops, or a smaller part, and say that it was a part.
- "Not available" or a long wait: others may be using it. Try once more, then answer without it and say so.
