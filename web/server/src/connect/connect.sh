#!/usr/bin/env bash
# Sets up a coding agent on this computer (pi or opencode) with the models of the server this came from.
#
# It asks for an API key, which agents to set up and whether to make a model their default one. Then it writes to these files,
# and nowhere else. Whatever else is in them stays, and a file that was there before gets a dated copy beside it:
#   pi         ~/.pi/agent/auth.json (the key), models.json, and settings.json for the default model
#   opencode   ~/.local/share/opencode/inference-v1.key (the key), ~/.config/opencode/opencode.json
#
# For bash 3.2 and newer, with curl. All of it is in main, which the last line calls, so a download that breaks off does nothing.

[ -n "$BASH_VERSION" ] || { echo 'This needs bash: curl -fsSL @@ADDRESS@@/connect.sh | bash' >&2; exit 1; }

main() {
  ADDRESS='@@ADDRESS@@'
  PRODUCT='@@PRODUCT@@'
  ID=inference-v1
  FILES=() REALS=() STATES=() ABOUT=() SECRET=()
  umask 077

  command -v curl >/dev/null || { echo 'This needs curl. Install it, then try again.' >&2; exit 1; }
  # The script itself comes in through standard input, so questions and answers go through the terminal.
  if ! (: <>/dev/tty) 2>/dev/null; then
    printf '%s\n' 'This asks a few questions, so it needs a terminal. Open one and run:' "  curl -fsSL $ADDRESS/connect.sh | bash" >&2
    exit 1
  fi
  exec 3<>/dev/tty 1>&3
  SAVED=$(stty -g <&3)
  TMP=$(mktemp -d "${TMPDIR:-/tmp}/connect.XXXXXX") || exit 1
  trap leave EXIT
  trap stop INT TERM HUP
  look

  header
  ask_key
  ask_agents
  ask_default
  prepare
  write_files
  finish
}

# ---- how it looks ----

look() {
  local size
  size=$(stty size <&3 2>/dev/null)
  ROWS=${size% *} COLS=${size#* }
  [ "${ROWS:-0}" -gt 0 ] 2>/dev/null || ROWS=24
  [ "${COLS:-0}" -gt 0 ] 2>/dev/null || COLS=80
  FANCY=1 ACCENT=$'\033[38;5;173m' GREEN=$'\033[32m' RED=$'\033[31m' BOLD=$'\033[1m' DIM=$'\033[2m' OFF=$'\033[0m'
  [ -z "$NO_COLOR" ] || ACCENT='' GREEN='' RED=''
  case ${TERM:-dumb} in dumb) FANCY='' ACCENT='' GREEN='' RED='' BOLD='' DIM='' OFF='' ;; esac
}

header() {
  printf '\n'
  printf '  %s%s%s   %s\n' \
    "$ACCENT" '  ▄▄█████▄▄ ' "$OFF" '' \
    "$ACCENT" '▄███▀██▀███▄' "$OFF" "$BOLD$PRODUCT$OFF" \
    "$ACCENT" '████ ██ ████' "$OFF" 'Set up your coding agent' \
    "$ACCENT" '▀██████████▀' "$OFF" "$DIM$ADDRESS$OFF" \
    "$ACCENT" '  ▀▀████▀▀  ' "$OFF" ''
}

title() { printf '\n  %s%s%s\n' "$BOLD" "$1" "$OFF"; }
hint() { printf '  %s%s%s\n' "$DIM" "$1" "$OFF"; }
good() { printf '  %s✓%s %s\n' "$GREEN" "$OFF" "$1"; }
bad() { printf '  %s✗%s %s\n' "$RED" "$OFF" "$(printf '%s' "$1" | fold -s -w $((COLS - 5)) | sed '2,$s/^/    /')"; }
# A path as people write it.
short() { case $1 in "$HOME"/*) printf '~%s' "${1#"$HOME"}" ;; *) printf '%s' "$1" ;; esac; }
models() { if [ "${#MODEL_IDS[@]}" = 1 ]; then printf '1 model'; else printf '%s models' "${#MODEL_IDS[@]}"; fi; }

leave() {
  stty "$SAVED" <&3 2>/dev/null
  [ -z "$FANCY" ] || printf '\033[?25h'
  rm -rf "$TMP"
}
stop() {
  printf '\n\n  Stopped. Nothing was changed.\n\n'
  exit 130
}
give_up() {
  bad "$1"
  printf '\n'
  exit 1
}

# ---- the keyboard ----

# One key press, in K.
key() {
  local c='' rest=''
  IFS= read -rsn1 c <&3 || stop
  case $c in
    '') K=enter ;;
    ' ') K=space ;;
    $'\177' | $'\b') K=back ;;
    $'\025') K=clear ;;
    $'\004') stop ;;
    $'\033')
      # An arrow is three characters, and other keys are more: all of them, so that none is taken for an answer.
      K=other
      IFS= read -rsn1 -t 1 c <&3 || return
      case $c in '[' | O) while IFS= read -rsn1 -t 1 c <&3; do rest=$rest$c; case $c in [A-Za-z~]) break ;; esac; done ;; esac
      case $rest in A) K=up ;; B) K=down ;; esac
      ;;
    *) K=$c ;;
  esac
}

# Ready for single keys. What was typed or pasted before the question was there doesn't answer it.
keys_on() {
  stty -echo -icanon min 0 time 0 <&3
  dd bs=4096 count=1 <&3 >/dev/null 2>&1
  stty min 1 time 0 <&3
}
keys_off() { stty "$SAVED" <&3; }

# The API key, in KEY: a dot for each character, up to 32.
read_hidden() {
  local dots n
  KEY=''
  if [ -z "$FANCY" ]; then
    printf '  > '
    stty -echo <&3
    IFS= read -r KEY <&3 || stop
    keys_off
    printf '\n'
    return
  fi
  keys_on
  while :; do
    n=${#KEY} dots=''
    [ "$n" -le 32 ] || n=32
    while [ "${#dots}" -lt "$n" ]; do dots=$dots.; done
    printf '\r  %s›%s %s\033[K' "$ACCENT" "$OFF" "${dots//./•}"
    key
    case $K in
      enter) break ;;
      back) KEY=${KEY%?} ;;
      clear) KEY='' ;;
      space | up | down | other) ;;
      *) KEY=$KEY$K ;;
    esac
  done
  printf '\r\033[K'
  keys_off
}

# Chooses among LABELS, with NOTES beside them, beginning at row AT. "many": what is picked is 1 in ON. "one": the row is AT.
menu() {
  local kind=$1 help=$2 n=${#LABELS[@]} wide=0 drawn='' warn='' i row note
  title "$3"
  if [ -z "$FANCY" ] || [ $((n + 4)) -gt "$ROWS" ]; then menu_plain "$kind"; return; fi
  for ((i = 0; i < n; i++)); do [ "${#LABELS[i]}" -le "$wide" ] || wide=${#LABELS[i]}; done
  [ "$wide" -le $((COLS - 8)) ] || wide=$((COLS - 8))
  keys_on
  printf '\033[?25l'
  while :; do
    [ -z "$drawn" ] || printf '\033[%dA' $((n + 1))
    drawn=1
    if [ -n "$warn" ]; then printf '  %s%s%s\033[K\n' "$RED" "$warn" "$OFF"; else printf '  %s%s%s\033[K\n' "$DIM" "$help" "$OFF"; fi
    warn=''
    for ((i = 0; i < n; i++)); do
      row='  '
      [ "$i" != "$AT" ] || row="$ACCENT›$OFF "
      if [ "$kind" = many ]; then if [ "${ON[i]}" = 1 ]; then row="$row$ACCENT●$OFF "; else row="$row$DIM○$OFF "; fi; fi
      note=${NOTES[i]}
      [ $((wide + ${#note} + 9)) -le "$COLS" ] || note=''
      if [ "$i" = "$AT" ]; then row=$row$BOLD; fi
      printf "  %s%-${wide}s%s  %s%s%s\033[K\n" "$row" "${LABELS[i]:0:wide}" "$OFF" "$DIM" "$note" "$OFF"
    done
    key
    case $K in
      up | k) AT=$(((AT + n - 1) % n)) ;;
      down | j) AT=$(((AT + 1) % n)) ;;
      space) [ "$kind" = one ] || ON[AT]=$((1 - ON[AT])) ;;
      enter)
        [ "$kind" = many ] || break
        case ${ON[*]} in *1*) break ;; esac
        warn='Pick at least one with Space.'
        ;;
    esac
  done
  # What was chosen takes the place of the list.
  printf '\033[%dA\033[J\033[?25h' $((n + 1))
  keys_off
}

# The same for a terminal that can't move the cursor, by number.
menu_plain() {
  local n=${#LABELS[@]} i now='' answer one good_ones
  for ((i = 0; i < n; i++)); do
    printf '  %s  %s  %s\n' $((i + 1)) "${LABELS[i]}" "${NOTES[i]}"
    if [ "$1" = many ]; then [ "${ON[i]}" != 1 ] || now="$now $((i + 1))"; fi
  done
  [ "$1" = many ] || now=" $((AT + 1))"
  while :; do
    if [ "$1" = many ]; then printf '  Numbers, with spaces between them'; else printf '  Number'; fi
    [ -z "$now" ] || printf ' [%s]' "${now# }"
    printf ': '
    IFS= read -r answer <&3 || stop
    answer=${answer:-$now}
    answer=${answer//[!0-9]/ }
    good_ones=''
    for one in $answer; do [ "${#one}" -lt 4 ] && [ "$one" -ge 1 ] && [ "$one" -le "$n" ] && good_ones="$good_ones $((one - 1))"; done
    [ -n "$good_ones" ] || continue
    for ((i = 0; i < n; i++)); do ON[i]=0; done
    for one in $good_ones; do ON[one]=1 AT=$one; done
    return
  done
}

# ---- the questions ----

# Asks the server, with the key; the answer goes to a file. The key isn't among curl's arguments, where others on this
# computer could see it.
ask_server() {
  local path=$1 to=$2
  shift 2
  STATUS=$(printf 'header = "Authorization: Bearer %s"\n' "$KEY" | curl -sS -K - -m 30 -G "$@" -o "$to" -w '%{http_code}' "$ADDRESS$path" 2>/dev/null) || STATUS=000
}
# What the server said was wrong.
reason() {
  local text
  text=$(sed -n 's/.*"message":"\([^"\\]*\).*/\1/p' "$TMP/answer" 2>/dev/null | tr -d '[:cntrl:]')
  printf '%s' "${text:-The server answered with an error ($STATUS). Try again later.}"
}

ask_key() {
  local id name
  title 'Your API key'
  hint "From Settings > API keys. It stays hidden as you paste it."
  while :; do
    read_hidden
    KEY=${KEY//[[:space:]]/}
    case $KEY in
      '') continue ;;
      sk-inf-*[!A-Za-z0-9]* | sk-inf-) bad "That isn't a whole key. Copy it once more and paste it here."; continue ;;
      sk-inf-*) ;;
      *) bad "That isn't a key from here. They begin with sk-inf-."; continue ;;
    esac
    [ -z "$FANCY" ] || printf '  %sChecking it…%s' "$DIM" "$OFF"
    ask_server /v1/setup/models "$TMP/answer"
    [ -z "$FANCY" ] || printf '\r\033[K'
    case $STATUS in
      200) break ;;
      401 | 429) bad "$(reason)" ;;
      000) give_up "Can't reach $ADDRESS. Check your connection, then try again." ;;
      *) give_up "$(reason)" ;;
    esac
  done
  MODEL_IDS=() MODEL_NAMES=()
  while IFS=$'\t' read -r id name; do MODEL_IDS+=("$id") MODEL_NAMES+=("$name"); done <"$TMP/answer"
  [ "${#MODEL_IDS[@]}" -gt 0 ] || give_up 'There is no model to use right now. Try again later.'
  if [ "${#MODEL_IDS[@]}" = 1 ]; then good "It works, with ${MODEL_NAMES[0]}"; else good "It works, with $(models)"; fi
}

# The version of a program, or nothing.
version_of() { "$1" --version </dev/null 2>/dev/null | grep -Eo '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1; }

ask_agents() {
  local i chosen=''
  # Where opencode's own installer puts it: a terminal that was open before doesn't know the folder yet.
  PATH=$PATH:$HOME/.opencode/bin
  LABELS=(pi opencode) NOTES=() ON=() AT=0
  for i in 0 1; do
    NOTES[i]=$(version_of "${LABELS[i]}")
    if [ -n "${NOTES[i]}" ]; then ON[i]=1; else ON[i]=0 NOTES[i]='not installed here'; fi
  done
  [ "${ON[0]}${ON[1]}" != 01 ] || AT=1
  HAVE_PI=${ON[0]} HAVE_OPENCODE=${ON[1]}
  menu many 'Space to pick, Enter to go on' 'Which agents?'
  PI=${ON[0]} OPENCODE=${ON[1]}
  [ "$PI" = 0 ] || chosen=pi
  [ "$OPENCODE" = 0 ] || chosen=${chosen:+$chosen and }opencode
  good "$chosen"
}

ask_default() {
  local i
  AT=0
  if [ "${#MODEL_IDS[@]}" -gt 1 ]; then
    LABELS=("${MODEL_NAMES[@]}") NOTES=()
    for ((i = 0; i < ${#MODEL_IDS[@]}; i++)); do NOTES[i]=''; done
    menu one 'Up and down to choose, Enter to go on' 'Which model to start with?'
    good "${MODEL_NAMES[AT]}"
  fi
  MODEL=${MODEL_IDS[AT]} MODEL_NAME=${MODEL_NAMES[AT]}
  LABELS=(No Yes) NOTES=('keep the default you have' "begin with ${MODEL_NAMES[AT]}") AT=0
  menu one 'Up and down to choose, Enter to go on' 'Make it the default model?'
  DEFAULT=$AT
  if [ "$DEFAULT" = 1 ]; then good "Yes, $MODEL_NAME"; else good 'No'; fi
}

# ---- the files ----

# Puts our part of one JSON file (ADD, as the server made it) into the text of another (standard input), and leaves all the
# rest as it's written, to the last space. Ends with 0; 3: nothing to change; 4: it isn't plain JSON. (awk, because every
# computer has it. The one of a Mac is old: no {n} in patterns, no functions of gawk. And no single quote in here.)
# shellcheck disable=SC2016
MERGE='
function no() { exit 4 }
function skip() { while (index(" \t\r\n", substr(T, P, 1)) && P <= length(T)) P++ }
function string(  from, c) {
  if (substr(T, P, 1) != "\"") no()
  from = ++P
  while ((c = substr(T, P, 1)) != "\"") {
    if (c == "" || c < " ") no()
    if (c == "\\") {
      c = substr(T, ++P, 1)
      if (c == "u") { if (substr(T, P + 1, 4) !~ /^[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]$/) no(); P += 4 }
      else if (c == "" || !index("\"\\/bfnrt", c)) no()
    }
    P++
  }
  return substr(T, from, P++ - from)
}
# The value at P: where it begins and ends, and the members of an object. Its number is the result.
function value(depth,  id, c, end, k, v) {
  if (depth > 200) no()
  skip(); id = ++VALUES; FROM[id] = P; COUNT[id] = 0; c = substr(T, P, 1); OBJECT[id] = (c == "{")
  if (c == "\"") string()
  else if (c == "{" || c == "[") {
    end = c == "{" ? "}" : "]"
    P++; skip()
    if (substr(T, P, 1) == end) P++
    else do {
      if (OBJECT[id]) { skip(); k = string(); skip(); if (substr(T, P++, 1) != ":") no() }
      v = value(depth + 1)
      if (OBJECT[id]) { KEY[id, ++COUNT[id]] = k; MEMBER[id, COUNT[id]] = v }
      skip(); c = substr(T, P++, 1)
      if (c != "," && c != end) no()
    } while (c == ",")
  } else {
    if (!match(substr(T, P, 400), /^[-+.0-9A-Za-z]+/)) no()
    if (substr(T, P, RLENGTH) !~ /^(true|false|null|-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][-+]?[0-9]+)?)$/) no()
    P += RLENGTH
  }
  TO[id] = P
  return id
}
function object(text,  id) { T = text; P = 1; id = value(0); skip(); if (!OBJECT[id] || P <= length(T)) no(); return id }
function member(id, k,  i) { for (i = COUNT[id]; i > 0; i--) if (KEY[id, i] == k) return MEMBER[id, i]; return 0 }
function times(n,  s) { while (n-- > 0) s = s TAB; return s }
# Our values are indented by two spaces a step; the file may do it otherwise.
function as_here(json,  out, n, lines, i, deep) {
  n = split(json, lines, "\n")
  for (i = 1; i <= n; i++) { deep = 0; while (substr(lines[i], 1, 2) == "  ") { lines[i] = substr(lines[i], 3); deep++ } out = out (i > 1 ? LINE times(deep) : "") lines[i] }
  return out
}
# T with a value at PATH[1..n].
function put(n, json,  at, i, k, found, new, last) {
  at = object(T)
  for (i = 1; i <= n; i++) {
    found = member(at, PATH[i])
    if (!found) break
    if (i == n) { T = substr(T, 1, FROM[found] - 1) json substr(T, TO[found]); return }
    at = found
    if (!OBJECT[at]) no()
  }
  new = LINE times(i) "\"" PATH[i] "\": "
  for (k = i + 1; k <= n; k++) new = new "{" LINE times(k) "\"" PATH[k] "\": "
  new = new json
  for (k = n; k > i; k--) new = new LINE times(k - 1) "}"
  last = COUNT[at] ? TO[MEMBER[at, COUNT[at]]] : FROM[at] + 1
  if (!COUNT[at] || !index(substr(T, last, TO[at] - last), "\n")) new = new LINE times(i - 1)
  T = substr(T, 1, last - 1) (COUNT[at] ? "," : "") new (COUNT[at] ? substr(T, last) : substr(T, TO[at] - 1))
}
{ TEXT = TEXT (NR > 1 ? "\n" : "") $0 }
END {
  TEXT = substr(TEXT, 1, length(TEXT) - 1) # an x, so that a last line without an end can be told from one with
  if (substr(TEXT, 1, 3) == "\357\273\277") TEXT = substr(TEXT, 4)
  old = TEXT ~ /[^ \t\r\n]/ ? TEXT : "{}\n"
  LINE = index(old, "\r\n") ? "\r\n" : "\n"
  # As far as its first line inside is from the edge; two spaces when it is all on one line.
  TAB = match(old, /^[ \t\r\n]*[{][ \t\r\n]*\n[ \t]+"/) ? substr(old, 1, RLENGTH - 1) : "  "
  while (index(TAB, "\n")) TAB = substr(TAB, index(TAB, "\n") + 1)
  while ((getline line < ADD) > 0) add = add line "\n"
  top = object(add)
  for (i = 1; i <= COUNT[top]; i++) {
    at = MEMBER[top, i]
    if (KEY[top, i] == "$schema") continue
    NAME[++parts] = KEY[top, i]; DEEP[parts] = 1
    if (KEY[top, i] != ID && OBJECT[at]) { DEEP[parts] = 2; at = member(at, ID) }
    JSON[parts] = as_here(substr(add, FROM[at], TO[at] - FROM[at]))
  }
  T = old
  object(T)
  for (i_ = 1; i_ <= parts; i_++) { PATH[1] = NAME[i_]; PATH[2] = ID; put(DEEP[i_], JSON[i_]) }
  if (T == TEXT) exit 3
  ORS = ""; print T
}
'
merge() { { cat "$1" && printf x; } | LC_ALL=C awk -v ADD="$2" -v ID="$ID" "$MERGE" >"$3" 2>/dev/null; }

# Works out what a file will be, without touching it: the file, what is put in, what that is, and "secret" if it's the key.
# Its state: new, change, same, or why it has to be done by hand.
plan() {
  local file=$1 add=$2 real=$1 i=${#FILES[@]} n=0 link up state
  while [ -L "$real" ] && [ "$n" -lt 20 ]; do
    link=$(readlink "$real") n=$((n + 1))
    case $link in /*) real=$link ;; *) real=$(dirname "$real")/$link ;; esac
  done
  up=$(dirname "$real")
  while [ ! -e "$up" ]; do up=$(dirname "$up"); done
  if [ ! -d "$up" ] || [ ! -w "$up" ] || { [ -e "$real" ] && [ ! -w "$real" ]; }; then state="can't be written to"
  elif [ ! -e "$real" ]; then cp "$add" "$TMP/new$i" && state=new
  elif [ "$add" = "$TMP/key" ]; then
    if cmp -s "$add" "$real"; then state=same; else cp "$add" "$TMP/new$i" && state=change; fi
  else
    merge "$real" "$add" "$TMP/new$i"
    case $? in
      0) state=change ;;
      3) state=same ;;
      4) state="has comments or isn't plain JSON" ;;
      *) state="couldn't be read" ;;
    esac
  fi
  FILES[i]=$file REALS[i]=$real ADDS[i]=$add STATES[i]=${state:-"couldn't be prepared"} ABOUT[i]=$3 SECRET[i]=$4
}

# Settings from the server, into a file.
settings() {
  ask_server "$@"
  [ "$STATUS" = 200 ] && return
  cp "$2" "$TMP/answer" 2>/dev/null
  if [ "$STATUS" = 000 ]; then give_up "Can't reach $ADDRESS any more. Nothing was changed."; fi
  give_up "$(reason)"
}

prepare() {
  local dir
  if [ "$PI" = 1 ]; then
    dir=${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}
    # shellcheck disable=SC2088 # as pi reads it
    case $dir in '~') dir=$HOME ;; '~/'*) dir=$HOME/${dir#??} ;; esac
    printf '{\n  "%s": {\n    "type": "api_key",\n    "key": "%s"\n  }\n}\n' "$ID" "$KEY" >"$TMP/pi-key"
    settings /v1/setup/pi "$TMP/pi"
    plan "$dir/auth.json" "$TMP/pi-key" 'your key' secret
    plan "$dir/models.json" "$TMP/pi" "$(models)"
    if [ "$DEFAULT" = 1 ]; then
      settings /v1/setup/pi/default "$TMP/pi-default" --data-urlencode "default=$MODEL"
      plan "$dir/settings.json" "$TMP/pi-default" 'default model'
    fi
  fi
  if [ "$OPENCODE" = 1 ]; then
    dir=${XDG_CONFIG_HOME:-$HOME/.config}/opencode
    printf '%s' "$KEY" >"$TMP/key"
    if [ "$DEFAULT" = 1 ]; then settings /v1/setup/opencode "$TMP/opencode" --data-urlencode "default=$MODEL"; else settings /v1/setup/opencode "$TMP/opencode"; fi
    plan "$HOME/.local/share/opencode/$ID.key" "$TMP/key" 'your key' secret
    if [ ! -e "$dir/opencode.json" ] && [ -e "$dir/opencode.jsonc" ]; then dir=$dir/opencode.jsonc; else dir=$dir/opencode.json; fi
    plan "$dir" "$TMP/opencode" "$(models)$([ "$DEFAULT" = 0 ] || printf ', default model')"
  fi
}

# Each file is made whole beside its place, then takes it in one step.
# shellcheck disable=SC2015 # write_failed is for each of them, and ends the script
write_files() {
  local i real new stamp backup note
  stamp=$(date +%Y%m%d-%H%M%S)
  trap '' INT TERM HUP # from here it's a moment, and all or nothing is better
  title 'Your files'
  BY_HAND=''
  for ((i = 0; i < ${#FILES[@]}; i++)); do
    real=${REALS[i]} new=$real.$ID-$$ backup='' note=${ABOUT[i]}
    case ${STATES[i]} in
      new | change)
        mkdir -p "$(dirname "$real")" || write_failed "$i"
        if [ "${STATES[i]}" = change ]; then
          backup=${FILES[i]}.backup-$stamp
          cp -p "$real" "$backup" || write_failed "$i" "$backup"
          cp -p "$real" "$new" || write_failed "$i" "$new"
        fi
        { [ -z "${SECRET[i]}" ] || { : >>"$new" && chmod 600 "$new"; }; } && cat "$TMP/new$i" >"$new" && mv -f "$new" "$real" || write_failed "$i" "$new"
        ;;
      same) note='already up to date' ;;
      *) BY_HAND="$BY_HAND $i"; continue ;;
    esac
    good "$(short "${FILES[i]}")  $DIM$note$OFF"
    [ -z "$backup" ] || hint "  before: ${backup##*/}"
  done
  trap stop INT TERM HUP
}
write_failed() {
  [ -z "$2" ] || rm -f "$2"
  give_up "Couldn't write $(short "${FILES[$1]}"). Is the disk full? What is listed above was written."
}

# ---- the end ----

finish() {
  local i add ref=$ID/$MODEL
  trap - INT
  for i in $BY_HAND; do
    printf '\n'
    bad "$(short "${FILES[i]}") ${STATES[i]}, so I left it as it is."
    printf '    Add this to it yourself, each part to the one of the same\n    name if there is one:\n\n'
    add=$(cat "${ADDS[i]}")
    printf '%s\n' "${add//"$KEY"/YOUR_KEY}" # the key stays off the screen here too
  done
  if [ -n "$BY_HAND" ]; then title 'After that, start with'; else title 'Start with'; fi
  if [ "$PI" = 1 ]; then
    if [ "$DEFAULT" = 1 ]; then printf '  %spi%s\n' "$ACCENT" "$OFF"; else printf '  %spi --model %s%s\n' "$ACCENT" "$ref" "$OFF"; fi
    [ "$HAVE_PI" = 1 ] || hint "It isn't installed here yet: https://pi.dev"
  fi
  if [ "$OPENCODE" = 1 ]; then
    if [ "$DEFAULT" = 1 ]; then printf '  %sopencode%s\n' "$ACCENT" "$OFF"; else printf '  %sopencode%s  then choose the model with /models\n' "$ACCENT" "$OFF"; fi
    [ "$HAVE_OPENCODE" = 1 ] || hint "It isn't installed here yet: https://opencode.ai"
  fi
  printf '\n'
}

main "$@"
