# Sets up a coding agent on this computer (pi or opencode) with the models of the server this came from.
#
# It asks for an API key, which agents to set up and whether to make a model their default one. Then it writes to these files,
# and nowhere else. Whatever else is in them stays, and a file that was there before gets a dated copy beside it:
#   pi         ~\.pi\agent\auth.json (the key), models.json, and settings.json for the default model
#   opencode   ~\.local\share\opencode\inference-v1.key (the key), ~\.config\opencode\opencode.json
#
# For Windows PowerShell 5.1 and PowerShell 7, with nothing else. connect.sh is the same for macOS and Linux: what one says and
# does, the other does too. Only ASCII in here, so that it also works saved as a file. All of it is one block, so a download
# that breaks off does nothing, and nothing of it stays in the session.
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $Address = '@@ADDRESS@@'
  $Product = '@@PRODUCT@@'
  $Id = 'inference-v1'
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

  function Say([string]$text) { Write-Host $text }
  function Put([string]$text) { Write-Host $text -NoNewline }
  function Title([string]$text) { Say "`n  $Bold$text$Off" }
  function Hint([string]$text) { Say "  $Dim$text$Off" }
  function Good([string]$text) { Say "  $Green$Check$Off $text" }
  function Bad([string]$text) {
    $line = ''; $lines = @()
    foreach ($word in $text.Split(' ')) {
      if ($line -and $line.Length + $word.Length + 1 -gt $Cols - 5) { $lines += $line; $line = $word } elseif ($line) { $line += " $word" } else { $line = $word }
    }
    Say "  $Red$Cross$Off $((@($lines) + $line) -join "`n    ")"
  }
  function GiveUp([string]$text) { Bad $text; Say ''; throw $GaveUp }
  function Short([string]$path) { if ($path.StartsWith($UserHome + [IO.Path]::DirectorySeparatorChar, 'OrdinalIgnoreCase')) { '~' + $path.Substring($UserHome.Length) } else { $path } }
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
    Title $title
    $n = $labels.Count
    if (-not $Fancy -or $n + 4 -gt $Rows) { return MenuPlain $many $labels $notes $on $at }
    $wide = [Math]::Min(($labels | Measure-Object -Property Length -Maximum).Maximum, $Cols - 8)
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
    for ($i = 0; $i -lt $labels.Count; $i++) { Say "  $($i + 1)  $($labels[$i])  $($notes[$i])" }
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

  $JsonToken = [regex]'\G[ \t\r\n]*(?:(?<text>"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*")|(?<other>-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?(?![0-9A-Za-z.+-])|true\b|false\b|null\b)|(?<mark>[{}\[\],:]))'
  $NotJson = 'connect: not JSON'

  # The value at $p.At: where it begins and ends, and an object's members.
  function ReadValue($p, [int]$depth) {
    $t = NextToken $p
    $v = @{ Start = $t.At; End = $p.At; Members = $null }
    if ($t.Mark -eq '') { return $v }
    if ($depth -gt 200 -or ($t.Mark -ne '{' -and $t.Mark -ne '[')) { throw $NotJson }
    $object = $t.Mark -eq '{'
    $close = if ($object) { '}' } else { ']' }
    $members = New-Object Collections.ArrayList
    $before = $p.At
    if ((NextToken $p).Mark -ne $close) {
      $p.At = $before
      do {
        if ($object) {
          $key = NextToken $p
          if (-not $key.IsText -or (NextToken $p).Mark -ne ':') { throw $NotJson }
        }
        $value = ReadValue $p ($depth + 1)
        if ($object) { [void]$members.Add(@{ Key = [regex]::Unescape($key.Text.Substring(1, $key.Text.Length - 2)); Value = $value }) }
        $after = (NextToken $p).Mark
      } while ($after -eq ',')
      if ($after -ne $close) { throw $NotJson }
    }
    $v.End = $p.At
    if ($object) { $v.Members = $members }
    $v
  }
  function NextToken($p) {
    $m = $JsonToken.Match($p.Text, $p.At)
    if (-not $m.Success) { throw $NotJson }
    $p.At = $m.Index + $m.Length
    $g = if ($m.Groups['text'].Success) { $m.Groups['text'] } elseif ($m.Groups['other'].Success) { $m.Groups['other'] } else { $m.Groups['mark'] }
    @{ At = $g.Index; Text = $g.Value; Mark = $m.Groups['mark'].Value; IsText = $m.Groups['text'].Success }
  }
  function ReadObject([string]$text) {
    $p = @{ Text = $text; At = 0 }
    $v = ReadValue $p 0
    if ($null -eq $v.Members -or $text.Substring($p.At).Trim(" `t`r`n".ToCharArray())) { throw $NotJson }
    $v
  }
  function Member($object, [string]$key) { $object.Members | Where-Object { $_.Key -ceq $key } | Select-Object -Last 1 }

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
  # Puts our part of $add into $old.
  function Merge([string]$old, [string]$add) {
    if (-not $old.Trim()) { $old = "{}`n" }
    [void](ReadObject $old)
    foreach ($m in (ReadObject $add).Members) {
      if ($m.Key -ceq '$schema') { continue }
      $path = @($m.Key); $v = $m.Value
      if ($m.Key -cne $Id -and $null -ne $v.Members) { $path = @($m.Key, $Id); $v = (Member $v $Id).Value }
      $old = SetValue $old $path $add.Substring($v.Start, $v.End - $v.Start)
    }
    $old
  }

  # ---- the files ----

  # Works out what a file will be, without touching it. Its state: new, change, same, or why it has to be done by hand.
  function Plan([string]$file, [string]$add, [string]$about, [bool]$json = $true) {
    $real = $file
    for ($n = 0; $n -lt 20; $n++) {
      $item = Get-Item -LiteralPath $real -Force -ErrorAction SilentlyContinue
      if (-not $item -or $item.LinkType -ne 'SymbolicLink') { break }
      $real = [IO.Path]::GetFullPath([IO.Path]::Combine((Split-Path $real), @($item.Target)[0]))
    }
    $new = $add
    try {
      # Whether something can be made in its folder, or where that will be, is only known by doing it.
      $folder = Split-Path $real
      while (-not (Test-Path -LiteralPath $folder)) { $folder = Split-Path $folder }
      $try = Join-Path $folder ".$Id-$PID"
      [IO.File]::Create($try).Dispose()
      [IO.File]::Delete($try)
      if (-not (Test-Path -LiteralPath $real)) { $state = 'new' }
      else {
        $old = [IO.File]::ReadAllText($real)
        # Opens it for writing and closes it again.
        [IO.File]::Open($real, 'Open', 'ReadWrite', 'ReadWrite').Dispose()
        if ($json) { $new = Merge $old $add }
        $state = if ($new -ceq $old) { 'same' } else { 'change' }
      }
    } catch { $state = if ("$_" -eq $NotJson) { "has comments or isn't plain JSON" } else { "can't be written to" } }
    @{ File = $file; Real = $real; Add = $add; New = $new; State = $state; About = $about }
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
      if ($IsWindows -eq $false -and ($p.State -eq 'new' -or $p.About -eq $YourKey)) { & chmod 600 $made }
      [IO.File]::WriteAllText($made, $p.New, (New-Object Text.UTF8Encoding $false))
      if ($p.State -eq 'change') {
        # It keeps the old one's permissions. (Not $null: that would be taken for an empty name.)
        [IO.File]::Replace($made, $p.Real, [NullString]::Value)
      } else { [IO.File]::Move($made, $p.Real) }
    } catch {
      if (Test-Path -LiteralPath $made) { Remove-Item -LiteralPath $made -Force -ErrorAction SilentlyContinue }
      GiveUp "Couldn't write $(Short $p.File). Is the disk full? What is listed above was written."
    }
    Good "$(Short $p.File)  $Dim$($p.About)$Off"
    if ($backup) { Hint "  before: $(Split-Path $backup -Leaf)" }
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

    Title 'Your API key'
    Hint 'From Settings > API keys. It stays hidden as you paste it.'
    while ($true) {
      $Now.ApiKey = (ReadText $(if ($Fancy) { "  $Accent$Pointer$Off " } else { '  > ' }) $true) -replace '\s', ''
      if (-not $Now.ApiKey) { continue }
      if ($Now.ApiKey -cnotmatch '^sk-inf-') { Bad "That isn't a key from here. They begin with sk-inf-."; continue }
      if ($Now.ApiKey -cnotmatch '^sk-inf-[A-Za-z0-9]+$') { Bad "That isn't a whole key. Copy it once more and paste it here."; continue }
      if ($Fancy) { Put "  ${Dim}Checking it$([char]0x2026)$Off" }
      $a = AskServer '/v1/setup/models'
      if ($Fancy) { Put "`r$Esc[K" }
      if ($a.Status -eq 200) { break }
      if ($a.Status -eq 0) { GiveUp "Can't reach $Address. Check your connection, then try again." }
      if ($a.Status -ne 401 -and $a.Status -ne 429) { GiveUp $a.Text }
      Bad $a.Text
    }
    $Models = @($a.Text.Split("`n") | Where-Object { $_ } | ForEach-Object { $f = $_.Split("`t"); @{ Id = $f[0]; Name = $f[1] } })
    if (-not $Models.Count) { GiveUp 'There is no model to use right now. Try again later.' }
    Good "It works, with $(if ($Models.Count -eq 1) { $Models[0].Name } else { CountModels })"

    $names = 'pi', 'opencode'
    $versions = @($names | ForEach-Object { "$(VersionOf $_)" })
    $have = @($versions | ForEach-Object { $_ -ne '' })
    $notes = @($versions | ForEach-Object { if ($_) { $_ } else { 'not installed here' } })
    $chosen = @(Menu $true 'Space to pick, Enter to go on' 'Which agents?' $names $notes @($have) $(if ($have[1] -and -not $have[0]) { 1 } else { 0 }))
    $pi = $chosen -contains 0; $opencode = $chosen -contains 1
    Good (@($chosen | ForEach-Object { $names[$_] }) -join ' and ')

    $model = $Models[0]
    $help = 'Up and down to choose, Enter to go on'
    if ($Models.Count -gt 1) {
      $model = $Models[(Menu $false $help 'Which model to start with?' @($Models | ForEach-Object { $_.Name }) @($Models | ForEach-Object { '' }) @() 0)]
      Good $model.Name
    }
    $default = 1 -eq (Menu $false $help 'Make it the default model?' ('No', 'Yes') ('keep the default you have', "begin with $($model.Name)") @() 0)
    Good $(if ($default) { "Yes, $($model.Name)" } else { 'No' })

    $asked = "?default=$([Uri]::EscapeDataString($model.Id))"
    $plans = @()
    if ($pi) {
      $folder = Join-Path $UserHome '.pi/agent'
      if ($env:PI_CODING_AGENT_DIR) { $folder = $env:PI_CODING_AGENT_DIR -replace '^~(?=$|[\\/])', $UserHome.Replace('$', '$$') }
      $folder = [IO.Path]::GetFullPath($folder)
      $plans += Plan (Join-Path $folder 'auth.json') "{`n  ""$Id"": {`n    ""type"": ""api_key"",`n    ""key"": ""$($Now.ApiKey)""`n  }`n}`n" $YourKey
      $plans += Plan (Join-Path $folder 'models.json') (Settings '/v1/setup/pi') (CountModels)
      if ($default) { $plans += Plan (Join-Path $folder 'settings.json') (Settings "/v1/setup/pi/default$asked") 'default model' }
    }
    if ($opencode) {
      $folder = if ($env:XDG_CONFIG_HOME) { $env:XDG_CONFIG_HOME } else { Join-Path $UserHome '.config' }
      $folder = [IO.Path]::GetFullPath((Join-Path $folder 'opencode'))
      $file = Join-Path $folder 'opencode.json'
      if (-not (Test-Path -LiteralPath $file) -and (Test-Path -LiteralPath "${file}c")) { $file += 'c' }
      $plans += Plan ([IO.Path]::GetFullPath((Join-Path $UserHome ".local/share/opencode/$Id.key"))) $Now.ApiKey $YourKey $false
      $plans += Plan $file (Settings "/v1/setup/opencode$(if ($default) { $asked })") "$(CountModels)$(if ($default) { ', default model' })"
    }

    Title 'Your files'
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $byHand = @()
    $Now.Writing = $true
    [Console]::TreatControlCAsInput = $true # from here it's a moment, and all or nothing is better
    try {
      foreach ($p in $plans) {
        if ($p.State -eq 'new' -or $p.State -eq 'change') { WriteOne $p $stamp }
        elseif ($p.State -eq 'same') { Good "$(Short $p.File)  ${Dim}already up to date$Off" }
        else { $byHand += $p }
      }
    } finally { [Console]::TreatControlCAsInput = $false }
    foreach ($p in $byHand) {
      Say ''
      Bad "$(Short $p.File) $($p.State), so I left it as it is."
      Say "    Add this to it yourself, each part to the one of the same`n    name if there is one:`n"
      Say $p.Add.TrimEnd().Replace($Now.ApiKey, 'YOUR_KEY') # the key stays off the screen here too
    }

    Title $(if ($byHand) { 'After that, start with' } else { 'Start with' })
    if ($pi) {
      Say "  ${Accent}pi$(if (-not $default) { " --model $Id/$($model.Id)" })$Off"
      if (-not $have[0]) { Hint "It isn't installed here yet: https://pi.dev" }
    }
    if ($opencode) {
      Say "  ${Accent}opencode$Off$(if (-not $default) { '  then choose the model with /models' })"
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
  $Now = @{ ApiKey = ''; Writing = $false }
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
