# Sets up a coding agent on this computer (pi or opencode) with the models of the server this came from.
#
# It asks for an API key, which agents to set up and whether to make a model their default one. Then it writes to these files,
# and nowhere else. Whatever else is in them stays, and a file that was there before gets a dated copy beside it. Run again, it
# finds what it set up before, brings that up to date and says what changed. A key from then is used again, and only ever sent
# to the server it was for; with NEW_KEY=1 in the environment it asks for another:
#   pi         ~\.pi\agent\auth.json (the key), models.json, and settings.json for the default model
#   opencode   ~\.local\share\opencode\SERVER.key (the key), ~\.config\opencode\opencode.json
# In all of them the server goes by its host name. It was inference-v1 at first: a setup from then gets the new name.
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
  $Agents = 'pi', 'opencode' # an agent is 0 or 1 in all lists about them
  $Esc = [string][char]27
  $Stopped = 'connect: stopped'
  $GaveUp = 'connect: gave up'
  $YourKey = 'your key'

  # ---- how it looks ----

  # NO_COLOR takes the colors away, a console that knows no escape sequences everything but plain text.
  $Fancy = $env:TERM -ne 'dumb' -and $Host.UI.SupportsVirtualTerminal
  function Style([string]$code, [bool]$color) { if (-not $Fancy -or ($color -and $env:NO_COLOR)) { '' } else { "$Esc[${code}m" } }
  $Accent = Style '38;5;173' $true; $Green = Style '32' $true; $Red = Style '31' $true
  $Bold = Style '1' $false; $Dim = Style '2' $false; $Off = Style '0' $false
  # The fonts of the old console window have no check mark or cross.
  $Modern = $env:WT_SESSION -or $env:TERM_PROGRAM -or $IsWindows -eq $false
  $Check = [string][char]$(if ($Modern) { 0x2713 } else { 0x221A })
  $Cross = [string][char]$(if ($Modern) { 0x2717 } else { 0x00D7 })
  $Pointer = [string][char]0x203A; $Dot = [string][char]0x2022; $Picked = [string][char]0x25CF; $NotPicked = [string][char]0x25CB
  $Arrow = [string][char]0x2192; $Dots = [string][char]0x2026

  function Say([string]$text) { Write-Host $text }
  function Put([string]$text) { Write-Host $text -NoNewline }
  function Title([string]$text) { Say "`n  $Bold$text$Off" }
  function Wrap([string]$text) {
    $line = $null
    foreach ($word in $text.TrimStart().Split(' ')) {
      if ($null -eq $line) { $line = $text.Substring(0, $text.Length - $text.TrimStart().Length) + $word }
      elseif ($line.Length + $word.Length + 1 -gt $Cols - 5) { $line; $line = $word } else { $line += " $word" }
    }
    $line
  }
  function Tell([string]$text) { foreach ($line in Wrap $text) { Say "  $line" } }
  function Hint([string]$text) { foreach ($line in Wrap $text) { Say "  $Dim$line$Off" } }
  function Good([string]$text) { Say "  $Green$Check$Off $text" }
  function Bad([string]$text) { Say "  $Red$Cross$Off $(@(Wrap $text) -join "`n    ")" }
  function GiveUp([string]$text) { Bad $text; Say ''; throw $GaveUp }
  function Short([string]$path) { if ($path.StartsWith($UserHome + [IO.Path]::DirectorySeparatorChar, 'OrdinalIgnoreCase')) { '~' + $path.Substring($UserHome.Length) } else { $path } }
  # 307200 as 307,200.
  function Number($n) { ([decimal]$n).ToString('N0', [Globalization.CultureInfo]::InvariantCulture) }
  # At most this long.
  function Fit([string]$text, [int]$most) { if ($text.Length -gt $most) { $text.Substring(0, $most - 1) + $Dots } else { $text } }
  function Longest([string[]]$texts) { ($texts | Measure-Object -Property Length -Maximum).Maximum }
  function CountModels { if ($Models.Count -eq 1) { '1 model' } else { "$($Models.Count) models" } }

  function Header {
    $full = [string][char]0x2588; $top = [string][char]0x2580; $low = [string][char]0x2584
    $face = '  ll#####ll ', 'l###t##t###l', '#### ## ####', 't##########t', '  tt####tt  '
    $beside = '', "$Bold$Product$Off", 'Set up your coding agent', "$Dim$Address$Off", ''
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

  # Chooses among the labels, with notes beside them, beginning at row $at. Gives the picked rows ($many), or the row.
  function Menu([bool]$many, [string]$help, [string]$title, [string[]]$labels, [string[]]$notes, [bool[]]$on, [int]$at) {
    if ($title) { Title $title }
    $n = $labels.Count
    if (-not $Fancy -or $n + 4 -gt $Rows) { return MenuPlain $many $labels $notes $on $at }
    $wide = [Math]::Min((Longest $labels), $Cols - 8)
    ForgetKeys
    Put "$Esc[?25l"
    $drawn = $false; $warn = ''
    while ($true) {
      if ($drawn) { Put "$Esc[$($n + 1)A" }
      $drawn = $true
      if ($warn) { Say "  $Red$warn$Off$Esc[K" } else { Say "  $Dim$help$Off$Esc[K" }
      $warn = ''
      for ($i = 0; $i -lt $n; $i++) {
        $row = if ($i -eq $at) { "$Accent$Pointer$Off " } else { '  ' }
        if ($many) { $row += if ($on[$i]) { "$Accent$Picked$Off " } else { "$Dim$NotPicked$Off " } }
        if ($i -eq $at) { $row += $Bold }
        $label = $labels[$i].Substring(0, [Math]::Min($labels[$i].Length, $wide)).PadRight($wide)
        $note = if ($wide + $notes[$i].Length + 9 -le $Cols) { $notes[$i] } else { '' }
        Say "  $row$label$Off  $Dim$note$Off$Esc[K"
      }
      $k = ReadKey
      if ($k.Key -eq 'UpArrow' -or $k.KeyChar -ceq 'k') { $at = ($at + $n - 1) % $n }
      elseif ($k.Key -eq 'DownArrow' -or $k.KeyChar -ceq 'j') { $at = ($at + 1) % $n }
      elseif ($many -and $k.Key -eq 'Spacebar') { $on[$at] = -not $on[$at] }
      elseif ($k.Key -eq 'Enter') { if (-not $many -or $on -contains $true) { break } else { $warn = 'Pick at least one with Space.' } }
    }
    # What was chosen takes the place of the list.
    Put "$Esc[$($n + 1)A$Esc[J$Esc[?25h"
    if ($many) { for ($i = 0; $i -lt $n; $i++) { if ($on[$i]) { $i } } } else { $at }
  }

  # The same for a console that can't move the cursor, by number.
  function MenuPlain([bool]$many, [string[]]$labels, [string[]]$notes, [bool[]]$on, [int]$at) {
    $current = @(if ($many) { for ($i = 0; $i -lt $labels.Count; $i++) { if ($on[$i]) { $i + 1 } } } else { $at + 1 })
    for ($i = 0; $i -lt $labels.Count; $i++) { Say "  $("$($i + 1)".PadLeft("$($labels.Count)".Length))  $($labels[$i].PadRight((Longest $labels)))  $($notes[$i])" }
    while ($true) {
      $answer = ReadText "  $(if ($many) { 'Numbers, with spaces between them' } else { 'Number' })$(if ($current) { " [$($current -join ' ')]" }): " $false
      if (-not $answer) { $answer = $current -join ' ' }
      $rows = @([regex]::Matches($answer, '\d{1,3}') | ForEach-Object { [int]$_.Value - 1 } | Where-Object { $_ -ge 0 -and $_ -lt $labels.Count } | Select-Object -Unique)
      if ($rows.Count) { if ($many) { return $rows } else { return $rows[0] } }
    }
  }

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
        if ($object) { [void]$members.Add(@{ Key = [regex]::Unescape($key.Text.Substring(1, $key.Text.Length - 2)); KeyAt = $keyAt; Value = $value }) } else { [void]$items.Add($value) }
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

  # What a file has of ours, or of the part with another name: address, key, default model and models. Nothing of what can't be
  # read.
  function Facts([string]$text, [string]$name = $Id) {
    $f = @{ Address = ''; ApiKey = ''; Default = ''; Models = @() }
    try { $top = ReadObject $text $true } catch { return $f }
    $f.ApiKey = Plain (Inside $top $name, 'key')
    $takes = { param($list) if ($list -and $null -ne $list.Items -and @($list.Items | Where-Object { (Plain $_) -ceq 'image' }).Count) { 'pictures' } else { 'text' } }
    # The names of the thinking levels; those with null there are not.
    $levels = { param($map) $used = @(if ($map -and $map.Members) { $map.Members | Where-Object { $_.Value.Text -cne 'null' } | ForEach-Object { if ($_.Key -ceq 'none') { 'off' } else { $_.Key } } }); if ($used.Count) { $used -join ', ' } else { 'none' } }
    $pi = Inside $top 'providers', $name
    if ($pi) {
      $f.Address = Plain (Inside $pi 'baseUrl')
      $list = Inside $pi 'models'
      if ($list -and $null -ne $list.Items) {
        $f.Models = @($list.Items | ForEach-Object { @{ Id = Plain (Inside $_ 'id'); Name = Plain (Inside $_ 'name'); Context = Plain (Inside $_ 'contextWindow'); Answer = Plain (Inside $_ 'maxTokens'); Takes = & $takes (Inside $_ 'input'); Levels = & $levels (Inside $_ 'thinkingLevelMap') } })
      }
    }
    $opencode = Inside $top 'provider', $name
    if ($opencode) {
      $f.Address = Plain (Inside $opencode 'options', 'baseURL')
      $list = Inside $opencode 'models'
      if ($list -and $null -ne $list.Members) {
        $f.Models = @($list.Members | ForEach-Object { @{ Id = $_.Key; Name = Plain (Inside $_.Value 'name'); Context = Plain (Inside $_.Value 'limit', 'context'); Answer = Plain (Inside $_.Value 'limit', 'output'); Takes = & $takes (Inside $_.Value 'modalities', 'input'); Levels = & $levels (Inside $_.Value 'variants') } })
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
        $was = $old.Models | Where-Object { $_.Id -ceq $m.Id } | Select-Object -First 1
        if (-not $was) { @{ Sort = 'models'; Text = "model added: $($m.Name), $(Number $m.Context) tokens of context" }; continue }
        if ($was.Name -cne $m.Name) { @{ Sort = 'names'; Text = "model renamed: $($was.Name) $Arrow $($m.Name)" } }
        if ($was.Context -ne $m.Context) { @{ Sort = 'context'; Text = "${of}context $(Number $was.Context) $Arrow $(Number $m.Context)" } }
        if ($was.Answer -ne $m.Answer) { @{ Sort = 'longest answer'; Text = "${of}longest answer $(Number $was.Answer) $Arrow $(Number $m.Answer)" } }
        if ($was.Takes -ne $m.Takes) { @{ Sort = 'pictures'; Text = "$of$(if ($m.Takes -eq 'pictures') { 'reads pictures now' } else { 'no longer reads pictures' })" } }
        if ($was.Levels -cne $m.Levels) { @{ Sort = 'thinking levels'; Text = "${of}thinking levels: $($m.Levels)" } }
      }
      if ($new.Models.Count) { foreach ($m in $old.Models) { if (@($new.Models | ForEach-Object { $_.Id }) -cnotcontains $m.Id) { @{ Sort = 'models'; Text = "model removed: $($m.Name)" } } } }
      if ($new.Default -and $new.Default -cne $old.Default) { @{ Sort = 'default model'; Text = "default model $(if ($old.Default) { "$(Named $old.Default) $Arrow " })$(Named $new.Default)" } }
    )
    if (-not $all.Count -and $new.Address) { $all = @(@{ Sort = 'other settings'; Text = 'other settings of the models' }) }
    $all
  }
  # The row of a model of ours, from what a setting has: PROVIDER/its-id. -1: none of them.
  function RowOf([string]$default) { for ($i = 0; $i -lt $Models.Count; $i++) { if ("$Id/$($Models[$i].Id)" -ceq $default) { return $i } }; -1 }
  function Named([string]$default) { $row = RowOf $default; if ($row -ge 0) { $Models[$row].Name } elseif ($default.StartsWith("$Id/")) { $default.Substring($Id.Length + 1) } else { $default } }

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
  # of its models. Where both names have a part, the one with the old name goes. With $loose it reads comments too, and only
  # finds out whether there is something to rename.
  function Rename([string]$text, [bool]$loose) {
    if (-not $text.Trim()) { return $text }
    $edits = New-Object Collections.ArrayList
    FindOld (ReadObject $text $loose) '' $edits
    if ($loose -and $edits.Count) { throw $NotJson }
    for ($i = $edits.Count - 1; $i -ge 0; $i--) { $text = $text.Substring(0, $edits[$i].At) + $edits[$i].New + $text.Substring($edits[$i].To) }
    $text
  }
  function FindOld($v, [string]$path, $edits) {
    $n = $OldId.Length
    if ($null -ne $v.Items) { foreach ($item in $v.Items) { FindOld $item "$path/" $edits } }
    elseif ($null -eq $v.Members) {
      if ($v.IsText -and (($v.Text -ceq """$OldId""" -and $path -cmatch '^/(defaultProvider|(enabled|disabled)_providers/)$') -or
          ($v.Text -cmatch "^""$OldId\\?/" -and $path -cmatch '^/(model|small_model|enabledModels/|(agents?|mode|commands?)/[^/]*/model)$'))) {
        [void]$edits.Add(@{ At = $v.Start + 1; To = $v.Start + 1 + $n; New = $Id })
      }
    } else {
      $all = $v.Members
      for ($i = 0; $i -lt $all.Count; $i++) {
        $m = $all[$i]
        if ($m.Key -ceq $OldId -and $null -ne $m.Value.Members -and $path -cmatch '^(/providers?)?$') {
          if (-not (Member $v $Id)) { [void]$edits.Add(@{ At = $m.KeyAt; To = $m.KeyAt + $n; New = $Id }) }
          elseif ($i -lt $all.Count - 1) { [void]$edits.Add(@{ At = $m.KeyAt - 1; To = $all[$i + 1].KeyAt - 1; New = '' }) }
          else { [void]$edits.Add(@{ At = $all[$i - 1].Value.End; To = $m.Value.End; New = '' }) }
          continue
        }
        if ($m.Key.StartsWith("$OldId/", 'Ordinal') -and $path -cmatch '^/(modelThinkingLevels|compaction/modelOverrides)$') { [void]$edits.Add(@{ At = $m.KeyAt; To = $m.KeyAt + $n; New = $Id }) }
        FindOld $m.Value "$path/$($m.Key.Replace('/', '|'))" $edits
      }
    }
  }

  # Puts our part of $add into $old. With $loose it reads comments too, and only finds out whether all of it is there already.
  function Merge([string]$old, [string]$add, [bool]$loose) {
    if (-not $old.Trim()) { $old = "{}`n" }
    [void](ReadObject $old $loose)
    foreach ($m in (ReadObject $add).Members) {
      if ($m.Key -ceq '$schema') { continue }
      $path = @($m.Key); $v = $m.Value
      if ($m.Key -cne $Id -and $null -ne $v.Members) { $path = @($m.Key, $Id); $v = (Member $v $Id).Value }
      $there = Inside (ReadObject $old $loose) $path
      if ($there -and (Tight $there) -ceq (Tight $v)) { continue }
      if ($loose) { throw $NotJson }
      $old = SetValue $old $path $add.Substring($v.Start, $v.End - $v.Start)
    }
    $old
  }

  # ---- the files ----

  # Works out what a file will be, without touching it. Its state: new, change, same, or why it has to be done by hand.
  # What is different from before is in Did.
  function Plan([string]$file, [string]$add, [string]$about, [int]$agent, [bool]$json = $true) {
    $real = $file; $old = ''; $did = @(); $secret = $about -eq $YourKey
    for ($n = 0; $n -lt 20; $n++) {
      $item = Get-Item -LiteralPath $real -Force -ErrorAction SilentlyContinue
      if (-not $item -or $item.LinkType -ne 'SymbolicLink') { break }
      $real = [IO.Path]::GetFullPath([IO.Path]::Combine((Split-Path $real), @($item.Target)[0]))
    }
    $new = $add; $from = ''; $byHand = $false
    try {
      if (Test-Path -LiteralPath $real) {
        $old = $from = [IO.File]::ReadAllText($real)
        if ($json) {
          try {
            if ($Move[$agent]) { $from = Rename $old }
            $new = Merge $from $add
          } catch {
            if ("$_" -ne $NotJson) { throw }
            $from = $old
            if ($Move[$agent]) { try { [void](Rename $old $true) } catch { try { [void](ReadObject $old $true); $byHand = $true } catch { } ; throw $NotJson } }
            $new = Merge $old $add $true
          }
        }
        $state = if ($new -ceq $old) { 'same' } else { 'change' }
      } else { $state = 'new' }
      if ($state -ne 'same') {
        # Whether something can be made in its folder, or where that will be, is only known by doing it.
        $folder = Split-Path $real
        while (-not (Test-Path -LiteralPath $folder)) { $folder = Split-Path $folder }
        $try = Join-Path $folder ".$Id-$PID"
        [IO.File]::Create($try).Dispose()
        [IO.File]::Delete($try)
        # Opens it for writing and closes it again.
        if ($state -eq 'change') { [IO.File]::Open($real, 'Open', 'ReadWrite', 'ReadWrite').Dispose() }
      }
    } catch { $state = if ("$_" -eq $NotJson) { "has comments or isn't plain JSON" } else { "can't be written to" } }
    if ($state -ne 'same' -and $state -ne 'new' -and $Had[$agent]) {
      if ($json) { $did = @(if ($from -cne $old) { @{ Sort = 'new name'; Text = "new name: $OldId $Arrow $Id" } }) + @(Changes (Facts $from $(if ($byHand) { $OldId } else { $Id })) (Facts $add)) } else { $a = Facts ''; $b = Facts ''; $a.ApiKey = "$old".Trim(); $b.ApiKey = $add; $did = @(Changes $a $b) }
      if ($did.Count) { $about = @($did | ForEach-Object { $_.Sort } | Select-Object -Unique) -join ', ' }
    }
    @{ File = $file; Real = $real; Add = $add; New = $new; State = $state; About = $about; Agent = $agent; Secret = $secret; Did = $did; Rename = $byHand }
  }

  function FileLine([string]$file, [string]$note) {
    if ((Short $file).Length + $note.Length + 6 -le $Cols) { Good "$(Short $file)  $Dim$note$Off" } else { Good (Short $file); Hint "  $note" }
  }

  # Each file is made whole beside its place, then takes it in one step.
  function WriteOne($p, [string]$stamp) {
    $folder = Split-Path $p.Real
    $made = "$($p.Real).$Id-$PID"
    $backup = ''
    try {
      [void][IO.Directory]::CreateDirectory($folder)
      if ($p.State -eq 'change') {
        $backup = "$($p.File).backup-$stamp"
        try { [IO.File]::Copy($p.Real, $backup, $true) } catch { [IO.File]::Delete($backup); throw }
        [IO.File]::Copy($p.Real, $made, $true)
      } else { [IO.File]::WriteAllText($made, '') }
      # On Windows the user's own folder is closed to others already.
      if ($IsWindows -eq $false -and ($p.State -eq 'new' -or $p.Secret)) { & chmod 600 $made }
      [IO.File]::WriteAllText($made, $p.New, (New-Object Text.UTF8Encoding $false))
      if ($p.State -eq 'change') {
        # It keeps the old one's permissions. (Not $null: that would be taken for an empty name.)
        [IO.File]::Replace($made, $p.Real, [NullString]::Value)
      } else { [IO.File]::Move($made, $p.Real) }
    } catch {
      if (Test-Path -LiteralPath $made) { Remove-Item -LiteralPath $made -Force -ErrorAction SilentlyContinue }
      GiveUp "Couldn't write $(Short $p.File). Is the disk full? What is listed above was written."
    }
    FileLine $p.File $p.About
    if ($backup) { Hint "  before: $(Split-Path $backup -Leaf)" }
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
  # $Move, whether what has the old name there is this server's, or moves to it, and so gets the new one.
  function FindEarlier {
    $from = '', ''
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
      else { $from[$i] = Origin $url; if (-not $from[$i]) { $from[$i] = 'another server' } }
    }
    if ($Had -notcontains $true) { return }
    Say ''
    Tell "You set up $(@(0, 1 | Where-Object { $Had[$_] } | ForEach-Object { $Agents[$_] }) -join ' and ') with this before. Now it's brought up to date."
    if ($from[0] -and $from[0] -ceq $from[1]) { Tell "Both are set up for $($from[0]) and move to this address."; return }
    for ($i = 0; $i -lt 2; $i++) { if ($from[$i]) { Tell "$($Agents[$i]) is set up for $($from[$i]) and moves to this address." } }
  }

  # Whether the server takes this key; $Now.Answer is what it said.
  function CheckKey([string]$key) {
    $Now.ApiKey = $key
    if ($Fancy) { Put "  ${Dim}Checking it$Dots$Off" }
    $a = $Now.Answer = AskServer '/v1/setup/models?details=1'
    if ($Fancy) { Put "`r$Esc[K" }
    if ($a.Status -eq 0) { GiveUp "Can't reach $Address. Check your connection, then try again." }
    if ($a.Status -ne 200 -and $a.Status -ne 401 -and $a.Status -ne 429) { GiveUp $a.Text }
    $a.Status -eq 200
  }

  # The key an earlier run left, if the server still takes it. With two different ones, the first that works, for both.
  function UseEarlier {
    if ($env:NEW_KEY) { return $false }
    $one = -not $Had[0] -or -not $Had[1] -or $Keys[0] -ceq $Keys[1]
    if ($Keys[0] -ceq $Keys[1]) { $Keys[1] = '' }
    for ($i = 0; $i -lt 2; $i++) {
      if (-not $Keys[$i]) { continue }
      $whose = if ($one) { 'he key you have' } else { "he key of $($Agents[$i])" }
      if (CheckKey $Keys[$i]) {
        Good "Using t$whose, $(Ending $Keys[$i])$(if (-not $one) { ', for both' })"
        Hint 'For another one, run $env:NEW_KEY=1 first.'
        return $true
      }
      Bad "T$whose, $(Ending $Keys[$i]), can't be used. $($Now.Answer.Text)"
    }
    $false
  }

  # The version of a program, or nothing.
  function VersionOf([string]$name) {
    $ErrorActionPreference = 'SilentlyContinue' # what a program says on its error stream would end this in 5.1
    $c = Get-Command $name -CommandType Application | Select-Object -First 1
    if ($c -and "$(& $c.Source --version 2>$null)" -match '\d+\.\d+\.\d+') { $Matches[0] }
  }

  # ---- one question after the other ----

  function Connect {
    Header

    FindEarlier
    Title 'Your API key'
    if (-not (UseEarlier)) {
      Hint 'Paste one from Settings > API keys. It stays hidden.'
      while ($true) {
        $key = (ReadText $(if ($Fancy) { "  $Accent$Pointer$Off " } else { '  > ' }) $true) -replace '\s', ''
        if (-not $key) { continue }
        if ($key -cnotmatch '^sk-inf-') { Bad "That isn't a key from here. They begin with sk-inf-."; continue }
        if ($key -cnotmatch $WholeKey) { Bad "That isn't a whole key. Copy it once more and paste it here."; continue }
        if (CheckKey $key) { break }
        Bad $Now.Answer.Text
      }
      Good 'Your key works'
    }

    # What there is to use: the same numbers that go into the files.
    $Models = @($Now.Answer.Text.Split("`n") | Where-Object { $_ } | ForEach-Object { $f = $_.Split("`t"); @{ Id = $f[0]; Name = $f[1]; Context = Number $f[2]; Answer = Number $f[3]; Takes = $(if ($f[4] -eq 'pictures') { 'reads pictures' } else { 'text only' }) } })
    if (-not $Models.Count) { GiveUp 'There is no model to use right now. Try again later.' }
    Title $(if ($Models.Count -eq 1) { 'This model is available' } else { "These $($Models.Count) models are available" })
    $wide = [Math]::Min((Longest @($Models | ForEach-Object { $_.Name })), $Cols - 19)
    $contexts = Longest @($Models | ForEach-Object { $_.Context }); $answers = Longest @($Models | ForEach-Object { $_.Answer })
    # The one with the most context, to suggest when one has to be named.
    $best = 0
    for ($i = 1; $i -lt $Models.Count; $i++) { if ([decimal]$Models[$i].Context.Replace(',', '') -gt [decimal]$Models[$best].Context.Replace(',', '')) { $best = $i } }
    foreach ($m in $Models) {
      if ($m -ne $Models[0]) { Say '' }
      Say "  $Accent$((Fit $m.Name $wide).PadRight($wide))$Off  $Dim$($m.Takes)$Off"
      Say "  $($m.Context.PadLeft($contexts)) tokens of context, answers up to $($m.Answer.PadLeft($answers))"
    }

    $versions = @($Agents | ForEach-Object { "$(VersionOf $_)" })
    $have = @($versions | ForEach-Object { $_ -ne '' })
    $notes = @(0, 1 | ForEach-Object { "$(if ($have[$_]) { $versions[$_] } else { 'not installed here' })$(if ($Had[$_]) { ', set up already' })" })
    $on = if ($Had -contains $true) { @($Had) } else { @($have) }
    $picked = @(Menu $true 'Space to pick, Enter to go on' 'Which agents?' $Agents $notes $on $(if ($on[1] -and -not $on[0]) { 1 } else { 0 }))
    $chosen = @($picked | ForEach-Object { $Agents[$_] }) -join ' and '
    Good $chosen

    Title "Which model should $chosen begin with?"
    $gone = @(); $kept = $false
    foreach ($i in $picked) {
      $both = $picked.Count -eq 2 -and $Defaults[0] -ceq $Defaults[1]
      if ($both -and $i -eq 1) { break }
      $begins = if ($both) { 'Both begin' } else { "$($Agents[$i]) begins" }
      if (-not $Defaults[$i]) { Tell "No default model is set in $(if ($both) { 'either' } else { $Agents[$i] }) now."; $kept = $true }
      elseif ((RowOf $Defaults[$i]) -lt 0 -and $Defaults[$i].StartsWith("$Id/")) { Bad "$begins with $(Named $Defaults[$i]) now, which isn't available any more."; $gone += $i }
      else { Tell "$begins with $(Named $Defaults[$i]) now."; $kept = $true }
    }
    # Each row: its text, a note, the model and the agents it is for.
    $choices = @(@{ Label = 'Keep it as it is'; Note = ''; Row = -1; Who = @() })
    # Another agent's default isn't touched by replacing the one that's gone.
    if ($gone.Count -and $kept) { $choices += @{ Label = "$($Models[$best].Name), only in $($Agents[$gone[0]])"; Note = ''; Row = $best; Who = $gone } }
    $unit = ' tokens of context'
    if ((Longest @($Models | ForEach-Object { $_.Name })) + $contexts + $unit.Length + 9 -gt $Cols) { $unit = ' tokens' }
    for ($i = 0; $i -lt $Models.Count; $i++) {
      $choices += @{ Label = Fit $Models[$i].Name ($Cols - $contexts - $unit.Length - 9); Note = $Models[$i].Context.PadLeft($contexts) + $unit; Row = $i; Who = $picked }
    }
    $at = if (-not $gone.Count) { 0 } elseif ($kept) { 1 } else { $best + 1 }
    $choice = $choices[(Menu $false 'Up and down to choose, Enter to go on' '' @($choices | ForEach-Object { $_.Label }) @($choices | ForEach-Object { $_.Note }) @() $at)]
    Good $(if ($choice.Row -lt 0) { 'It stays as it is' } else { $choice.Label })
    # Whether an agent now begins with one of our models.
    $first = @(0, 1 | ForEach-Object { $choice.Who -contains $_ -or (RowOf $Defaults[$_]) -ge 0 })

    $asked = if ($choice.Row -ge 0) { "&default=$([Uri]::EscapeDataString($Models[$choice.Row].Id))" }
    $plans = @()
    if ($picked -contains 0) {
      $plans += Plan (Join-Path $PiFolder 'models.json') (Settings '/v1/setup/pi?provider=host') (CountModels) 0
      if ($Fine -notcontains $plans[0].State) { $Move[0] = $false } # what still has the old name there needs its key and its default model
      $plans += Plan (Join-Path $PiFolder 'auth.json') "{`n  ""$Id"": {`n    ""type"": ""api_key"",`n    ""key"": ""$($Now.ApiKey)""`n  }`n}`n" $YourKey 0
      $file = Join-Path $PiFolder 'settings.json'
      if ($choice.Who -contains 0) { $plans += Plan $file (Settings "/v1/setup/pi/default?provider=host$asked") 'default model' 0 }
      elseif ($Move[0] -and (Test-Path -LiteralPath $file)) { $p = Plan $file '{}' '' 0; if ($p.State -ne 'same' -and ($p.Rename -or $p.Did.Count)) { $plans += $p } }
    }
    if ($picked -contains 1) {
      $default = $choice.Who -contains 1
      $plans += Plan (Join-Path $OpencodeKeys "$Id.key") $Now.ApiKey $YourKey 1 $false
      $p = Plan $OpencodeFile (Settings "/v1/setup/opencode?provider=host$(if ($default) { $asked })") "$(CountModels)$(if ($default) { ', default model' })" 1
      $plans += $p
      # Last, when nothing needs it any more.
      $file = Join-Path $OpencodeKeys "$OldId.key"
      if ($Move[1] -and $Fine -contains $p.State -and (Test-Path -LiteralPath $file)) { $plans += @{ File = $file; State = 'remove'; About = 'removed, it has the new name now'; Agent = 1; Did = @() } }
    }

    Title 'Your files'
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $byHand = @()
    $Now.Writing = $true
    [Console]::TreatControlCAsInput = $true # from here it's a moment, and all or nothing is better
    try {
      foreach ($p in $plans) {
        if ($p.State -eq 'new' -or $p.State -eq 'change') { WriteOne $p $stamp }
        elseif ($p.State -eq 'remove') {
          try { [IO.File]::Delete($p.File) } catch { GiveUp "Couldn't remove $(Short $p.File). What is listed above was written." }
          FileLine $p.File $p.About
        } elseif ($p.State -eq 'same') { FileLine $p.File 'already up to date' }
        else { $byHand += $p }
      }
    } finally { [Console]::TreatControlCAsInput = $false }
    # In a few lines what is different from before. What is true of one agent only, where both were set up, says which.
    $written = @($plans | Where-Object { $_.State -eq 'new' -or $_.State -eq 'change' -or $_.State -eq 'remove' })
    if ($Had -contains $true) {
      if (-not $written.Count -and -not $byHand.Count) { Say ''; Good 'Everything was up to date already. Nothing was written.' }
      $lines = @(foreach ($p in $written) { foreach ($d in $p.Did) { @{ Agent = $p.Agent; Text = $d.Text } } })
      if ($lines.Count) { Title 'What changed' }
      foreach ($text in @($lines | ForEach-Object { $_.Text } | Select-Object -Unique)) {
        $of = @($lines | Where-Object { $_.Text -ceq $text } | ForEach-Object { $_.Agent } | Select-Object -Unique)
        Tell "$(if ($picked.Count -eq 2 -and $of.Count -eq 1) { "$($Agents[$of[0]]): " })$text"
      }
    }
    foreach ($p in $byHand) {
      Say ''
      Bad "$(Short $p.File) $($p.State), so I left it as it is."
      foreach ($d in $p.Did) { Say "    $($d.Text)" }
      if ($p.Rename) { Wrap "$OldId is called $Id now: put the new name in its place there, wherever it is, and take out what is there twice." | ForEach-Object { Say "    $_" } }
      if ($p.Add -eq '{}') { continue }
      Say "    Add this to it yourself, each part to the one of the same`n    name if there is one:`n"
      Say $p.Add.TrimEnd().Replace($Now.ApiKey, 'YOUR_KEY') # the key stays off the screen here too
    }

    Title $(if ($byHand) { 'After that, start with' } else { 'Start with' })
    if ($picked -contains 0) {
      Say "  ${Accent}pi$(if (-not $first[0]) { " --model $Id/$($Models[$best].Id)" })$Off"
      if (-not $have[0]) { Hint "It isn't installed here yet: https://pi.dev" }
    }
    if ($picked -contains 1) {
      Say "  ${Accent}opencode$Off$(if (-not $first[1]) { '  then choose the model with /models' })"
      if (-not $have[1]) { Hint "It isn't installed here yet: https://opencode.ai" }
    }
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
  $Now = @{ ApiKey = ''; Answer = $null; Writing = $false }
  $WholeKey = '^sk-inf-[A-Za-z0-9]+$'
  $Had = $false, $false; $Keys = '', ''; $Defaults = '', ''; $Move = $false, $false
  $Fine = 'new', 'change', 'same'
  $PiFolder = Join-Path $UserHome '.pi/agent'
  if ($env:PI_CODING_AGENT_DIR) { $PiFolder = $env:PI_CODING_AGENT_DIR -replace '^~(?=$|[\\/])', $UserHome.Replace('$', '$$') }
  $PiFolder = [IO.Path]::GetFullPath($PiFolder)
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
