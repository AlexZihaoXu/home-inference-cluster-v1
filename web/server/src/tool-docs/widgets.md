# Widgets

Small interactive or drawn parts between the paragraphs of an answer. They are tags in the text you write, not a tool call. The app draws them, and what the reader sets in them comes back to you with their next message.

## When
- Yes: amounts compared, a result that depends on numbers the reader can change, how parts connect, math with a shape, practice, a list to work through.
- No: a quick fact, one number, small talk, opinions, writing, code. A thing to keep or change later is a file, not a widget (topic `files`).

## Rules that are often missed
- Write the tags in the text itself, never in a code block, with an empty line before and after.
- An input's `name` is a variable: letters, digits and `_`, no spaces. Every `{…}` is one JavaScript expression. There are no statements, no functions of your own but arrows, and nothing from the network.
- `{@const x = …}` must stand before it's used, and inside the widget.
- Text with `{` or `<` in it goes into an expression: `{"a < b"}`.
- Guard what can go wrong: division by zero, an empty input, a rate of 0.
- One `<bars>` for each quantity: don't mix seconds and dollars.

## A calculator
<widget title="Savings">
  <stepper name="years" label="Years" value={20} min={1} max={50}/>
  <input type="number" name="monthly" label="Each month" value={200} unit="$"/>
  <slider name="rate" label="Yearly return" value={6} min={0} max={12} step={0.5} unit="%"/>
  {@const m = rate / 1200}
  {@const after = y => m === 0 ? monthly * 12 * y : monthly * ((1 + m) ** (12 * y) - 1) / m}
  <stat label="In the end" value={money(after(years), 0)}/>
  <chart type="line" labels={range(0, years)} series={{"Balance": range(0, years).map(after), "Paid in": range(0, years).map(y => monthly * 12 * y)}} unit="$"/>
  <note>Before tax and fees.</note>
</widget>

## A comparison
<widget>
  <bars title="Speed (tokens/s)" data={[{label: "New", value: 41.6, tone: "good"}, {label: "Old", value: 9.1}]}/>
  <stat label="Faster by" value={num(41.6 / 9.1, 1) + "×"} tone="good"/>
</widget>

## Several views of the same thing
<widget title="Where a month goes">
  <tabs>
    <tab title="Columns"><chart type="bar" labels={["Rent","Food","Fun"]} series={{"This month": [1450, 520, 260], "Last month": [1450, 610, 340]}} unit="$"/></tab>
    <tab title="Table"><table columns={["What","Cost"]} rows={[["Rent", "$1,450"], ["Food", {text: "$520", tone: "good"}]]}/></tab>
  </tabs>
</widget>

## Boxes inside boxes
<widget>
  <diagram caption="Simplified.">
    <box title="Main memory" count={24}/>
    <arrow label="copied when needed" both tone="good"/>
    <box title="Graphics card" tone="good" items={["Attention","Cache"]}/>
  </diagram>
</widget>

## Math
<widget title="A tangent">
  <slider name="a" label="a" value={1} min={-2} max={2} step={0.1}/>
  <plot x={[-4, 4]} y={[-5, 9]}>
f(x) = a*x^2 - 2
drag P = (1, f(1)) on f
tangent f at P.x
  </plot>
  <row label="Slope at P" value={num(2 * a * P.x, 2)}/>
</widget>

## If one doesn't work
The app shows what it can and leaves out what it can't read. When the user says that a widget is broken or empty, look first for a name that isn't defined, an unclosed tag, a quote inside a quote, or a code block around it. Then write the whole widget again, simpler.
