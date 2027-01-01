# Sets up a coding agent on this computer (pi or opencode) with the models of the server this came from, updates that, or takes
# it out again.
#
# It asks for an API key, which agents to set up and whether to make a model their first one, and for pi three things more:
# whether to follow it from the server's web page, with which extras, and whether it may search the web. Then it writes to these
# files, and nowhere else. Whatever else is in them stays, and a file that was there before gets a dated copy beside it:
#   pi         ~\.pi\agent\auth.json (the key), models.json, and settings.json for the first model and the packages;
#              these are the folders hic-... there, hic-core and one for each extra, from @@ADDRESS@@/connect-pi.txt
#   opencode   ~\.local\share\opencode\SERVER.key (the key), ~\.config\opencode\opencode.json
# In all of them the server goes by its host name. It was inference-v1 at first: a setup from then gets the new name. The same
# goes for a model whose id has changed: what refers to it there gets the new one.
#
# Run again, it finds all that and offers to update or to remove it. A key from then is used again, and only ever sent to the
# server it was for. In the environment, NEW_KEY=1 makes it ask for another key, and REMOVE=1 goes straight to removing:
#   $env:REMOVE=1; irm @@ADDRESS@@/connect.ps1 | iex
#
# For Windows PowerShell 5.1 and PowerShell 7, with nothing else. connect.sh is the same for macOS and Linux: what one says and
# does, the other does too. Only ASCII in here, so that it also works saved as a file. All of it is one block, so a download
# that breaks off does nothing, and nothing of it stays in the session.
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $Address = '@@ADDRESS@@'
  $Product = '@@PRODUCT@@'
  $Id = '@@ID@@'
  $OldId = 'inference-v1'
  # Our package for pi, as this script expects it: hic-core, and its extras, each a package of its own beside it. Of each: Was, what it
  # was called before 1.25.0, when hic-core was hic; In, whether pi has it, under either name; On, whether pi gets it; Is, how it is
  # with its folder: none, ours, a link of somebody who works on it, or other, which isn't ours.
  $HicVersion = '@@VERSION@@'; $HicSha = '@@SHA@@'
  $Extras = @(
    @{ Name = 'hic-background-tasks'; Was = 'hic-background'; Title = 'Background commands'; Note = 'long ones go on while pi does something else' }
    @{ Name = 'hic-subagents'; Was = 'hic-agents'; Title = 'Subagents'; Note = 'agents that pi gives work to, also in workflows' }
    @{ Name = 'hic-cron'; Was = ''; Title = 'Scheduled jobs'; Note = 'pi checks things at set times or every few minutes' }
    @{ Name = 'hic-todos'; Was = ''; Title = 'To-do list'; Note = 'pi keeps one for longer work, and you see it' }
    @{ Name = 'hic-artifacts'; Was = ''; Title = 'Artifacts'; Note = 'pi publishes files to your artifacts when you ask' }
    @{ Name = 'hic-notify'; Was = ''; Title = 'Notifications'; Note = 'pi can notify your phone and computers' }
  )
  # Scheduled jobs are looked after by subagents: one needs the other.
  $Needy = 'hic-cron'; $Needed = 'hic-subagents'
  # What is in their folders, now or in a version before, and the folders in there from the inside out. Only these are ever taken out.
  $HicFiles = '@@FILES@@'.Split(' ')
  $HicFolders = '@@FOLDERS@@'.Split(' ')
  # Somebody else's package that lets pi search the web. Without a version here it isn't offered.
  $WebVersion = '0.49.0'; $WebBefore = '2026-12-18'
  $Agents = 'pi', 'opencode' # an agent is 0 or 1 in all lists about them
  $Esc = [string][char]27
  $Stopped = 'connect: stopped'
  $GaveUp = 'connect: gave up'
  $YourKey = 'your key'

  # ---- how it looks: docs/remote-sessions.md, "How it looks in a terminal" ----

  # NO_COLOR takes the colors away, a console that knows no escape sequences everything but plain text.
  $Fancy = $env:TERM -ne 'dumb' -and $Host.UI.SupportsVirtualTerminal
  function Style([string]$code, [bool]$color) { if (-not $Fancy -or ($color -and $env:NO_COLOR)) { '' } else { "$Esc[${code}m" } }
  $Accent = Style '38;5;173' $true; $Green = Style '32' $true; $Red = Style '31' $true; $Yellow = Style '33' $true
  $Bold = Style '1' $false; $Dim = Style '2' $false; $Off = Style '0' $false
  # The fonts of the old console window have no check mark or cross.
  $Modern = $env:WT_SESSION -or $env:TERM_PROGRAM -or $IsWindows -eq $false
  $Check = [string][char]$(if ($Modern) { 0x2713 } else { 0x221A })
  $Cross = [string][char]$(if ($Modern) { 0x2717 } else { 0x00D7 })
  $Pointer = [string][char]0x203A; $Dot = [string][char]0x2022; $NotPicked = [string][char]0x25CB
  $Arrow = [string][char]0x2192; $Dots = [string][char]0x2026; $UpDown = [string][char]0x2191 + [char]0x2193

  function Say([string]$text) { Write-Host $text }
  function Put([string]$text) { Write-Host $text -NoNewline }
  # An empty line, before the first answer only: they stand together.
  function Gap { if ($Now.Gap) { Say ''; $Now.Gap = $false } }
  # A text in lines of at most so many characters.
  function Wrap([string]$text, [int]$most) {
    $line = $null
    foreach ($word in $text.Split(' ')) {
      if ($null -eq $line) { $line = $word }
      elseif ($line.Length + $word.Length + 1 -gt $most) { $line; $line = $word } else { $line += " $word" }
    }
    $line
  }
  # A text with a color, from a column on.
  function Tell([string]$color, [string]$text, [int]$at) { foreach ($line in Wrap $text ($Wide - $at)) { Say "$(' ' * $at)$color$line$Off" } }
  function Hint([string]$text, [int]$at = 2) { Tell $Dim $text $at }
  function Title([string]$text) { Say "`n  $Bold$text$Off" }
  # One line of a list: what doesn't fit goes on two further.
  function Item([string]$text) { Say "  $(@(Wrap $text ($Wide - 4)) -join "`n    ")" }
  # A line with a mark in the first column.
  function Marked([string]$color, [string]$mark, [string]$text) { Gap; Say "  $color$mark$Off $(@(Wrap $text ($Wide - 4)) -join "`n    ")" }
  function Good([string]$text) { Marked $Green $Check $text }
  function Bad([string]$text) { Marked $Red $Cross $text }
  function NotNow([string]$text) { Marked $Yellow $NotPicked $text }
  function GiveUp([string]$text) { if (-not $Now.Gap) { Say '' }; Bad $text; Say ''; throw $GaveUp }
  # What was answered: its name, and the answer beside it. $whole: it's one line as it is.
  function Answered([string]$name, [string]$answer, [bool]$whole) {
    Gap
    $lines = @(if ($whole) { $answer } else { Wrap $answer ($Wide - $Values) })
    if ($Values -eq 4 -and ($whole -or $answer.Length + 18 -gt $Cols)) { Say "  $Green$Check$Off $name"; foreach ($line in $lines) { Say "    $line" }; return }
    Say "  $Green$Check$Off $($name.PadRight(13))$($lines -join "`n$(' ' * $Values)")"
  }
  # Rows of two columns, as lines. Where one doesn't fit, all have the right one below.
  function Columns($table, [int]$at, [string]$mark) {
    $room = $Cols - $at - 1
    # Of a path that is too long, its end says more.
    $left = @($table | ForEach-Object { $t = [string]$_[0]; if ($t.Length -gt $room) { $Dots + $t.Substring($t.Length - $room + 1) } else { $t } })
    $wide = Longest $left
    $below = @($table | Where-Object { $wide + ([string]$_[1]).Length + $at + 3 -gt $Cols }).Count -gt 0
    $start = if ($mark) { "$(' ' * ($at - 2))$Green$mark$Off " } else { ' ' * $at }
    for ($i = 0; $i -lt $left.Count; $i++) {
      $right = [string]@($table)[$i][1]
      if (-not $below) { "$start$($left[$i].PadRight($wide))   $Dim$right$Off"; continue }
      "$start$($left[$i])"
      $under = $at + $(if ($mark) { 0 } else { 2 })
      if ($right) { foreach ($line in Wrap $right ($Wide - $under)) { "$(' ' * $under)$Dim$line$Off" } }
    }
  }
  function Short([string]$path) { if ($path.StartsWith($UserHome + [IO.Path]::DirectorySeparatorChar, 'OrdinalIgnoreCase')) { '~' + $path.Substring($UserHome.Length) } else { $path } }
  # 307200 as 307,200.
  function Number($n) { ([decimal]$n).ToString('N0', [Globalization.CultureInfo]::InvariantCulture) }
  # At most this long.
  function Fit([string]$text, [int]$most) { if ($text.Length -gt $most) { $text.Substring(0, $most - 1) + $Dots } else { $text } }
  function Longest([string[]]$texts) { [int]($texts | Measure-Object -Property Length -Maximum).Maximum }
  function CountModels { if ($Models.Count -eq 1) { '1 model' } else { "$($Models.Count) models" } }

  function Header {
    $Now.Gap = $true
    if ($Cols -lt 48) { Say "`n  $Bold$Product$Off`n  Set up your coding agent"; return }
    $full = [string][char]0x2588; $top = [string][char]0x2580; $low = [string][char]0x2584
    $face = ' l########l ', '####t##t####', '#### ## ####', '############', ' t########t '
    $beside = '', "$Bold$Product$Off", 'Set up your coding agent', "$Dim$(Fit $Address ($Cols - 18))$Off", ''
    Say ''
    for ($i = 0; $i -lt $face.Count; $i++) { Say "  $Accent$($face[$i].Replace('#', $full).Replace('t', $top).Replace('l', $low))$Off   $($beside[$i])" }
  }

  # ---- the keyboard ----

  function ReadKey {
    # Ctrl+C comes as a key here, so that it can't end this in the middle of a line that is being drawn.
    [Console]::TreatControlCAsInput = $true
    try { $k = [Console]::ReadKey($true) } finally { [Console]::TreatControlCAsInput = $false }
    if ($k.Key -eq 'C' -and ($k.Modifiers -band [ConsoleModifiers]::Control)) { throw $Stopped }
    $k
  }
  # What was typed or pasted before the question was there doesn't answer it.
  function ForgetKeys { while ([Console]::KeyAvailable) { [void][Console]::ReadKey($true) } }

  # A line of text. Hidden: a dot for each character, up to 32. (Read-Host can't be ended by Ctrl+C in order.)
  function ReadText([string]$ask, [bool]$hidden) {
    ForgetKeys
    $text = ''
    if (-not $Fancy) { Put $ask }
    while ($true) {
      if ($Fancy) { Put "`r$ask$(if ($hidden) { $Dot * [Math]::Min($text.Length, 32) } else { $text })$Esc[K" }
      $k = ReadKey
      $typed = ''
      if ($k.Key -eq 'Enter') { break }
      if ($k.Key -eq 'Backspace') { if ($text) { $text = $text.Substring(0, $text.Length - 1); if (-not $Fancy -and -not $hidden) { Put "`b `b" } } }
      elseif ([int]$k.KeyChar -eq 21) { $text = '' }
      elseif ([int]$k.KeyChar -eq 22) { $typed = "$(Get-Clipboard -ErrorAction SilentlyContinue)".Trim() } # Ctrl+V, where the window doesn't paste by itself
      elseif ([int]$k.KeyChar -ge 32) { $typed = [string]$k.KeyChar }
      $text += $typed
      if (-not $Fancy -and -not $hidden) { Put $typed }
    }
    if ($Fancy) { Put "`r$Esc[K" } else { Say '' }
    $text
  }

  # ---- a question: a block of lines that goes when it's answered ----

  # Begins one, in $Now.Block: a title, something beside it, and what there is to know, in lines of their own. A line there that
  # begins with "! " is about something that didn't work, one with "= " is as it should look.
  function Block([string]$title, [string]$beside, [string[]]$texts) {
    $lines = @('') + @(Wrap $title ($Wide - 2) | ForEach-Object { "  $Bold$_$Off" })
    if ($beside) { if ($title.Length + $beside.Length + 4 -gt $Wide) { $lines += "  $Dim$beside$Off" } else { $lines[-1] += "  $Dim$beside$Off" } }
    foreach ($text in $texts) {
      if ($text.StartsWith('= ')) { $lines += $text.Substring(2) }
      elseif ($text.StartsWith('! ')) { $mark = "  $Red$Cross$Off "; foreach ($line in Wrap $text.Substring(2) ($Wide - 4)) { $lines += "$mark$line"; $mark = '    ' } }
      else { foreach ($line in Wrap $text ($Wide - 2)) { $lines += "  $Dim$line$Off" } }
    }
    $Now.Block = $lines
  }
  function DrawBlock { foreach ($line in $Now.Block) { Say $(if ($Fancy) { "$line$Esc[K" } else { $line }) } }
  function EraseBlock { if ($Fancy) { Put "$Esc[$($Now.Block.Count)A`r$Esc[J" } }

  # Chooses among the labels, with notes beside them, beginning at row $at, below what Block has begun. Gives the picked rows
  # ($many, and with $none it may be nothing), or the row.
  function Menu([bool]$many, [string[]]$labels, [string[]]$notes, [bool[]]$on, [int]$at, [bool]$none) {
    if ($Now.Block.Count -gt 2) { $Now.Block += '' }
    $top = $Now.Block
    $n = $labels.Count; $wide = Longest $labels
    $below = $false
    foreach ($note in $notes) { if ($note -and $wide + $note.Length + 10 -gt $Cols) { $below = $true } }
    if (-not $Fancy -or $top.Count + $n * $(if ($below) { 2 } else { 1 }) + 2 -gt $Rows) { return MenuPlain $many $labels $notes $on $at $none }
    ForgetKeys
    Put "$Esc[?25l"
    $drawn = $false; $warn = ''; $Now.Said = ''
    while ($true) {
      if ($drawn) { Put "$Esc[$($Now.Block.Count)A`r" }
      $drawn = $true
      $lines = @($top)
      for ($i = 0; $i -lt $n; $i++) {
        $row = if ($i -eq $at) { "  $Accent$Pointer " } else { '    ' }
        if ($many) { $row += if ($on[$i]) { "$Green$Check$Off " } else { "$Off$Dim$NotPicked$Off " }; if ($i -eq $at) { $row += $Accent } }
        if (-not $below) { $lines += "$row$($labels[$i].PadRight($wide))$Off   $Dim$($notes[$i])$Off"; continue }
        $lines += "$row$(Fit $labels[$i] ($Cols - 7))$Off"
        if ($notes[$i]) { $lines += "      $Dim$(Fit $notes[$i] ($Cols - 7))$Off" }
      }
      $lines += if ($warn) { "  $Red$Cross$Off $warn" } elseif ($Now.Said) { "  $(Fit $Now.Said ($Cols - 3))" } elseif ($many) { "  $Dim$UpDown move, Space picks, Enter goes on$Off" } else { "  $Dim$UpDown choose, Enter goes on$Off" }
      $warn = ''; $Now.Said = ''
      $Now.Block = $lines
      DrawBlock
      $k = ReadKey
      if ($k.Key -eq 'UpArrow' -or $k.KeyChar -ceq 'k') { $at = ($at + $n - 1) % $n }
      elseif ($k.Key -eq 'DownArrow' -or $k.KeyChar -ceq 'j') { $at = ($at + 1) % $n }
      elseif ($many -and $k.Key -eq 'Spacebar') { $on[$at] = -not $on[$at]; if ($none) { InPairs $on $labels $at } }
      elseif ($k.Key -eq 'Enter') { if (-not $many -or $none -or $on -contains $true) { break } else { $warn = 'Pick at least one with Space' } }
    }
    EraseBlock
    Put "$Esc[?25h"
    if ($many) { for ($i = 0; $i -lt $n; $i++) { if ($on[$i]) { $i } } } else { $at }
  }

  # Of the rows in $Now.Pair the first needs the second, so it's never picked alone. $at: the row that was just changed; the other
  # one follows it, and $Now.Said says so.
  function InPairs([bool[]]$on, [string[]]$labels, [int]$at) {
    if (-not $Now.Pair) { return }
    $needy, $needed = $Now.Pair
    if (-not $on[$needy] -or $on[$needed]) { return }
    if ($at -eq $needed) { $on[$needy] = $false; $Now.Said = "$($labels[$needy]) need $($labels[$needed]): both out" }
    else { $on[$needed] = $true; $Now.Said = "$($labels[$needy]) need $($labels[$needed]): both in" }
  }

  # The same for a console that can't move the cursor, by number.
  function MenuPlain([bool]$many, [string[]]$labels, [string[]]$notes, [bool[]]$on, [int]$at, [bool]$none) {
    $current = @(if ($many) { for ($i = 0; $i -lt $labels.Count; $i++) { if ($on[$i]) { $i + 1 } } } else { $at + 1 })
    DrawBlock
    $wide = Longest $labels
    for ($i = 0; $i -lt $labels.Count; $i++) {
      $number = "$($i + 1)".PadLeft("$($labels.Count)".Length)
      if (-not $notes[$i]) { Say "  $number  $($labels[$i])" }
      elseif ($wide + $notes[$i].Length + 9 -le $Cols) { Say "  $number  $($labels[$i].PadRight($wide))   $($notes[$i])" }
      else { Say "  $number  $($labels[$i])`n     $($notes[$i])" }
    }
    while ($true) {
      $answer = ReadText "  $(if ($none) { 'Numbers, with spaces between them, or 0 for none' } elseif ($many) { 'Numbers, with spaces between them' } else { 'Number' })$(if ($current) { " [$($current -join ' ')]" }): " $false
      if (-not $answer) { $answer = $current -join ' ' }
      if ($none -and (-not $answer -or $answer -eq '0')) { return }
      $rows = @([regex]::Matches($answer, '\d{1,3}') | ForEach-Object { [int]$_.Value - 1 } | Where-Object { $_ -ge 0 -and $_ -lt $labels.Count } | Select-Object -Unique)
      if ($rows.Count) { if ($many) { return $rows } else { return $rows[0] } }
    }
  }
  # Yes or no, beginning with one of them.
  function YesNo([bool]$yes) { 0 -eq (Menu $false ('Yes', 'No') ('', '') @() $(if ($yes) { 0 } else { 1 })) }

  # ---- the server ----

  # Its answer: a status (0: not reached) and a text.
  function AskServer([string]$path) {
    try {
      $r = Invoke-WebRequest -UseBasicParsing -Uri "$Address$path" -Headers @{ Authorization = "Bearer $($Now.ApiKey)" } -TimeoutSec 30
      return @{ Status = [int]$r.StatusCode; Text = [string]$r.Content }
    } catch {
      $problem = $_
      $status = 0
      if ($problem.Exception.PSObject.Properties['Response'] -and $problem.Exception.Response) { $status = [int]$problem.Exception.Response.StatusCode }
      $text = if ($status -eq 401) { "This API key doesn't work. It may have been deleted." } else { "The server answered with an error ($status). Try again later." }
      if ($problem.ErrorDetails -and $problem.ErrorDetails.Message -match '"message"\s*:\s*"((?:[^"\\]|\\.)*)"') { $text = [regex]::Unescape($Matches[1]) -replace '\p{C}', '' }
      return @{ Status = $status; Text = $text }
    }
  }
  function Settings([string]$path) {
    $a = AskServer $path
    if ($a.Status -eq 0) { GiveUp "Can't reach $Address any more. Nothing was changed." }
    if ($a.Status -ne 200) { GiveUp $a.Text }
    $a.Text
  }

  # ---- JSON, as text: what isn't ours stays as it's written, to the last space ----
  # (ConvertFrom-Json and ConvertTo-Json would change dates, large numbers and how it's laid out, and lose comments.)

  $JsonParts = '(?:(?<text>"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*")|(?<other>-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?(?![0-9A-Za-z.+-])|true\b|false\b|null\b)|(?<mark>[{}\[\],:]))'
  $JsonToken = [regex]('\G[ \t\r\n]*' + $JsonParts)
  $LooseToken = [regex]('\G(?:[ \t\r\n]|//[^\n]*|/\*[\s\S]*?\*/)*' + $JsonParts) # with comments
  $NotJson = 'connect: not JSON'

  # The value at $p.At: where it begins and ends, and an object's members or a list's items. With $p.Loose, comments and a comma
  # after the last one are fine.
  function ReadValue($p, [int]$depth) {
    $t = NextToken $p
    $v = @{ Start = $t.At; End = $p.At; Members = $null; Items = $null; Text = $t.Text; IsText = $t.IsText }
    if ($t.Mark -eq '') { return $v }
    if ($depth -gt 200 -or ($t.Mark -ne '{' -and $t.Mark -ne '[')) { throw $NotJson }
    $object = $t.Mark -eq '{'
    $close = if ($object) { '}' } else { ']' }
    $members = New-Object Collections.ArrayList
    $items = New-Object Collections.ArrayList
    $before = $p.At
    if ((NextToken $p).Mark -ne $close) {
      $p.At = $before
      do {
        if ($object) {
          $key = NextToken $p
          $keyAt = $key.At + 1
          if (-not $key.IsText -or (NextToken $p).Mark -ne ':') { throw $NotJson }
        }
        $value = ReadValue $p ($depth + 1)
        if ($object) { [void]$members.Add(@{ Key = [regex]::Unescape($key.Text.Substring(1, $key.Text.Length - 2)); KeyAt = $keyAt; KeyEnd = $keyAt + $key.Text.Length - 2; Value = $value }) } else { [void]$items.Add($value) }
        $after = (NextToken $p).Mark
        if ($p.Loose -and $after -eq ',') { $before = $p.At; if ((NextToken $p).Mark -eq $close) { $after = $close } else { $p.At = $before } }
      } while ($after -eq ',')
      if ($after -ne $close) { throw $NotJson }
    }
    $v.End = $p.At
    if ($object) { $v.Members = $members } else { $v.Items = $items }
    $v
  }
  function NextToken($p) {
    $m = $(if ($p.Loose) { $LooseToken } else { $JsonToken }).Match($p.Text, $p.At)
    if (-not $m.Success) { throw $NotJson }
    $p.At = $m.Index + $m.Length
    $g = if ($m.Groups['text'].Success) { $m.Groups['text'] } elseif ($m.Groups['other'].Success) { $m.Groups['other'] } else { $m.Groups['mark'] }
    @{ At = $g.Index; Text = $g.Value; Mark = $m.Groups['mark'].Value; IsText = $m.Groups['text'].Success }
  }
  function ReadObject([string]$text, [bool]$loose) {
    $p = @{ Text = $text; At = 0; Loose = $loose }
    $v = ReadValue $p 0
    $rest = $text.Substring($p.At)
    if ($loose) { $rest = $rest -replace '//[^\n]*|/\*[\s\S]*?\*/', '' }
    if ($null -eq $v.Members -or $rest.Trim(" `t`r`n".ToCharArray())) { throw $NotJson }
    $v
  }
  function Member($object, [string]$key) { if ($object -and $null -ne $object.Members) { $object.Members | Where-Object { $_.Key -ceq $key } | Select-Object -Last 1 } }
  function Inside($object, [string[]]$path) { foreach ($key in $path) { $object = (Member $object $key).Value }; $object }
  # A value without what is between its parts: the same for the same content, however it is laid out.
  function Tight($v) {
    if ($null -ne $v.Members) { '{' + (@($v.Members | ForEach-Object { """$($_.Key)"":$(Tight $_.Value)" }) -join ',') + '}' }
    elseif ($null -ne $v.Items) { '[' + (@($v.Items | ForEach-Object { Tight $_ }) -join ',') + ']' }
    else { $v.Text }
  }
  # What a text or a number says; nothing for anything else.
  function Plain($v) { if ($v -and $v.IsText) { [regex]::Unescape($v.Text.Substring(1, $v.Text.Length - 2)) -replace '\p{C}', ' ' } elseif ($v -and $null -eq $v.Members -and $null -eq $v.Items) { $v.Text } else { '' } }

  # Which package of ours an entry of pi's packages is: the folder of that name beside its settings, however that is written. Nothing
  # when it is none.
  function SourceOf($v) { if ($v.IsText) { Plain $v } else { Plain (Inside $v 'source') } }
  function WhichOfUs([string]$from) {
    if (-not $from -or $from -match '^(npm|git|github|https?|ssh|builtin):') { return }
    try { $path = [IO.Path]::GetFullPath([IO.Path]::Combine($PiFolder, ($from -replace '^~(?=[\\/])', $UserHome.Replace('$', '$$')))).TrimEnd('\', '/') } catch { return }
    foreach ($name in $Hic.Ours) { if ([string]::Equals($path, (Join-Path $PiFolder $name), $(if ($IsWindows -eq $false) { 'Ordinal' } else { 'OrdinalIgnoreCase' }))) { return $name } }
  }

  # What a file has of ours, or of the part with another name: address, key, first model and models. Nothing of what can't be
  # read.
  function Facts([string]$text, [string]$name = $Id) {
    $f = @{ Address = ''; ApiKey = ''; Default = ''; Models = @(); Entries = @(); Web = ''; Npm = $false; Name = ''; Version = ''; Asked = ''; Device = ''; Of = '' }
    try { $top = ReadObject $text $true } catch { return $f }
    $list = Inside $top 'packages'
    if ($list -and $null -ne $list.Items) {
      foreach ($item in $list.Items) {
        $from = SourceOf $item
        $f.Entries += @(WhichOfUs $from)
        if ($from -match '(^|[\\/:])pi-web-access([@#\\/.]|$)') { $f.Web = $from }
      }
    }
    $f.Npm = [bool](Inside $top 'npmCommand'); $f.Name = Plain (Inside $top 'name'); $f.Version = Plain (Inside $top 'version'); $f.Of = Plain (Inside $top 'provider'); $f.Asked = Plain (Inside $top 'web'); $f.Device = Plain (Inside $top 'device')
    $f.ApiKey = Plain (Inside $top $name, 'key')
    $takes = { param($list) if ($list -and $null -ne $list.Items -and @($list.Items | Where-Object { (Plain $_) -ceq 'image' }).Count) { 'pictures' } else { 'text' } }
    # The names of the thinking levels; those with null there are not.
    $prices = { param($m, [string]$cached) @(foreach ($n in 'input', $cached, 'output') { $p = Plain (Inside $m 'cost', $n); if ($p) { $p } else { '0' } }) }
    $levels = { param($map) $used = @(if ($map -and $map.Members) { $map.Members | Where-Object { $_.Value.Text -cne 'null' } | ForEach-Object { if ($_.Key -ceq 'none') { 'off' } else { $_.Key } } }); if ($used.Count) { $used -join ', ' } else { 'none' } }
    $pi = Inside $top 'providers', $name
    if ($pi) {
      $f.Address = Plain (Inside $pi 'baseUrl')
      $list = Inside $pi 'models'
      if ($list -and $null -ne $list.Items) {
        $f.Models = @($list.Items | ForEach-Object { @{ Id = Plain (Inside $_ 'id'); Name = Plain (Inside $_ 'name'); Context = Plain (Inside $_ 'contextWindow'); Answer = Plain (Inside $_ 'maxTokens'); Takes = & $takes (Inside $_ 'input'); Levels = & $levels (Inside $_ 'thinkingLevelMap'); Prices = & $prices $_ 'cacheRead' } })
      }
    }
    $opencode = Inside $top 'provider', $name
    if ($opencode) {
      $f.Address = Plain (Inside $opencode 'options', 'baseURL')
      $list = Inside $opencode 'models'
      if ($list -and $null -ne $list.Members) {
        $f.Models = @($list.Members | ForEach-Object { @{ Id = $_.Key; Name = Plain (Inside $_.Value 'name'); Context = Plain (Inside $_.Value 'limit', 'context'); Answer = Plain (Inside $_.Value 'limit', 'output'); Takes = & $takes (Inside $_.Value 'modalities', 'input'); Levels = & $levels (Inside $_.Value 'variants'); Prices = & $prices $_.Value 'cache_read' } })
      }
    }
    foreach ($m in $f.Models) { if (-not $m.Name) { $m.Name = $m.Id }; foreach ($n in 'Context', 'Answer') { if ($m[$n] -notmatch '^\d{1,15}$') { $m[$n] = '0' } } }
    if (Plain (Inside $top 'defaultModel')) { $f.Default = "$(Plain (Inside $top 'defaultProvider'))/$(Plain (Inside $top 'defaultModel'))" }
    if (Plain (Inside $top 'model')) { $f.Default = Plain (Inside $top 'model') }
    $f
  }
  function FactsOf([string]$file, [string]$name) { try { Facts ([IO.File]::ReadAllText($file)) $name } catch { Facts '' } }

  # What is different between two of them: what sort of change, and the change in words. Nothing when none of it was ours before.
  function Changes($old, $new) {
    if ((-not $old.Address -and $new.Address) -or (-not $old.ApiKey -and $new.ApiKey)) { return }
    $all = @(
      if ($new.ApiKey -cne $old.ApiKey) { @{ Sort = 'new key'; Text = "new key, $(Ending $new.ApiKey)" } }
      if ($new.Address -cne $old.Address) { @{ Sort = 'new address'; Text = "new address: $($new.Address -replace '/v1$', '')" } }
      foreach ($m in $new.Models) {
        $of = if ($new.Models.Count -gt 1) { "$($m.Name): " } else { '' }
        $was = $old.Models | Where-Object { (IdNow $_.Id) -ceq $m.Id } | Select-Object -First 1
        if (-not $was) { @{ Sort = 'models'; Text = "model added: $($m.Name), $(Number $m.Context) tokens of context" }; continue }
        if ($was.Id -cne $m.Id) { @{ Sort = 'names'; Text = "model renamed: $($was.Id) $Arrow $($m.Id)" } }
        elseif ($was.Name -cne $m.Name) { @{ Sort = 'names'; Text = "model renamed: $($was.Name) $Arrow $($m.Name)" } }
        if ($was.Context -ne $m.Context) { @{ Sort = 'context'; Text = "${of}context $(Number $was.Context) $Arrow $(Number $m.Context)" } }
        if ($was.Answer -ne $m.Answer) { @{ Sort = 'longest answer'; Text = "${of}longest answer $(Number $was.Answer) $Arrow $(Number $m.Answer)" } }
        if ($was.Takes -ne $m.Takes) { @{ Sort = 'pictures'; Text = "$of$(if ($m.Takes -eq 'pictures') { 'reads pictures now' } else { 'no longer reads pictures' })" } }
        if ($was.Levels -cne $m.Levels) { @{ Sort = 'thinking levels'; Text = "${of}thinking levels: $($m.Levels)" } }
        if ("$($was.Prices)" -cne "$($m.Prices)") { @{ Sort = 'prices'; Text = "$of$(if ("$($m.Prices)" -ne '0 0 0') { 'prices for a million tokens: ${0} in, ${1} cached, ${2} out' -f $m.Prices } else { 'no prices any more' })" } }
      }
      if ($new.Models.Count) { foreach ($m in $old.Models) { if (@($new.Models | ForEach-Object { $_.Id }) -cnotcontains (IdNow $m.Id)) { @{ Sort = 'models'; Text = "model removed: $($m.Name)" } } } }
      if ($new.Default -and $new.Default -cne (DefaultNow $old.Default)) { @{ Sort = 'first model'; Text = "first model $(if ($old.Default) { "$(Named $old.Default) $Arrow " })$(Named $new.Default)" } }
    )
    if (-not $all.Count -and $new.Address) { $all = @(@{ Sort = 'other settings'; Text = 'other settings of the models' }) }
    $all
  }
  # The id a model of ours has now, and a reference to one with it.
  function IdNow([string]$had) { foreach ($m in $Models) { if ($m.Others -ccontains $had) { return $m.Id } }; $had }
  function DefaultNow([string]$default) { if ($default.StartsWith("$Id/", 'Ordinal')) { "$Id/$(IdNow $default.Substring($Id.Length + 1))" } else { $default } }
  # The row of a model of ours, from what a setting has: PROVIDER/its-id. -1: none of them.
  function RowOf([string]$default) { for ($i = 0; $i -lt $Models.Count; $i++) { if ("$Id/$($Models[$i].Id)" -ceq $default) { return $i } }; -1 }
  function Named([string]$default) { $default = DefaultNow $default; $row = RowOf $default; if ($row -ge 0) { $Models[$row].Name } elseif ($default.StartsWith("$Id/")) { $default.Substring($Id.Length + 1) } else { $default } }

  # $text with $value (JSON, as in our settings) at $path.
  function SetValue([string]$text, [string[]]$path, [string]$value) {
    $line = if ($text.Contains("`r`n")) { "`r`n" } else { "`n" }
    # As far as its first line inside is from the edge; two spaces when it is all on one line.
    $tab = if ($text -match '^[ \t\r\n]*\{[ \t\r\n]*\n([ \t]+)"') { $Matches[1] } else { '  ' }
    $value = $value.Replace("`r`n", "`n")
    if ($tab -ne '  ') { $value = [regex]::Replace($value, '(?m)^(?:  )+', { param($m) $tab * ($m.Length / 2) }.GetNewClosure()) }
    $value = $value.Replace("`n", $line)
    $at = ReadObject $text
    for ($i = 0; $i -lt $path.Count; $i++) {
      $found = Member $at $path[$i]
      if (-not $found) { break }
      if ($i -eq $path.Count - 1) { return $text.Substring(0, $found.Value.Start) + $value + $text.Substring($found.Value.End) }
      $at = $found.Value
      if ($null -eq $at.Members) { throw $NotJson }
    }
    # The rest of the path isn't there yet.
    $new = "$line$($tab * ($i + 1))""$($path[$i])"": "
    for ($k = $i + 1; $k -lt $path.Count; $k++) { $new += "{$line$($tab * ($k + 1))""$($path[$k])"": " }
    $new += $value
    for ($k = $path.Count - 1; $k -gt $i; $k--) { $new += "$line$($tab * $k)}" }
    if ($at.Members.Count) {
      $end = $at.Members[$at.Members.Count - 1].Value.End
      if (-not $text.Substring($end, $at.End - $end).Contains("`n")) { $new += "$line$($tab * $i)" }
      return $text.Substring(0, $end) + ',' + $new + $text.Substring($end)
    }
    $text.Substring(0, $at.Start) + "{$new$line$($tab * $i)}" + $text.Substring($at.End)
  }
  # Gives what is called $OldId the name $Id, where these agents have such names: our part itself, and what refers to it or to one
  # of its models. Where both names have a part, the one with the old name goes. And gives our models, wherever that refers to them,
  # the ids they have now. And the entries of our packages the names of now, by $Hic.Swap. With $loose it reads comments too, and only finds out whether there is something to rename. What is new
  # goes to $Now.Renamed.
  function Rename([string]$text, [int]$agent, [bool]$loose) {
    $Now.Renamed = @()
    if (-not $text.Trim()) { return $text }
    $edits = New-Object Collections.ArrayList
    $s = @{ Text = $text; Old = $Move[$agent]; Models = -not $Stays[$agent] }
    $top = ReadObject $text $loose
    $s.First = @(@($Id) + @(if ($s.Old) { $OldId })) -ccontains (Plain (Inside $top 'defaultProvider'))
    FindOld $top '' $edits $s
    if (@($edits | Where-Object { -not $_.Model -and -not $_.Package }).Count) { $Now.Renamed += @{ Sort = 'new name'; Text = "new name: $OldId $Arrow $Id" } }
    foreach ($m in $Models) { foreach ($had in $m.Others) { if (@($edits | Where-Object { $_.Model -ceq $had }).Count) { $Now.Renamed += @{ Sort = 'names'; Text = "model renamed: $had $Arrow $($m.Id)" } } } }
    foreach ($e in $edits) { if ($e.Package -and ($loose -or $e.Package -cne 'hic')) { $Now.Renamed += @{ Sort = 'the packages'; Text = "package renamed: $($e.Package) $Arrow $($e.New)" } } }
    if ($loose -and $edits.Count) { throw $NotJson }
    for ($i = $edits.Count - 1; $i -ge 0; $i--) { $text = $text.Substring(0, $edits[$i].At) + $edits[$i].New + $text.Substring($edits[$i].To) }
    $text
  }
  # The id of a model from one place in $s.Text to another, also with how much it thinks behind it. As a key in an object, unless
  # that has the new one too.
  function ModelId([int]$at, [int]$end, $among, $edits, $s) {
    if (-not $s.Models) { return }
    $raw = $s.Text.Substring($at, $end - $at)
    foreach ($part in $raw, ($raw -replace '[:#][^:#/]*$', '')) {
      $had = [regex]::Unescape($part); $new = IdNow $had
      if ($new -ceq $had) { continue }
      if ($new -notmatch '["\\]' -and -not ($among -and (Member $among "$Id/$new"))) { [void]$edits.Add(@{ At = $at; To = $at + $part.Length; New = $new; Model = $had }) }
      return
    }
  }
  # PROVIDER/its-id, or only the first, from a place in $s.Text to another.
  function Reference([int]$at, [int]$end, $among, $edits, $s) {
    $raw = $s.Text.Substring($at, $end - $at)
    foreach ($name in @(if ($s.Old) { $OldId }) + $Id) {
      if ($raw -cnotmatch "^$([regex]::Escape($name))(\\?/|$)") { continue }
      if ($name -cne $Id) { [void]$edits.Add(@{ At = $at; To = $at + $name.Length; New = $Id }) }
      if ($raw.Length -gt $name.Length) { ModelId ($at + $Matches[0].Length) $end $among $edits $s }
      return
    }
  }
  function FindOld($v, [string]$path, $edits, $s) {
    $n = $OldId.Length
    if ($path -ceq '/packages' -and $null -ne $v.Items) {
      foreach ($item in $v.Items) {
        $name = WhichOfUs (SourceOf $item)
        if (-not $name -or -not $Hic.Swap[$name]) { continue }
        $from = if ($item.IsText) { $item } else { Inside $item 'source' }
        [void]$edits.Add(@{ At = $from.Start + 1; To = $from.End - 1; New = $Hic.Swap[$name]; Package = $name })
      }
    }
    elseif ($null -ne $v.Items) { foreach ($item in $v.Items) { FindOld $item "$path/" $edits $s } }
    elseif ($null -eq $v.Members) {
      if (-not $v.IsText) { return }
      if ($path -ceq '/defaultModel') { if ($s.First) { ModelId ($v.Start + 1) ($v.End - 1) $null $edits $s } }
      elseif ($path -cmatch $(if ((Plain $v).Contains('/')) { '^/(model|small_model|enabledModels/|(agents?|mode|commands?)/[^/]*/model)$' } else { '^/(defaultProvider|(enabled|disabled)_providers/)$' })) { Reference ($v.Start + 1) ($v.End - 1) $null $edits $s }
    } else {
      $all = $v.Members
      for ($i = 0; $i -lt $all.Count; $i++) {
        $m = $all[$i]
        if ($s.Old -and $m.Key -ceq $OldId -and $null -ne $m.Value.Members -and $path -cmatch '^(/providers?)?$') {
          if (-not (Member $v $Id)) { [void]$edits.Add(@{ At = $m.KeyAt; To = $m.KeyAt + $n; New = $Id }) }
          elseif ($i -lt $all.Count - 1) { [void]$edits.Add(@{ At = $m.KeyAt - 1; To = $all[$i + 1].KeyAt - 1; New = '' }) }
          else { [void]$edits.Add(@{ At = $all[$i - 1].Value.End; To = $m.Value.End; New = '' }) }
          continue
        }
        if ($path -cmatch '^/(modelThinkingLevels|compaction/modelOverrides)$') { Reference $m.KeyAt $m.KeyEnd $v $edits $s }
        FindOld $m.Value "$path/$($m.Key.Replace('/', '|'))" $edits $s
      }
    }
  }

  # What is ours, in words, of a member of an object or a list; nothing for anything else. $s.First: whether the first model is one
  # of ours. $s.Only: only these packages of ours count.
  function OfUs([string]$path, $m, $s) {
    $v = $m.Value; $key = $m.Key; $of = "$($s.Name)/"
    if ($path -ceq '/packages') { $name = WhichOfUs (SourceOf $v); if ($name -and $(if ($s.Only) { $s.Only -ccontains $name } else { -not $Hic.Other })) { return $(if ($s.Several) { 'the packages' } else { 'the package' }) } }
    if (-not $s.Only) {
      $text = if ($v.IsText) { Plain $v } else { '' }
      if ($path -cmatch '^(/providers?)?$' -and $key -ceq $s.Name -and $null -ne $v.Members) {
        if (-not $path) { return 'your key' }
        $list = Inside $v 'models'; $n = 0
        if ($list -and $null -ne $list.Members) { $n = $list.Members.Count } elseif ($list -and $null -ne $list.Items) { $n = $list.Items.Count }
        return $(if ($n -eq 1) { '1 model' } elseif ($n) { "$n models" } else { 'the provider' })
      }
      if (-not $path -and $s.First -and ($key -ceq 'defaultProvider' -or $key -ceq 'defaultModel')) { return 'first model' }
      if ($text.StartsWith($of, 'Ordinal')) {
        if (-not $path -and $key -ceq 'model') { return 'first model' }
        if (-not $path -and $key -ceq 'small_model') { return 'small model' }
        if ($path -ceq '/enabledModels') { return 'choices for its models' }
        if ($key -ceq 'model' -and $path -cmatch '^/(agents?|mode|commands?)/[^/]*$') { return 'models of agents' }
      }
      if ($path -cmatch '^/(enabled|disabled)_providers$' -and $text -ceq $s.Name) { return 'choices' }
      if ($path -cmatch '^/(modelThinkingLevels|compaction/modelOverrides)$' -and "$key".StartsWith($of, 'Ordinal')) { return 'choices for its models' }
    }
    # What is empty only because of us.
    if ($s.Emptied -ccontains "$path/$key" -and (($null -ne $v.Members -and -not $v.Members.Count) -or ($null -ne $v.Items -and -not $v.Items.Count))) { return '-' }
  }
  # Finds what is ours in a value of $s.Text. With $s.Say all of it, in words; else it takes out the first and gives $true.
  function FindOurs($v, [string]$path, $s) {
    $all = @(if ($null -ne $v.Members) { $v.Members } elseif ($null -ne $v.Items) { foreach ($item in $v.Items) { @{ Key = ''; KeyAt = $item.Start + 1; Value = $item } } })
    for ($i = 0; $i -lt $all.Count; $i++) {
      $what = OfUs $path $all[$i] $s
      if ($what) {
        if ($s.Say) { $what; continue }
        if ($all.Count -eq 1) { $from = $v.Start + 1; $to = $v.End - 1; if ($path -cmatch '^/(packages|enabledModels|modelThinkingLevels|compaction|compaction/modelOverrides|(enabled|disabled)_providers)$') { $s.Emptied += $path } }
        elseif ($i -lt $all.Count - 1) { $from = $all[$i].KeyAt - 1; $to = $all[$i + 1].KeyAt - 1 }
        else {
          $from = $all[$i - 1].Value.End; $to = $all[$i].Value.End
          # Where all was on one line, the new one behind ours came with it.
          $line = if ($s.Text.Contains("`r`n")) { "`r`n" } else { "`n" }
          if (-not $s.Text.Substring($v.Start, $all[0].KeyAt - 1 - $v.Start).Contains("`n") -and $s.Text.Substring($to).StartsWith($line, 'Ordinal')) {
            $to += $line.Length
            $tab = if ($s.Text -match '^[ \t\r\n]*\{[ \t\r\n]*\n([ \t]+)"') { $Matches[1] } else { '  ' }
            for ($n = $path.Split('/').Count - 1; $n -gt 0 -and $s.Text.Substring($to).StartsWith($tab, 'Ordinal'); $n--) { $to += $tab.Length }
          }
        }
        $s.Text = $s.Text.Substring(0, $from) + $s.Text.Substring($to)
        return $true
      }
      $in = $all[$i].Value
      if ($null -ne $in.Members -or $null -ne $in.Items) { $found = FindOurs $in "$path/$("$($all[$i].Key)".Replace('/', '|'))" $s; if ($s.Say) { $found } elseif ($found) { return $true } }
    }
  }
  function Looking([string]$text, $top, [string]$name) { @{ Text = $text; Name = $name; First = (Plain (Inside $top 'defaultProvider')) -ceq $name; Only = @(); Several = $false; Say = $false; Emptied = @() } }
  # A text without what is ours, or only without these packages of ours.
  function Strip([string]$text, [string]$name, [string[]]$only) {
    if (-not $text.Trim()) { return $text }
    $top = ReadObject $text
    $s = Looking $text $top $name
    $s.Only = $only
    while (FindOurs (ReadObject $s.Text) '' $s) { }
    $s.Text
  }
  # What of ours is in it, in words.
  function OursIn([string]$text, [string]$name) {
    try { $top = ReadObject $text $true } catch { return }
    $s = Looking $text $top $name
    $s.Say = $true; $s.Several = (Facts $text $name).Entries.Count -gt 1
    FindOurs $top '' $s
  }
  # $text with our packages as the last entries of pi's packages, written like the one before them. $list: all of them, as JSON.
  function AddPackages([string]$text, $items, [string]$list, [bool]$loose) {
    foreach ($item in $items) {
      $name = Plain $item
      $at = Inside (ReadObject $text $loose) 'packages'
      if ($at -and $null -eq $at.Items) { throw $NotJson }
      if ($at -and @($at.Items | Where-Object { (WhichOfUs (SourceOf $_)) -ceq $name }).Count) { continue }
      if ($loose) { throw $NotJson }
      if (-not $at) { return SetValue $text @('packages') $list }
      if (-not $at.Items.Count) { $text = $text.Substring(0, $at.Start + 1) + """$name""" + $text.Substring($at.End - 1); continue }
      $last = $at.Items[$at.Items.Count - 1]
      $before = if ($at.Items.Count -gt 1) { $end = $at.Items[$at.Items.Count - 2].End; $text.Substring($end, $last.Start - $end) } else { ',' + $text.Substring($at.Start + 1, $last.Start - $at.Start - 1) }
      if ($at.Items.Count -eq 1 -and $before -eq ',') { $before = ', ' }
      $text = $text.Substring(0, $last.End) + $before + """$name""" + $text.Substring($last.End)
    }
    $text
  }

  # Puts our part of $add into $old. With $loose it reads comments too, and only finds out whether all of it is there already.
  function Merge([string]$old, [string]$add, [bool]$loose) {
    if (-not $old.Trim()) { $old = "{}`n" }
    [void](ReadObject $old $loose)
    foreach ($m in (ReadObject $add).Members) {
      if ($m.Key -ceq '$schema') { continue }
      $path = @($m.Key); $v = $m.Value
      if ($null -ne $v.Items) { $old = AddPackages $old $v.Items $add.Substring($v.Start, $v.End - $v.Start) $loose; continue }
      if ($m.Key -cne $Id -and $null -ne $v.Members) { $path = @($m.Key, $Id); $v = (Member $v $Id).Value }
      $there = Inside (ReadObject $old $loose) $path
      if ($there -and (Tight $there) -ceq (Tight $v)) { continue }
      if ($loose) { throw $NotJson }
      $old = SetValue $old $path $add.Substring($v.Start, $v.End - $v.Start)
    }
    $old
  }

  # ---- the files ----

  # Where a file really is, if it's a link.
  function RealOf([string]$file) {
    for ($n = 0; $n -lt 20; $n++) {
      $item = Get-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
      if (-not $item -or $item.LinkType -ne 'SymbolicLink') { break }
      $file = [IO.Path]::GetFullPath([IO.Path]::Combine((Split-Path $file), @($item.Target)[0]))
    }
    $file
  }
  # Throws if a file can't be written. Whether something can be made in its folder, or where that will be, is only known by doing it.
  function TryWriting([string]$real) {
    $folder = Split-Path $real
    while (-not (Test-Path -LiteralPath $folder)) { $folder = Split-Path $folder }
    $try = Join-Path $folder ".$Id-$PID"
    [IO.File]::Create($try).Dispose()
    [IO.File]::Delete($try)
    # Opens it for writing and closes it again.
    if (Test-Path -LiteralPath $real) { [IO.File]::Open($real, 'Open', 'ReadWrite', 'ReadWrite').Dispose() }
  }

  # Works out what a file will be, without touching it. Its state: new, change, same, or why it has to be done by hand.
  # What is different from before is in Did. $go: takes these packages of ours out of it.
  function Plan([string]$file, [string]$add, [string]$about, [int]$agent, [bool]$json = $true, [string[]]$go = @()) {
    $old = ''; $did = @(); $secret = $about -eq $YourKey
    $real = RealOf $file
    $new = $add; $from = ''; $byHand = $false; $renamed = @()
    try {
      if (Test-Path -LiteralPath $real) {
        $old = $from = [IO.File]::ReadAllText($real)
        if ($json) {
          try {
            $from = Rename $old $agent
            $renamed = $Now.Renamed
            $new = Merge $(if ($go) { Strip $from $Id $go } else { $from }) $add
          } catch {
            if ("$_" -ne $NotJson) { throw }
            $from = $old
            try { [void](Rename $old $agent $true) } catch { try { [void](ReadObject $old $true); $byHand = $true; $renamed = $Now.Renamed } catch { } ; throw $NotJson }
            # Something to take out by hand, and maybe nothing to add.
            if ($go) { try { [void](Merge $old $add $true); $add = '{}' } catch { } ; throw $NotJson }
            $new = Merge $old $add $true
          }
        }
        $state = if ($new -ceq $old) { 'same' } else { 'change' }
      } else { $state = 'new' }
      if ($state -ne 'same') { TryWriting $real }
    } catch { $state = if ("$_" -eq $NotJson) { "has comments or isn't plain JSON" } else { "can't be written to" } }
    if ($state -ne 'same' -and $state -ne 'new' -and $Had[$agent]) {
      if ($json) {
        $all = $renamed + @(Changes (Facts $from $(if ($byHand -and $renamed[0].Sort -eq 'new name') { $OldId } else { $Id })) (Facts $add))
        $did = @(for ($i = 0; $i -lt $all.Count; $i++) { if (@($all[0..$i] | Where-Object { $_.Text -ceq $all[$i].Text }).Count -eq 1) { $all[$i] } })
      } else { $a = Facts ''; $b = Facts ''; $a.ApiKey = "$old".Trim(); $b.ApiKey = $add; $did = @(Changes $a $b) }
      if ($did.Count) { $about = @($did | ForEach-Object { $_.Sort } | Select-Object -Unique) -join ', ' }
    }
    @{ File = $file; Real = $real; Add = $add; New = $new; State = $state; About = $about; Agent = $agent; Secret = $secret; Did = $did; Rename = $byHand; Go = $go }
  }
  # Something else to do, in the same list.
  function Also([string]$file, [string]$state, [string]$about, [int]$agent, [string]$change) {
    @{ File = $file; Real = $file; Add = ''; New = ''; State = $state; About = $about; Agent = $agent; Secret = $false; Did = @(if ($change) { @{ Sort = $about; Text = $change } }); Rename = $false; Go = @() }
  }

  # Text into a file: made whole beside its place, then in one step. With the rights the old one had, or for a key only the user's.
  function PutFile([string]$real, [string]$text, [bool]$secret) {
    $made = "$real.$Id-$PID"
    try {
      [void][IO.Directory]::CreateDirectory((Split-Path $real))
      $there = Test-Path -LiteralPath $real
      if ($there) { [IO.File]::Copy($real, $made, $true) } else { [IO.File]::WriteAllText($made, '') }
      # On Windows the user's own folder is closed to others already.
      if ($IsWindows -eq $false -and ($secret -or -not $there)) { & chmod 600 $made }
      [IO.File]::WriteAllText($made, $text, (New-Object Text.UTF8Encoding $false))
      # It keeps the old one's permissions. (Not $null: that would be taken for an empty name.)
      if ($there) { [IO.File]::Replace($made, $real, [NullString]::Value) } else { [IO.File]::Move($made, $real) }
    } catch {
      if (Test-Path -LiteralPath $made) { Remove-Item -LiteralPath $made -Force -ErrorAction SilentlyContinue }
      throw
    }
  }
  function IsLink([string]$path) { $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue; [bool]($item -and $item.LinkType) }

  # Our packages for pi: gets them and checks them. Their files, by name, each with the folder of its package.
  function GetPackages {
    try { $bytes = (Invoke-WebRequest -UseBasicParsing -Uri "$Address/connect-pi.txt" -TimeoutSec 30).RawContentStream.ToArray() } catch { GiveUp "Can't get the package for pi from $Address. Nothing was changed. Try again." }
    $sha = [Security.Cryptography.SHA256]::Create()
    if ((-join ($sha.ComputeHash($bytes) | ForEach-Object { $_.ToString('x2') })) -ne $HicSha) { GiveUp "The package for pi didn't arrive as it should be. Nothing was changed. Run the command again." }
    $files = @{}
    # A file begins after a line with its name, and goes on until the next such line.
    foreach ($m in [regex]::Matches([Text.Encoding]::UTF8.GetString($bytes), '(?ms)^=====> ([^\n]+)\n(.*?)(?=^=====> |\z)')) { $files[$m.Groups[1].Value] = $m.Groups[2].Value }
    $files
  }
  # The files of a package of ours that aren't in its folder as they should be.
  function Different($files, [string]$name) { $files.Keys | Where-Object { $_.StartsWith("$name/", 'Ordinal') } | Where-Object { $file = Join-Path $PiFolder $_; -not (Test-Path -LiteralPath $file) -or [IO.File]::ReadAllText($file) -cne $files[$_] } }
  # The folders of these, all of them or none: each whole beside its place, then one after the other into it. What else is in a
  # folder stays in it. The old ones stay beside until all is written. $Now.Stuck: the one
  # that couldn't be.
  function PutPackages($files, [string[]]$names) {
    $Now.Put = $names
    try {
      foreach ($name in $names) {
        $Now.Stuck = $at = Join-Path $PiFolder $name; $beside = "$at.new-$PID"
        if (Test-Path -LiteralPath $at) { Copy-Item -LiteralPath $at -Destination $beside -Recurse -Force }
        [void][IO.Directory]::CreateDirectory($beside)
        TakeOurs $beside
        foreach ($file in $files.Keys) {
          if (-not $file.StartsWith("$name/", 'Ordinal')) { continue }
          $to = Join-Path $beside $file.Substring($name.Length + 1)
          [void][IO.Directory]::CreateDirectory((Split-Path $to))
          [IO.File]::WriteAllText($to, $files[$file], (New-Object Text.UTF8Encoding $false))
        }
      }
      foreach ($name in $names) {
        $Now.Stuck = $at = Join-Path $PiFolder $name; $Now.Moved += $name
        if (Test-Path -LiteralPath $at) { [IO.Directory]::Move($at, "$at.old-$PID") }
        [IO.Directory]::Move("$at.new-$PID", $at)
      }
      $Now.Stuck = ''
    } catch { UndoPackages; throw }
  }
  # All of them as they were.
  function UndoPackages {
    foreach ($name in $Now.Moved) {
      $at = Join-Path $PiFolder $name
      # Without one beside it, the one in its place is the new one.
      if (-not (Test-Path -LiteralPath "$at.new-$PID") -and (Test-Path -LiteralPath $at)) { [IO.Directory]::Delete($at, $true) }
      if (Test-Path -LiteralPath "$at.old-$PID") { [IO.Directory]::Move("$at.old-$PID", $at) }
    }
    RemoveBeside $Now.Put 'new'
    $Now.Moved = @()
  }
  function RemoveBeside([string[]]$names, [string]$which) { foreach ($name in $names) { $at = Join-Path $PiFolder "$name.$which-$PID"; if (Test-Path -LiteralPath $at) { Remove-Item -LiteralPath $at -Recurse -Force -ErrorAction SilentlyContinue } } }
  # Takes what is ours out of a folder, by its name. Where a link leads is somebody else's.
  function TakeOurs([string]$folder, [string]$but) {
    for ($i = $HicFolders.Count - 1; $i -ge 0; $i--) { $part = Join-Path $folder $HicFolders[$i]; if (IsLink $part) { [IO.Directory]::Delete($part) } }
    foreach ($name in $HicFiles) { if ($name -eq $but) { continue }; $file = Join-Path $folder $name; if (Test-Path -LiteralPath $file) { [IO.File]::Delete($file) } }
    foreach ($name in $HicFolders) { DropEmpty (Join-Path $folder $name) }
  }
  function DropEmpty([string]$folder) { if ((Test-Path -LiteralPath $folder) -and -not [IO.Directory]::GetFileSystemEntries($folder).Count) { [IO.Directory]::Delete($folder) } }
  # Takes out a folder of ours, but nothing in it that isn't.
  function DropPackage([string]$folder) {
    if (IsLink $folder) { [IO.Directory]::Delete($folder); return }
    if (-not (Test-Path -LiteralPath $folder)) { return }
    TakeOurs $folder
    foreach ($name in 'hic.json', 'state.json') { $file = Join-Path $folder $name; if (Test-Path -LiteralPath $file) { [IO.File]::Delete($file) } }
    DropEmpty $folder
  }

  # Takes out one from before 1.25.0. Of hic stays state.json, where the package of now has it too, and what a pi that is still open
  # with the old one looks for: without it, that pi would think it was removed. pi doesn't load it, and hic-core takes it out later.
  function DropFormer([string]$folder) {
    if ($folder -ne $HicOld) { DropPackage $folder; return }
    $package = Join-Path $folder 'package.json'
    if (-not (Test-Path -LiteralPath $package)) { TakeOurs $folder; [IO.File]::Delete((Join-Path $folder 'hic.json')); DropEmpty $folder; return }
    $version = (FactsOf $package $Id).Version
    TakeOurs $folder 'package.json'
    PutFile $package "{`n  ""name"": ""hic"",`n  ""version"": ""$version"",`n  ""private"": true,`n  ""description"": ""Only for a pi that is still open since before hic-core took its place.""`n}`n" $false
  }
  # Whether there is more of one from before 1.25.0 than what stays of it.
  function FormerThere([string]$name, [bool]$goes) {
    $at = Join-Path $PiFolder $name
    if (-not (Test-Path -LiteralPath $at)) { return $false }
    $name -ne 'hic' -or $goes -or (Test-Path -LiteralPath (Join-Path $at 'src/index.ts')) -or ((Test-Path -LiteralPath (Join-Path $at 'hic.json')) -and -not (Test-Path -LiteralPath (Join-Path $at 'package.json')))
  }

  # The version of a program, or nothing.
  function VersionOf([string]$name) {
    $ErrorActionPreference = 'SilentlyContinue' # what a program says on its error stream would end this in 5.1
    $c = Get-Command $name -CommandType Application | Select-Object -First 1
    if ($c -and "$(& $c.Source --version 2>$null)" -match '\d+\.\d+\.\d+') { $Matches[0] }
  }
  # Runs pi with these arguments, without a word; whether it worked.
  function RunPi([string[]]$with) {
    $ErrorActionPreference = 'SilentlyContinue'
    $c = Get-Command pi -CommandType Application | Select-Object -First 1
    $global:LASTEXITCODE = 1
    '' | & $c.Source @with 2>&1 | Out-Null
    $LASTEXITCODE -eq 0
  }

  # ---- what an earlier run set up ----

  # http://host:port of an address, without a name and a password in it.
  function Origin([string]$url) { if ($url -match '^(?i)(https?://)(?:[^/?#]*@)?([^/?#]*)') { ($Matches[1] + $Matches[2]).ToLowerInvariant() } else { '' } }
  # Whether a key that was for this address may go to ours: the same host and port, and never from https to http.
  function SameServer([string]$url) {
    $was = Origin $url; $our = Origin $Address
    $was -and ($was -replace '^\w+://', '') -ceq ($our -replace '^\w+://', '') -and -not ($was -like 'https:*' -and $our -like 'http:*')
  }
  function Ending([string]$key) { "ending in $($key.Substring([Math]::Max(0, $key.Length - 4)))" }

  # Of each agent: $Had, whether it's set up; $Keys, its key, when it's for this server; $Defaults, the model it begins with;
  # $Move, whether what has the old name there is this server's, or moves to it, and so gets the new one; $Stays, whether what refers
  # to a model there stays as it is; $Before, another server
  # it was for. In $Hic: the version of our package when pi has it, whether it was offered before, another server it follows, as pi
  # has it only once, whether it's from before the extras, with all of them in it, and how it is with pi-web-access. At: its name, which
  # is the one from before 1.25.0 as long as pi has only that. Link: why it's left alone: it's a link of somebody who works on it, or
  # other, which isn't ours. Ours: the names of all packages that are ours. Olds: those of them from before 1.25.0. Swap: the names of
  # now for those whose entries get them.
  function FindEarlier {
    for ($i = 0; $i -lt 2; $i++) {
      $urls = @{}; $found = @{}
      foreach ($name in $Id, $OldId) {
        $files = @(if ($i) { $OpencodeFile } else { 'auth.json', 'models.json', 'settings.json' | ForEach-Object { Join-Path $PiFolder $_ } })
        $facts = @($files | ForEach-Object { FactsOf $_ $name })
        $urls[$name] = "$($facts | ForEach-Object { $_.Address } | Where-Object { $_ } | Select-Object -First 1)"
        $found[$name] = "$($facts | ForEach-Object { $_.ApiKey } | Where-Object { $_ } | Select-Object -First 1)"
        if ($i) { $found[$name] = try { [IO.File]::ReadAllText((Join-Path $OpencodeKeys "$name.key")) -replace '\s', '' } catch { '' } }
        $Defaults[$i] = "$($facts | ForEach-Object { $_.Default } | Where-Object { $_ } | Select-Object -First 1)"
      }
      $url = $urls[$Id]; $key = $found[$Id]
      if (-not ($url + $key + $urls[$OldId] + $found[$OldId])) { continue }
      # With both names there, one that is for another server stays what it is.
      if (-not $url -or -not $urls[$OldId] -or (SameServer $urls[$OldId])) {
        $Move[$i] = $true
        if (-not $url) { $url = $urls[$OldId] }
        if (-not $key) { $key = $found[$OldId] }
        if ($Defaults[$i].StartsWith("$OldId/", 'Ordinal')) { $Defaults[$i] = $Id + $Defaults[$i].Substring($OldId.Length) }
      }
      $Had[$i] = $true
      if (SameServer $url) { if ($key -cmatch $WholeKey) { $Keys[$i] = $key } }
      else { $Before[$i] = Origin $url; if (-not $Before[$i]) { $Before[$i] = 'another server' } }
    }
    $settings = FactsOf (Join-Path $PiFolder 'settings.json') $Id
    $Hic.WebIs = $settings.Web; $Hic.OtherNpm = $settings.Npm
    $folder = Join-Path $PiFolder 'extensions/pi-web-access'
    if (-not $Hic.WebIs -and (Test-Path -LiteralPath $folder)) { $Hic.WebIs = $folder }
    if ($settings.Entries -cnotcontains 'hic-core' -and ('ours', 'link') -ccontains (HowIs 'hic') -and ($settings.Entries -ccontains 'hic' -or (-not (Test-Path -LiteralPath $HicFolder) -and (Test-Path -LiteralPath (Join-Path $HicOld 'hic.json'))))) { $Hic.At = 'hic' }
    $folder = Join-Path $PiFolder $Hic.At
    $is = HowIs $Hic.At
    if ($is -ne 'none') {
      $Hic.Asked = $true
      if ($is -ne 'ours') { $Hic.Link = $is }
      $was = FactsOf (Join-Path $folder 'hic.json') $Id
      $Hic.WebAsked = $was.Asked
      $package = Join-Path $folder 'package.json'
      if ($settings.Entries -ccontains $Hic.At -and (Test-Path -LiteralPath $package)) { $Hic.Version = (FactsOf $package $Id).Version; if (-not $Hic.Version) { $Hic.Version = '0' } }
      $Hic.Whole = $Hic.Version -match '^(0|1\.(\d|1\d|2[01]))(\.|$)'
      if ($Hic.Version -and $was.Of -and $was.Of -cne $Id -and $was.Of -cne $OldId) { $Hic.Other = $was.Of; $Hic.Version = '' }
    }
    $Hic.Ours = @(if ($Hic.Link -ne 'other') { 'hic-core' })
    $is = HowIs 'hic'
    if ($is -ne 'other') { $Hic.Ours += 'hic' }
    if ($is -eq 'none' -or $is -eq 'ours') { $Hic.Olds += 'hic' }
    foreach ($e in $Extras) {
      $e.On = $false; $e.Is = HowIs $e.Name
      $e.In = $e.Is -ne 'other' -and $settings.Entries -ccontains $e.Name
      if ($e.Is -ne 'other') { $Hic.Ours += $e.Name }
      if (-not $e.Was) { continue }
      $is = HowIs $e.Was
      if ($is -eq 'other') { continue }
      $Hic.Ours += $e.Was
      if ($is -eq 'link') { if ($e.Is -eq 'none') { $e.Is = 'link' }; continue }
      $Hic.Olds += $e.Was
      if ($e.Is -ne 'other' -and $settings.Entries -ccontains $e.Was) { $e.In = $true }
    }
  }
  # How it is with the folder of a package of ours: none, ours, link or other, which isn't ours. The first two may have no package in
  # them, but only what is kept there.
  function HowIs([string]$name) {
    $at = Join-Path $PiFolder $name; $link = IsLink $at
    if (-not $link -and -not (Test-Path -LiteralPath $at)) { return 'none' }
    if ((FactsOf (Join-Path $at 'package.json') $Id).Name -cne $name) {
      if ($name -ne 'hic' -and $name -ne 'hic-core') { return 'other' }
      if (-not $link -and -not (Test-Path -LiteralPath (Join-Path $at 'hic.json')) -and -not (Test-Path -LiteralPath (Join-Path $at 'state.json'))) { return 'other' }
    }
    if ($link) { 'link' } else { 'ours' }
  }

  # Whether the server takes this key; $Now.Answer is what it said.
  function CheckKey([string]$key) {
    $Now.ApiKey = $key
    if ($Fancy) { Put "  ${Dim}Checking the key$Dots$Off" }
    $a = $Now.Answer = AskServer '/v1/setup/models?details=1&ids=1'
    if ($Fancy) { Put "`r$Esc[K" }
    if ($a.Status -eq 0) { GiveUp "Can't reach $Address. Check your connection, then try again." }
    if ($a.Status -ne 200 -and $a.Status -ne 401 -and $a.Status -ne 429) { GiveUp $a.Text }
    $a.Status -eq 200
  }

  # The key an earlier run left, if the server still takes it. With two different ones, the first that works, for both. What is
  # wrong with one goes to $Now.Wrong.
  function UseEarlier {
    $Now.Wrong = @()
    if ($env:NEW_KEY) { return $false }
    $one = -not $Had[0] -or -not $Had[1] -or $Keys[0] -ceq $Keys[1]
    if ($Keys[0] -ceq $Keys[1]) { $Keys[1] = '' }
    for ($i = 0; $i -lt 2; $i++) {
      if (-not $Keys[$i]) { continue }
      $whose = if ($one) { 'you have' } else { "of $($Agents[$i])" }
      if (CheckKey $Keys[$i]) { Answered 'API key' "the one $whose, $(Ending $Keys[$i])$(if (-not $one) { ', for both' })"; return $true }
      $Now.Wrong += "! The key $whose, $(Ending $Keys[$i]), can't be used. $($Now.Answer.Text)"
    }
    $false
  }

  # ---- one question after the other ----

  function Connect {
    Header
    FindEarlier
    $names = @(0, 1 | Where-Object { $Had[$_] } | ForEach-Object { $Agents[$_] }) -join ' and '

    $what = 'set up'
    if ($env:REMOVE) { Remove $names; return }
    if ($names) {
      Block "$Product is set up here for $names" ''
      $what = ('update', 'change', 'remove')[(Menu $false ('Update', 'Change', "Remove $Product") ('keeps your key and your answers', 'agents, first model and extras', "from $names") @() 0)]
      if ($what -eq 'remove') { Remove $names; return }
      Answered $(if ($what -eq 'update') { 'Update' } else { 'Change' }) $names
      if ($Before[0] -and $Before[0] -ceq $Before[1]) { NotNow "Both were for $($Before[0]) so far and move here" }
      else { for ($i = 0; $i -lt 2; $i++) { if ($Before[$i]) { NotNow "$($Agents[$i]) was for $($Before[$i]) so far and moves here" } } }
    }

    if (-not (UseEarlier)) {
      $wrong = @($Now.Wrong)
      while ($true) {
        Block 'Your API key' '' ($wrong + "Paste one from $Product, under Settings > API keys. It stays hidden.")
        DrawBlock
        $key = (ReadText $(if ($Fancy) { "  $Accent$Pointer$Off " } else { '  > ' }) $true) -replace '\s', ''
        EraseBlock
        $wrong = @()
        if (-not $key) { continue }
        if ($key -cnotmatch '^sk-inf-') { $wrong = @("! That isn't a key from here. They begin with sk-inf-."); continue }
        if ($key -cnotmatch $WholeKey) { $wrong = @("! That isn't a whole key. Copy it once more."); continue }
        if (CheckKey $key) { break }
        $wrong = @("! $($Now.Answer.Text)")
      }
      Answered 'API key' (Ending $key)
    }

    # What there is to use: the same numbers that go into the files. A name, then what it can take; one line each when there are
    # many.
    $Models = @($Now.Answer.Text.Split("`n") | Where-Object { $_ } | ForEach-Object { $f = $_.Split("`t"); @{ Id = $f[0]; Name = $f[1]; Context = Number $f[2]; Answer = Number $f[3]; Takes = $(if ($f[4] -eq 'pictures') { 'reads pictures' } else { 'text only' }); Others = @($f | Select-Object -Skip 5) } })
    # What an agent begins with may have another id of it.
    for ($i = 0; $i -lt 2; $i++) { $Defaults[$i] = DefaultNow $Defaults[$i] }
    if (-not $Models.Count) { GiveUp 'There is no model to use right now. Try again later.' }
    # To suggest when one has to be named: the server's default, else the one with the most context.
    $best = 0
    if ($Models[0].Id -cne 'default') { for ($i = 1; $i -lt $Models.Count; $i++) { if ([decimal]$Models[$i].Context.Replace(',', '') -gt [decimal]$Models[$best].Context.Replace(',', '')) { $best = $i } } }
    $room = $Wide - $Values
    for ($i = 0; $i -lt $Models.Count; $i++) {
      $m = $Models[$i]; $name = Fit $m.Name $room; $takes = $m.Takes
      if ($name.Length + $takes.Length + 2 -le $room -and $Models.Count -le 5) { $name = "$name  $Dim$takes$Off"; $takes = '' }
      if ($i) { Say "$(' ' * $Values)$name" } else { Answered $(if ($Models.Count -eq 1) { 'Model' } else { 'Models' }) $name $true }
      if ($Models.Count -gt 5) { Hint "$($m.Context) tokens of context" $Values; continue }
      $all = "$($m.Context) tokens of context, answers up to $($m.Answer)"
      if ($all.Length -le $room) { Hint $all $Values } else { Hint "$($m.Context) tokens of context" $Values; Hint "answers up to $($m.Answer)" $Values }
      if ($takes) { Hint $takes $Values }
    }

    $versions = @($Agents | ForEach-Object { "$(VersionOf $_)" })
    $have = @($versions | ForEach-Object { $_ -ne '' })
    $on = if ($names) { @($Had) } else { @($have) }
    if ($what -eq 'update') { $picked = @(0, 1 | Where-Object { $Had[$_] }); $chosen = $names }
    else {
      $notes = @(0, 1 | ForEach-Object { "$(if ($have[$_]) { $versions[$_] } else { 'not installed here' })$(if ($Had[$_]) { ', set up already' })" })
      Block 'Which agents?' ''
      $picked = @(Menu $true $Agents $notes $on $(if ($on[1] -and -not $on[0]) { 1 } else { 0 }))
      $chosen = @($picked | ForEach-Object { $Agents[$_] }) -join ' and '
      Answered 'Agents' $chosen
    }

    $gone = @(); $kept = $false; $none = $true; $texts = @()
    foreach ($i in $picked) {
      $both = $picked.Count -eq 2 -and $Defaults[0] -ceq $Defaults[1]
      if ($both -and $i -eq 1) { break }
      $begins = if ($both) { 'Both begin' } else { "$($Agents[$i]) begins" }
      if (-not $Defaults[$i]) { $kept = $true; if (-not $both -and $picked.Count -eq 2) { $texts += "$($Agents[$i]) has none set now." }; continue }
      $none = $false
      if ((RowOf $Defaults[$i]) -lt 0 -and $Defaults[$i].StartsWith("$Id/")) { $texts += "! $begins with $(Named $Defaults[$i]) now, which isn't available any more"; $gone += $i }
      else { $texts += "$begins with $(Named $Defaults[$i]) now."; $kept = $true }
    }
    # Each row: its text, a note, the model and the agents it is for. An update keeps it, unless it's gone.
    $choice = @{ Label = $(if ($none) { 'None of these' } else { 'Keep it as it is' }); Note = ''; Row = -1; Who = @() }
    if ($what -ne 'update' -or $gone.Count) {
      $choices = @($choice)
      # Another agent's model isn't touched by replacing the one that's gone.
      if ($gone.Count -and $kept) { $choices += @{ Label = "$($Models[$best].Name), only in $($Agents[$gone[0]])"; Note = ''; Row = $best; Who = $gone } }
      $contexts = Longest @($Models | ForEach-Object { $_.Context })
      for ($i = 0; $i -lt $Models.Count; $i++) { $choices += @{ Label = $Models[$i].Name; Note = "$($Models[$i].Context.PadLeft($contexts)) tokens"; Row = $i; Who = $picked } }
      $at = if ($none) { $best + 1 } elseif (-not $gone.Count) { 0 } elseif ($kept) { 1 } else { $best + 1 }
      Block 'Which model to begin with?' '' $texts
      $choice = $choices[(Menu $false @($choices | ForEach-Object { $_.Label }) @($choices | ForEach-Object { $_.Note }) @() $at)]
      Answered 'First model' $(if ($choice.Row -ge 0) { $choice.Label } elseif ($none) { 'none' } else { 'as it is' })
    }
    # Whether an agent now begins with one of our models.
    $first = @(0, 1 | ForEach-Object { $choice.Who -contains $_ -or (RowOf $Defaults[$_]) -ge 0 })

    # Whether pi gets our package. One that is there is only updated. Whoever said no, or took it out, is asked again, with no
    # selected. A link is somebody's who works on it.
    $follow = $false; $web = ''
    if ($picked -contains 0 -and $Hic.Link -eq 'other') { NotNow "$Product can't follow pi. There is another folder $(Short (Join-Path $PiFolder $Hic.At))" }
    if ($picked -contains 0 -and -not $Hic.Link) {
      if ($Hic.Version -and $what -eq 'update') { $follow = $true }
      else {
        Block "Follow pi from $($Product)?" '' (@('Adds /remote-control to pi: it shows a session on your page, live, and you can reply from there. No session is shown until you type it.') + @(if ($Hic.Other) { "Now it's $($Hic.Other) that it is followed from. This takes its place." }))
        $follow = YesNo ($Hic.Version -or -not $Hic.Asked)
        Answered 'Follow pi' $(if ($follow) { 'yes, with /remote-control' } else { 'no' })
      }
    }
    # Which extras pi gets. An update keeps those that are there. At first all are picked, and all come along from a package that had
    # them in it.
    $asks = -not $Hic.Version -or $what -ne 'update'
    if ($follow) {
      $all = $Hic.Whole -or (-not $Hic.Version -and -not @($Extras | Where-Object { $_.In }).Count)
      $texts = @(); $offered = @()
      $helpers = $Extras | Where-Object { $_.Name -eq $Needed }
      foreach ($e in $Extras) {
        $e.On = $e.In
        if ($e.Is -eq 'other') { $texts += "$($e.Title) can't be added. There is another folder $(Short (Join-Path $PiFolder $e.Name))"; continue }
        if ($e.Is -eq 'link') { continue }
        if ($e.Name -eq $Needy) {
          if ($helpers.Is -eq 'other') { $texts += "$($e.Title) can't be added without $($helpers.Title)"; continue }
          if ($helpers.Is -ne 'link') { $Now.Pair = $offered.Count, ($offered.Count - 1) }
        }
        if ($all) { $e.On = $true }
        $offered += $e
      }
      if (-not $asks) {
        if ($Hic.At -eq 'hic') { foreach ($text in $texts) { NotNow $text } }
        # Told once: by the update from the version before it.
        foreach ($e in $Extras) { if ($e.Name -eq 'hic-cron' -and $e.Is -eq 'none' -and -not $e.In -and $Hic.Version -like '1.22.*') { NotNow "There is a new extra, $($e.Title). Change adds it" } }
      }
      elseif ($offered.Count) {
        Block 'Which extras for pi?' '' (@($texts | ForEach-Object { "! $_" }) + 'Each is a small package beside hic-core. You can add or remove them later, with Change.')
        $titles = @($offered | ForEach-Object { $_.Title })
        $chosen = @(Menu $true $titles @($offered | ForEach-Object { $_.Note }) @($offered | ForEach-Object { $_.On }) 0 $true)
        $picks = [bool[]]@(for ($i = 0; $i -lt $offered.Count; $i++) { $chosen -contains $i })
        InPairs $picks $titles -1
        $on = @(for ($i = 0; $i -lt $offered.Count; $i++) { $offered[$i].On = $picks[$i]; if ($picks[$i]) { $i } })
        Answered 'Extras' $(if ($on.Count -eq $Extras.Count) { 'all' } elseif ($on.Count) { @($on | ForEach-Object { $offered[$_].Title }) -join ', ' } else { 'none' })
        if ($Now.Said) { NotNow $Now.Said }
      }
    }
    # Whether to install pi-web-access, which isn't ours. Only with npm behind pi: with another, its dependencies can't be held at
    # a date. An answer from before holds, unless it's to be changed.
    if ($WebVersion -and $picked -contains 0 -and $have[0] -and -not $Hic.WebIs -and -not $Hic.OtherNpm -and ($what -ne 'update' -or $Hic.WebAsked -ne 'no')) {
      Block 'Let pi search the web?' 'recommended' ("Installs pi-web-access $WebVersion by nicobailon. It isn't part of $Product and runs with your rights.", 'Searches go to Exa. A page can contain text that tries to steer pi.')
      $web = if (YesNo $false) { 'yes' } else { 'no' }
      Answered 'Web search' $(if ($web -eq 'yes') { "yes, pi-web-access $WebVersion" } else { 'no' })
    }

    $asked = if ($choice.Row -ge 0) { "&default=$([Uri]::EscapeDataString($Models[$choice.Row].Id))" }
    $plans = @(); $package = @{}
    if ($picked -contains 0) {
      $plans += Plan (Join-Path $PiFolder 'models.json') (Settings '/v1/setup/pi?provider=host') (CountModels) 0
      if ($Fine -notcontains $plans[0].State) { $Move[0] = $false; $Stays[0] = $true } # what still has the old names there needs its key and its first model
      $plans += Plan (Join-Path $PiFolder 'auth.json') "{`n  ""$Id"": {`n    ""type"": ""api_key"",`n    ""key"": ""$($Now.ApiKey)""`n  }`n}`n" $YourKey 0

      # The folders that are written; those that go, with their entries; and those from before 1.25.0 that go after that.
      $put = @(); $go = @(); $former = @()
      if ($follow) { $package = GetPackages }
      $answered = if ($web) { $web } else { $Hic.WebAsked }
      if ($answered) { $answered = ",`n  ""web"": ""$answered""" }
      $package['hic-core/hic.json'] = "{`n  ""provider"": ""$Id"",`n  ""address"": ""$Address""$answered`n}`n"
      if (-not $Hic.Link -and ($follow -or -not $Hic.Other)) {
        $entries = (FactsOf (Join-Path $PiFolder 'settings.json') $Id).Entries
        $different = @(Different $package 'hic-core')
        if ($Hic.Version -and -not $follow -and $Hic.At -eq 'hic-core') { $go += 'hic-core' }
        elseif (-not $different.Count) { }
        elseif (-not $follow -or ($Hic.Version -and $different.Count -eq 1 -and $different[0] -eq 'hic-core/hic.json')) { $plans += Also (Join-Path $HicFolder 'hic.json') 'answers' 'your answers, for next time' 0 }
        else {
          $put += 'hic-core'
          if (-not $Hic.Version) { $plans += Also $HicFolder 'package' "hic-core $HicVersion" 0 "followed from $Product with /remote-control, by the package hic-core $HicVersion" }
          elseif ($Hic.Version -eq $HicVersion) { $plans += Also $HicFolder 'package' "hic-core $HicVersion" 0 "hic-core $HicVersion as it should be" }
          elseif ($Hic.At -eq 'hic') { $plans += Also $HicFolder 'package' "hic-core $HicVersion" 0 "hic $($Hic.Version) $Arrow hic-core $HicVersion" }
          else { $plans += Also $HicFolder 'package' "hic-core $($Hic.Version) $Arrow $HicVersion" 0 "hic-core $($Hic.Version) $Arrow $HicVersion" }
        }
        foreach ($e in $Extras) {
          if ($e.Is -eq 'other' -or $e.Is -eq 'link') { continue }
          if ($e.On) {
            $text = ''
            if ($Hic.Whole) { $text = 'hic is in parts now, each in a folder of its own' }
            elseif (-not $e.In) { $text = "extra added: $($e.Title)" }
            elseif (-not @(Different $package $e.Name).Count) { continue }
            elseif ($Hic.Version -eq $HicVersion) { $text = "$($e.Name) $HicVersion as it should be" }
            $put += $e.Name
            $plans += Also (Join-Path $PiFolder $e.Name) 'package' "$($e.Name) $HicVersion" 0 $text
          # What pi doesn't have any more, but is still there, only goes when it was asked for.
          } elseif ($asks -and ($e.Is -eq 'ours' -or $entries -ccontains $e.Name)) { $go += $e.Name }
        }
        foreach ($name in $Hic.Olds) {
          $e = $Extras | Where-Object { $_.Was -eq $name }
          $new = if ($name -eq 'hic') { if ($follow) { 'hic-core' } } elseif ($e.On -and $e.Is -ne 'other') { $e.Name }
          $there = $entries -ccontains $name
          if ($there) { if ($new -and $entries -cnotcontains $new) { $Hic.Swap[$name] = $new } else { $go += $name } }
          if (FormerThere $name (-not $new)) {
            $text = if ($new -or -not $there) { '' } elseif ($name -eq 'hic') { "not followed from $Product any more" } else { "extra removed: $($e.Title)" }
            $former += Also (Join-Path $PiFolder $name) $(if ($new) { 'former' } else { 'drop' }) $(if ($new) { "now $new" } else { 'removed' }) 0 $text
          }
        }
      }

      $parts = @(); $about = @()
      if ($choice.Who -contains 0) { $about += 'first model'; $parts += ((Settings "/v1/setup/pi/default?provider=host$asked").Trim().Trim('{}'.ToCharArray()).Trim("`n".ToCharArray())) }
      $ours = @(if ($follow) { 'hic-core'; foreach ($e in $Extras) { if ($e.On -and $e.Is -ne 'link') { $e.Name } } })
      if ($ours.Count) { $list = @($ours | ForEach-Object { '    "' + $_ + '"' }) -join ",`n"; $parts += "  ""packages"": [`n$list`n  ]" }
      if ($go.Count -or $ours.Count -gt 1) { $about += 'the packages' } elseif ($ours.Count) { $about += 'the package hic-core' }
      $file = Join-Path $PiFolder 'settings.json'
      if ($parts.Count) { $plans += Plan $file "{`n$($parts -join ",`n")`n}`n" ($about -join ', ') 0 $true $go }
      elseif (Test-Path -LiteralPath $file) { $p = Plan $file '{}' ($about -join ', ') 0 $true $go; if ($p.State -ne 'same' -and ($go -or $p.Rename -or $p.Did.Count)) { $plans += $p } }
      # Now that pi doesn't look for them any more.
      foreach ($name in $go) { if ($Hic.Olds -cnotcontains $name) { $plans += Also (Join-Path $PiFolder $name) 'drop' 'removed' 0 $(if ($name -eq 'hic-core') { "not followed from $Product any more" } else { "extra removed: $(($Extras | Where-Object { $_.Name -eq $name }).Title)" }) } }
      # Those from before stay as long as it may still look for them: whoever has to change the settings by hand still has them then.
      if (-not @($plans | Where-Object { $_.File -eq $file -and $Fine -notcontains $_.State }).Count) { $plans += $former }
    }
    if ($picked -contains 1) {
      $default = $choice.Who -contains 1
      $plans += Plan (Join-Path $OpencodeKeys "$Id.key") $Now.ApiKey $YourKey 1 $false
      $p = Plan $OpencodeFile (Settings "/v1/setup/opencode?provider=host$(if ($default) { $asked })") "$(CountModels)$(if ($default) { ', first model' })" 1
      $plans += $p
      # Last, when nothing needs it any more.
      $file = Join-Path $OpencodeKeys "$OldId.key"
      if ($Move[1] -and $Fine -contains $p.State -and (Test-Path -LiteralPath $file)) { $plans += Also $file 'remove' 'removed, it has the new name now' 1 }
    }

    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'; $copied = $false
    $byHand = @(); $written = @()
    $Now.Writing = $true
    [Console]::TreatControlCAsInput = $true # from here it's a moment, and all or nothing is better
    $showWritten = {
      if ($written.Count) {
        Title 'Written'
        foreach ($line in Columns @($written | ForEach-Object { , @((Short $_.File), $_.About) }) 4 $Check) { Say $line }
        if ($copied) { Hint "What was there before is beside each, as .backup-$stamp" 4 }
      }
    }
    try {
      foreach ($p in $plans) {
        if ($p.State -eq 'same') { continue }
        try {
          if ($p.State -eq 'new') { PutFile $p.Real $p.New $p.Secret }
          elseif ($p.State -eq 'change') {
            $backup = "$($p.File).backup-$stamp"
            try { [IO.File]::Copy($p.Real, $backup, $true); PutFile $p.Real $p.New $p.Secret } catch { [IO.File]::Delete($backup); throw }
            $copied = $true
          }
          elseif ($p.State -eq 'package') { if (-not $Now.Moved.Count) { PutPackages $package $put } } # the first of them is for all
          elseif ($p.State -eq 'answers') { PutFile $p.Real $package['hic-core/hic.json'] $false }
          elseif ($p.State -eq 'former') { DropFormer $p.Real }
          elseif ($p.State -eq 'drop') { DropPackage $p.Real; if ($p.Real -eq $HicFolder) { PutFile (Join-Path $HicFolder 'hic.json') $package['hic-core/hic.json'] $false } }
          elseif ($p.State -eq 'remove') { [IO.File]::Delete($p.File) }
          else { $byHand += $p; continue }
        } catch {
          # Without their entries in settings.json, the new packages would be less than the old one was.
          if ($p.Agent -eq 0 -and $p.State -match '^(new|change)$') { UndoPackages; $written = @($written | Where-Object { $_.State -ne 'package' }) }
          RemoveBeside $Now.Moved 'old'
          . $showWritten
          GiveUp "Couldn't write $(Short $(if ($Now.Stuck) { $Now.Stuck } else { $p.File })). Is the disk full, or a program using it?$(if ($written.Count) { ' What is listed above was written.' })"
        }
        $written += $p
      }
      RemoveBeside $Now.Moved 'old'
    } finally { [Console]::TreatControlCAsInput = $false }

    # In a few lines what is different from before. What is true of one agent only, where both were set up, says which.
    if ($names) {
      if (-not $written.Count -and -not $byHand.Count -and $web -ne 'yes') { Say ''; Good 'Everything is up to date. Nothing was written.' }
      $lines = @(foreach ($p in $written) { foreach ($d in $p.Did) { @{ Agent = $p.Agent; Text = $d.Text } } })
      if ($lines.Count) { Title 'What changed' }
      foreach ($text in @($lines | ForEach-Object { $_.Text } | Select-Object -Unique)) {
        $of = @($lines | Where-Object { $_.Text -ceq $text } | ForEach-Object { $_.Agent } | Select-Object -Unique)
        Item "$(if ($picked.Count -eq 2 -and $of.Count -eq 1) { "$($Agents[$of[0]]): " })$text"
      }
    }
    . $showWritten
    if ($web -eq 'yes') { InstallWeb }

    # What has to be done by hand, with what to put in.
    foreach ($p in $byHand) {
      Say ''
      Bad "$(Short $p.File) $($p.State), so it was left as it is"
      foreach ($d in $p.Did) { Tell '' $d.Text 4 }
      if ($p.Go) { Tell '' "Take out of packages there: $($p.Go -join ' ')" 4 }
      if ($p.Rename) { Tell '' 'Put the new names in the place of the old ones there, wherever they are, and take out what is there twice.' 4 }
      if ($p.Add -eq '{}') { continue }
      Tell '' 'Add this to it yourself, each part to the one of the same name if there is one:' 4
      Say "`n$($p.Add.TrimEnd().Replace($Now.ApiKey, 'YOUR_KEY'))" # the key stays off the screen here too
    }

    if ($what -eq 'update') {
      if (@($written | Where-Object { $_.Agent -eq 0 }).Count -or $web -eq 'yes') { Say ''; Hint "A pi that is open takes it over with /reload$(if ($follow -and -not $Hic.Version) { ", then /remote-control shows its session on $Product" })" }
      Say ''
      return
    }
    Title $(if ($byHand) { 'After that, start with' } else { 'Start with' })
    $table = @()
    if ($picked -contains 0) { $table += , @("pi$(if (-not $first[0]) { " --model $Id/$($Models[$best].Id)" })", $(if (-not $have[0]) { 'not installed here yet: https://pi.dev' } elseif ($follow) { "then /remote-control to follow it from $Product" } else { '' })) }
    if ($picked -contains 1) { $table += , @('opencode', $(if (-not $have[1]) { 'not installed here yet: https://opencode.ai' } elseif (-not $first[1]) { 'then choose the model with /models' } else { '' })) }
    foreach ($line in Columns $table 2 '') { Say $line }
    Say ''
  }

  # Somebody else's package, with pi's own command, after our files: that one writes to settings.json too.
  function InstallWeb {
    Say ''
    if ($Fancy) { Put "  ${Dim}Installing pi-web-access$Dots$Off" }
    # Its dependencies as they were at a date, and without running anything of theirs while they're installed.
    $was = $env:npm_config_before, $env:npm_config_ignore_scripts
    $env:npm_config_before = $WebBefore; $env:npm_config_ignore_scripts = 'true'
    try { $done = RunPi ('install', "npm:pi-web-access@$WebVersion") } catch { $done = $false } finally { $env:npm_config_before, $env:npm_config_ignore_scripts = $was }
    if ($Fancy) { Put "`r$Esc[K" }
    if (-not $done) {
      NotNow "pi-web-access couldn't be installed. All else is done"
      Hint 'Try it later:' 4
      Hint "pi install npm:pi-web-access@$WebVersion" 4
      return
    }
    # Where it looks for its settings. Without any it would use every key it finds, and may be told to do more than reading.
    $file = Join-Path $PiFolder 'web-search.json'
    if (-not $env:PI_CODING_AGENT_DIR -and $env:XDG_CONFIG_HOME) { $file = Join-Path $env:XDG_CONFIG_HOME 'pi/web-search.json' }
    $older = Join-Path $UserHome '.pi/web-search.json'
    if (-not (Test-Path -LiteralPath $file) -and (Test-Path -LiteralPath $older)) { $file = $older }
    if (-not (Test-Path -LiteralPath $file)) {
      $lines = '{', '  "retrievalOnly": true,', '  "allowBrowserCookies": false,', '  "workflow": "none",', '  "webSearch": { "allowedProviders": ["exa"] },',
        '  "fetchRouting": { "providers": ["http"] },', '  "pdf": { "provider": "unpdf" },', '  "githubClone": { "enabled": false },', '  "video": { "enabled": false },',
        '  "youtube": { "enabled": false },', '  "commands": { "google-account": { "enabled": false } }', '}', ''
      try { PutFile $file ($lines -join "`n") $false } catch { NotNow "Couldn't write $(Short $file), which keeps it to reading pages" }
    }
    Good "pi-web-access $WebVersion is installed"
    Hint "Its settings: $(Short $file)" 4
  }

  # ---- taking it out again ----

  function Remove([string]$names) {
    $ids = @($Id) + @(if ($Move -contains $true) { $OldId })
    $table = @(); $goes = @(); $copies = @(); $bases = @(); $folders = @()
    if (-not $Hic.Other) {
      $bases = @('hic-core', 'hic' | Where-Object { ('ours', 'link') -ccontains (HowIs $_) })
      $folders = @(@($Extras | ForEach-Object { $_.Name }) + @($Extras | ForEach-Object { $_.Was } | Where-Object { $_ }) | Where-Object { ('ours', 'link') -ccontains (HowIs $_) })
    }
    $here = $bases.Count + $folders.Count
    foreach ($file in (Join-Path $PiFolder 'settings.json'), (Join-Path $PiFolder 'models.json'), (Join-Path $PiFolder 'auth.json'), $OpencodeFile) {
      if ($file -eq $OpencodeFile) { foreach ($name in $bases) { $at = Join-Path $PiFolder $name; $table += , @((Short $at), $(if (Test-Path -LiteralPath (Join-Path $at 'src/index.ts')) { 'the package' } elseif (Test-Path -LiteralPath (Join-Path $at 'state.json')) { 'what it keeps' } else { 'your answers' })) } }
      if ($file -eq $OpencodeFile -and $folders.Count) { $table += , @("$($folders.Count) $(if ($folders.Count -eq 1) { 'folder' } else { 'folders' }) in $(Short $PiFolder)", $(if ($folders.Count -eq 1) { "its extra, $($folders[0])" } else { 'its extras, hic-*' })) }
      if (-not (Test-Path -LiteralPath $file)) { continue }
      try { $text = [IO.File]::ReadAllText($file) } catch { continue }
      $parts = @($ids | ForEach-Object { OursIn $text $_ } | Select-Object -Unique) -join ', '
      if (-not $parts) { continue }
      try { [void](ReadObject $text); TryWriting (RealOf $file); $hand = $false } catch { $hand = $true }
      $goes += @{ File = $file; Parts = $parts; Hand = $hand }
      $table += , @((Short $file), "$parts$(if ($hand) { ', by hand' })")
    }
    foreach ($name in $ids) { $file = Join-Path $OpencodeKeys "$name.key"; if (Test-Path -LiteralPath $file) { $copies += $file; $table += , @((Short $file), 'your key') } }
    # Copies this script made that have a key of ours in them.
    $older = @(
      if (Test-Path -LiteralPath $PiFolder) { [IO.Directory]::GetFiles($PiFolder, 'auth.json.backup-*') | Where-Object { $file = $_; @($ids | Where-Object { (FactsOf $file $_).ApiKey }).Count } }
      if (Test-Path -LiteralPath $OpencodeKeys) { foreach ($name in $ids) { [IO.Directory]::GetFiles($OpencodeKeys, "$name.key.backup-*") } }
    )
    $copies += $older
    if ($older.Count) { $table += , @("$($older.Count) older $(if ($older.Count -eq 1) { 'copy' } else { 'copies' })", "of $(if ($older.Count -eq 1) { 'it' } else { 'them' }) with a key, *.backup-*") }

    if (-not $table.Count) { NotNow "$Product isn't set up on this computer"; Say ''; return }
    Block "Remove $Product from this computer" '' (@(Columns $table 2 '' | ForEach-Object { "= $_" }) + '= ' + 'All else in these files stays, and so do your sessions.')
    if (Menu $false ('Remove', 'Cancel') ('', '') @() 0) { NotNow 'Nothing was changed'; Say ''; return }

    # The server forgets this computer, so that its gray rows go too. It works without.
    $device = (FactsOf (Join-Path $HicOld 'state.json') $Id).Device
    if ($here -and $Keys[0] -and $device -match '^[0-9A-Za-z-]+$') { try { [void](Invoke-WebRequest -UseBasicParsing -Method Delete -Uri "$Address/v1/remote/device?id=$device" -Headers @{ Authorization = "Bearer $($Keys[0])" } -TimeoutSec 3) } catch { } }

    $problems = @()
    $Now.Writing = $true
    [Console]::TreatControlCAsInput = $true
    try {
      foreach ($p in $goes) {
        if ($p.Hand) { continue }
        try {
          $real = RealOf $p.File; $text = [IO.File]::ReadAllText($real)
          foreach ($name in $ids) { $text = Strip $text $name }
          PutFile $real $text $false
        } catch { $problems += Short $p.File }
      }
      foreach ($file in $copies) { try { [IO.File]::Delete($file) } catch { $problems += Short $file } }
      # The packages stay if something went wrong, so that this finds them again.
      if (-not $problems.Count -and -not $Hic.Other) { foreach ($name in $folders + $bases) { $at = Join-Path $PiFolder $name; try { DropPackage $at } catch { $problems += Short $at } } }
    } finally { [Console]::TreatControlCAsInput = $false }

    if ($problems.Count) { Bad "$Product is only partly removed"; Tell '' "Couldn't change $($problems -join ' '). Try again." 4 }
    else { Good "$Product is removed from $(if ($names) { $names } else { 'pi' })" }
    foreach ($p in $goes) { if ($p.Hand) { Bad "$(Short $p.File) has comments or can't be written to, so it was left as it is"; Tell '' "Take out what is about $Id there: $($p.Parts)." 4 } }
    Hint "Now delete the key in $Product, under Settings > API keys" 4
    if ($here) { Hint 'A pi that is open lets go of it with /reload' 4 }
    if ($Hic.WebIs -match '^(npm|git):') { Hint 'pi-web-access stays. To remove it:' 4; Hint "pi remove $($Hic.WebIs)" 4 } elseif ($Hic.WebIs) { Hint "pi-web-access stays: $(Short $Hic.WebIs)" 4 }
    Say ''
  }

  # The editor of old (ISE) has no keyboard to read, and a script or a pipe has nobody at it.
  if ($Host.Name -notmatch 'ConsoleHost' -or [Console]::IsInputRedirected) {
    Write-Host "This asks a few questions, so it needs a terminal. Open PowerShell and run:`n  irm $Address/connect.ps1 | iex"
    return
  }
  $UserHome = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
  $Rows = $Host.UI.RawUI.WindowSize.Height; if ($Rows -lt 1) { $Rows = 24 }
  $Cols = $Host.UI.RawUI.WindowSize.Width; if ($Cols -lt 1) { $Cols = 80 }
  $Wide = [Math]::Min($Cols - 1, 76) # how far text goes
  $Values = if ($Cols -lt 48) { 4 } else { 17 } # where long answers stand: behind their names, or below them where that's too narrow
  $Now = @{ ApiKey = ''; Answer = $null; Writing = $false; Gap = $false; Block = @(); Wrong = @(); Renamed = @(); Put = @(); Moved = @(); Stuck = ''; Pair = $null; Said = '' }
  $WholeKey = '^sk-inf-[A-Za-z0-9]+$'
  $Had = $false, $false; $Keys = '', ''; $Defaults = '', ''; $Move = $false, $false; $Stays = $false, $false; $Before = '', ''
  $Hic = @{ Version = ''; Asked = $false; WebIs = ''; WebAsked = ''; OtherNpm = $false; Other = ''; Whole = $false; At = 'hic-core'; Link = ''; Ours = @('hic-core', 'hic') + @($Extras | ForEach-Object { $_.Name; $_.Was } | Where-Object { $_ }); Olds = @(); Swap = @{} }
  $Fine = 'new', 'change', 'same'
  $PiFolder = Join-Path $UserHome '.pi/agent'
  if ($env:PI_CODING_AGENT_DIR) { $PiFolder = $env:PI_CODING_AGENT_DIR -replace '^~(?=$|[\\/])', $UserHome.Replace('$', '$$') }
  $PiFolder = [IO.Path]::GetFullPath($PiFolder).TrimEnd('\', '/')
  $HicFolder = Join-Path $PiFolder 'hic-core'
  $HicOld = Join-Path $PiFolder 'hic' # also has what the package keeps, state.json
  $OpencodeFile = [IO.Path]::GetFullPath((Join-Path $(if ($env:XDG_CONFIG_HOME) { $env:XDG_CONFIG_HOME } else { Join-Path $UserHome '.config' }) 'opencode/opencode.json'))
  if (-not (Test-Path -LiteralPath $OpencodeFile) -and (Test-Path -LiteralPath "${OpencodeFile}c")) { $OpencodeFile += 'c' }
  $OpencodeKeys = [IO.Path]::GetFullPath((Join-Path $UserHome '.local/share/opencode'))
  # PowerShell 7 takes every escape sequence out when NO_COLOR is set, also those that move the cursor.
  $rendering = $null
  if ($Fancy -and $PSStyle) { $rendering = $PSStyle.OutputRendering; $PSStyle.OutputRendering = 'Ansi' }
  if ($Address -like 'https:*') { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 }
  $finished = $false
  try {
    Connect
    $finished = $true
  } catch {
    $finished = $true
    if ("$_" -eq $Stopped) { Say "`n`n  Stopped. Nothing was changed.`n" }
    elseif ("$_" -ne $GaveUp) { Say ''; Bad "Something went wrong: $_"; Say '' }
  } finally {
    # Also when Ctrl+C ended it while it waited for the server.
    if ($Fancy) { Put "$Esc[?25h$Off" }
    if (-not $finished -and -not $Now.Writing) { Say "`n  Stopped. Nothing was changed.`n" }
    if ($null -ne $rendering) { $PSStyle.OutputRendering = $rendering }
  }
}
