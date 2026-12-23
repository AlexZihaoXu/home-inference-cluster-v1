#!/usr/bin/env bash
# Sets up a coding agent on this computer (pi or opencode) with the models of the server this came from.
#
# It asks for an API key, which agents to set up and whether to make a model their default one. Then it writes to these files,
# and nowhere else. Whatever else is in them stays, and a file that was there before gets a dated copy beside it. Run again, it
# finds what it set up before, brings that up to date and says what changed. A key from then is used again, and only ever sent
# to the server it was for; with NEW_KEY=1 in the environment it asks for another:
#   pi         ~/.pi/agent/auth.json (the key), models.json, and settings.json for the default model
#   opencode   ~/.local/share/opencode/SERVER.key (the key), ~/.config/opencode/opencode.json
# In all of them the server goes by its host name. It was inference-v1 at first: a setup from then gets the new name.
#
# For bash 3.2 and newer, with curl. All of it is in main, which the last line calls, so a download that breaks off does nothing.

[ -n "$BASH_VERSION" ] || { echo 'This needs bash: curl -fsSL @@ADDRESS@@/connect.sh | bash' >&2; exit 1; }

main() {
  ADDRESS='@@ADDRESS@@'
  PRODUCT='@@PRODUCT@@'
  ID='@@ID@@' OLD_ID=inference-v1
  AGENTS=(pi opencode) # an agent is 0 or 1 in all lists about them
  FILES=() REALS=() ADDS=() STATES=() ABOUT=() SECRET=() OF=() RENAME=()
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
  find_earlier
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
hint() { wrap "$1" | while IFS= read -r line; do printf '  %s%s%s\n' "$DIM" "$line" "$OFF"; done; }
good() { printf '  %s✓%s %s\n' "$GREEN" "$OFF" "$1"; }
wrap() { printf '%s\n' "$1" | fold -s -w $((COLS - 5)); }
say() { wrap "$1" | sed 's/^/  /'; }
bad() { printf '  %s✗%s %s\n' "$RED" "$OFF" "$(wrap "$1" | sed '2,$s/^/    /')"; }
# A path as people write it.
short() { case $1 in "$HOME"/*) printf '~%s' "${1#"$HOME"}" ;; *) printf '%s' "$1" ;; esac; }
# 307200 as 307,200.
number() {
  local n=$1 rest=''
  while [ "${#n}" -gt 3 ]; do rest=,${n:$((${#n} - 3))}$rest n=${n%???}; done
  printf '%s' "$n$rest"
}
# A text with spaces after it, or before it, up to a width. (printf would count bytes.)
pad() { printf '%s%*s' "$1" $(($2 - ${#1})) ''; }
pad_left() { printf '%*s%s' $(($2 - ${#1})) '' "$1"; }
# At most this long.
fit() { if [ "${#1}" -gt "$2" ]; then printf '%s…' "${1:0:$(($2 - 1))}"; else printf '%s' "$1"; fi; }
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
  [ -z "$3" ] || title "$3"
  for ((i = 0; i < n; i++)); do [ "${#LABELS[i]}" -le "$wide" ] || wide=${#LABELS[i]}; done
  if [ -z "$FANCY" ] || [ $((n + 4)) -gt "$ROWS" ]; then menu_plain "$kind" "$wide"; return; fi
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
      printf '  %s%s%s  %s%s%s\033[K\n' "$row" "$(pad "${LABELS[i]:0:wide}" "$wide")" "$OFF" "$DIM" "$note" "$OFF"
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
    printf '  %*s  %s  %s\n' "${#n}" $((i + 1)) "$(pad "${LABELS[i]}" "$2")" "${NOTES[i]}"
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

# ---- what an earlier run set up ----

# One fact out of a list of them (below, the awk program).
fact() { awk -F '\t' -v WHAT="$1" '$1 == WHAT { print $2; exit }' "$2"; }
# http://host:port of an address, without a name and a password in it.
origin() { printf '%s\n' "$1" | tr '[:upper:]' '[:lower:]' | tr -d '[:cntrl:]' | sed -n 's|^\(https\{0,1\}://\)\([^/?#]*@\)\{0,1\}\([^/?#]*\).*|\1\3|p'; }
# Whether a key that was for this address may go to ours: the same host and port, and never from https to http.
same_server() {
  local was now
  was=$(origin "$1") now=$(origin "$ADDRESS")
  [ -n "$was" ] && [ "${was#*://}" = "${now#*://}" ] || return 1
  case $was/$now in https:*/http:*) return 1 ;; esac
}
whole_key() { case $1 in sk-inf-*[!A-Za-z0-9]* | sk-inf-) return 1 ;; sk-inf-*) ;; *) return 1 ;; esac; }
ending() { printf 'ending in %s' "${1:$((${#1} - 4))}"; }

# Of each agent: HAD, whether it's set up; KEYS, its key, when it's for this server; DEFAULTS, the model it begins with; MOVE,
# whether what has the old name there is this server's, or moves to it, and so gets the new one.
find_earlier() {
  local i was key old old_key names='' moved='' from=()
  PI_DIR=${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}
  # shellcheck disable=SC2088 # as pi reads it
  case $PI_DIR in '~') PI_DIR=$HOME ;; '~/'*) PI_DIR=$HOME/${PI_DIR#??} ;; esac
  OPENCODE_FILE=${XDG_CONFIG_HOME:-$HOME/.config}/opencode/opencode.json
  if [ ! -e "$OPENCODE_FILE" ] && [ -e "${OPENCODE_FILE}c" ]; then OPENCODE_FILE=${OPENCODE_FILE}c; fi
  OPENCODE_KEYS=$HOME/.local/share/opencode

  for i in "$ID" "$OLD_ID"; do
    { facts "$PI_DIR/auth.json" "$i"; facts "$PI_DIR/models.json" "$i"; facts "$PI_DIR/settings.json" "$i"; } >"$TMP/$i.0"
    { facts "$OPENCODE_FILE" "$i"; key_fact "$OPENCODE_KEYS/$i.key"; } >"$TMP/$i.1"
  done
  HAD=() KEYS=() DEFAULTS=() MOVE=()
  for i in 0 1; do
    was=$(fact address "$TMP/$ID.$i") key=$(fact key "$TMP/$ID.$i") old=$(fact address "$TMP/$OLD_ID.$i") old_key=$(fact key "$TMP/$OLD_ID.$i")
    DEFAULTS[i]=$(fact default "$TMP/$ID.$i") KEYS[i]='' HAD[i]='' MOVE[i]=''
    [ -n "$was$key$old$old_key" ] || continue
    # With both names there, one that is for another server stays what it is.
    if [ -z "$was" ] || [ -z "$old" ] || same_server "$old"; then
      MOVE[i]=1 was=${was:-$old} key=${key:-$old_key}
      case ${DEFAULTS[i]} in "$OLD_ID"/*) DEFAULTS[i]=$ID/${DEFAULTS[i]#*/} ;; esac
    fi
    HAD[i]=1 names=${names:+$names and }${AGENTS[i]}
    if same_server "$was"; then if whole_key "$key"; then KEYS[i]=$key; fi; else from[i]=$(origin "$was") from[i]=${from[i]:-another server} moved=1; fi
  done
  [ -n "$names" ] || return
  printf '\n'
  say "You set up $names with this before. Now it's brought up to date."
  [ -n "$moved" ] || return
  if [ "${from[0]}" = "${from[1]}" ]; then say "Both are set up for ${from[0]} and move to this address."; return; fi
  for i in 0 1; do [ -z "${from[i]}" ] || say "${AGENTS[i]} is set up for ${from[i]} and moves to this address."; done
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
# Whether the server takes this key; STATUS is 401 when it doesn't, 429 when it's asked too often.
check_key() {
  KEY=$1
  [ -z "$FANCY" ] || printf '  %sChecking it…%s' "$DIM" "$OFF"
  ask_server /v1/setup/models "$TMP/answer" -d details=1
  [ -z "$FANCY" ] || printf '\r\033[K'
  case $STATUS in
    200) cp "$TMP/answer" "$TMP/models" ;;
    401 | 429) return 1 ;;
    000) give_up "Can't reach $ADDRESS. Check your connection, then try again." ;;
    *) give_up "$(reason)" ;;
  esac
}

# KEY: the one an earlier run left, if the server still takes it. With two different ones, the first that works, for both.
use_earlier() {
  local i one='' whose
  [ -z "$NEW_KEY" ] || return 1
  if [ -z "${HAD[0]}" ] || [ -z "${HAD[1]}" ]; then one=1
  elif [ "${KEYS[0]}" = "${KEYS[1]}" ]; then one=1 KEYS[1]=''; fi
  for i in 0 1; do
    [ -n "${KEYS[i]}" ] || continue
    if [ -n "$one" ]; then whose='the key you have'; else whose="the key of ${AGENTS[i]}"; fi
    if check_key "${KEYS[i]}"; then
      good "Using $whose, $(ending "$KEY")$([ -n "$one" ] || printf ', for both')"
      hint 'For another one, end the command with NEW_KEY=1 bash.'
      return
    fi
    bad "T${whose#t}, $(ending "$KEY"), can't be used. $(reason)"
  done
  return 1
}

ask_key() {
  local id name context answer takes most=0
  title 'Your API key'
  if ! use_earlier; then
    hint 'Paste one from Settings > API keys. It stays hidden.'
    while :; do
      read_hidden
      KEY=${KEY//[[:space:]]/}
      case $KEY in
        '') continue ;;
        sk-inf-*) if ! whole_key "$KEY"; then bad "That isn't a whole key. Copy it once more and paste it here."; continue; fi ;;
        *) bad "That isn't a key from here. They begin with sk-inf-."; continue ;;
      esac
      if check_key "$KEY"; then break; fi
      bad "$(reason)"
    done
    good 'Your key works'
  fi

  # BEST: the one with the most context, to suggest when one has to be named.
  MODEL_IDS=() MODEL_NAMES=() CONTEXTS=() ANSWERS=() TAKES=() BEST=0
  while IFS=$'\t' read -r id name context answer takes; do
    [ "$context" -le "$most" ] || most=$context BEST=${#MODEL_IDS[@]}
    MODEL_IDS+=("$id") MODEL_NAMES+=("$name") CONTEXTS+=("$(number "$context")") ANSWERS+=("$(number "$answer")")
    if [ "$takes" = pictures ]; then TAKES+=('reads pictures'); else TAKES+=('text only'); fi
  done <"$TMP/models"
  [ "${#MODEL_IDS[@]}" -gt 0 ] || give_up 'There is no model to use right now. Try again later.'
  show_models
}

# What there is to use: the same numbers that go into the files.
show_models() {
  local i n=${#MODEL_IDS[@]} names=0 contexts=0 answers=0
  if [ "$n" = 1 ]; then title 'This model is available'; else title "These $n models are available"; fi
  for ((i = 0; i < n; i++)); do
    [ "${#MODEL_NAMES[i]}" -le "$names" ] || names=${#MODEL_NAMES[i]}
    [ "${#CONTEXTS[i]}" -le "$contexts" ] || contexts=${#CONTEXTS[i]}
    [ "${#ANSWERS[i]}" -le "$answers" ] || answers=${#ANSWERS[i]}
  done
  [ "$names" -le $((COLS - 19)) ] || names=$((COLS - 19))
  for ((i = 0; i < n; i++)); do
    [ "$i" = 0 ] || printf '\n'
    printf '  %s%s%s  %s%s%s\n' "$ACCENT" "$(pad "$(fit "${MODEL_NAMES[i]}" "$names")" "$names")" "$OFF" "$DIM" "${TAKES[i]}" "$OFF"
    printf '  %s tokens of context, answers up to %s\n' "$(pad_left "${CONTEXTS[i]}" "$contexts")" "$(pad_left "${ANSWERS[i]}" "$answers")"
  done
}

# The version of a program, or nothing.
version_of() { "$1" --version </dev/null 2>/dev/null | grep -Eo '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1; }

ask_agents() {
  local i
  # Where opencode's own installer puts it: a terminal that was open before doesn't know the folder yet.
  PATH=$PATH:$HOME/.opencode/bin
  LABELS=("${AGENTS[@]}") NOTES=() ON=() AT=0 INSTALLED=()
  for i in 0 1; do
    NOTES[i]=$(version_of "${AGENTS[i]}")
    if [ -n "${NOTES[i]}" ]; then INSTALLED[i]=1; else INSTALLED[i]=0 NOTES[i]='not installed here'; fi
    if [ -z "${HAD[0]}${HAD[1]}" ]; then ON[i]=${INSTALLED[i]}; else ON[i]=${HAD[i]:-0}; fi
    [ -z "${HAD[i]}" ] || NOTES[i]="${NOTES[i]}, set up already"
  done
  [ "${ON[0]}${ON[1]}" != 01 ] || AT=1
  menu many 'Space to pick, Enter to go on' 'Which agents?'
  PICKED=("${ON[@]}") CHOSEN=''
  for i in 0 1; do [ "${PICKED[i]}" = 0 ] || CHOSEN=${CHOSEN:+$CHOSEN and }${AGENTS[i]}; done
  good "$CHOSEN"
}

# The row of a model of ours, from what a setting has: PROVIDER/its-id.
row_of() {
  local i
  for ((i = 0; i < ${#MODEL_IDS[@]}; i++)); do [ "$ID/${MODEL_IDS[i]}" != "$1" ] || { printf '%s' "$i"; return; }; done
}

# BEGIN: for each agent the row of the model that becomes its default one, or nothing.
ask_default() {
  local i row now who begins gone='' kept='' room only=(0 1) offset=1 unit=' tokens of context' wide=0
  title "Which model should $CHOSEN begin with?"
  for i in 0 1; do
    [ "${PICKED[i]}" = 1 ] || continue
    now=${DEFAULTS[i]} row=$(row_of "${DEFAULTS[i]}") who=${AGENTS[i]} begins=begins
    if [ "${PICKED[0]}${PICKED[1]}" = 11 ] && [ "${DEFAULTS[0]}" = "${DEFAULTS[1]}" ]; then
      [ "$i" = 0 ] || break
      who=Both begins=begin
    fi
    if [ -z "$now" ]; then say "No default model is set in $(if [ "$who" = Both ]; then echo either; else echo "$who"; fi) now."; kept=1
    elif [ -n "$row" ]; then say "$who $begins with ${MODEL_NAMES[row]} now."; kept=1
    else
      case $now in
        "$ID"/*) bad "$who $begins with ${now#*/} now, which isn't available any more."; gone=$i ;;
        *) say "$who $begins with $now now."; kept=1 ;;
      esac
    fi
  done
  AT=0 LABELS=('Keep it as it is') NOTES=('')
  if [ -n "$gone" ]; then
    AT=$((BEST + 1))
    # Another agent's default isn't touched by replacing the one that's gone.
    if [ -n "$kept" ]; then AT=1 LABELS+=("${MODEL_NAMES[BEST]}, only in ${AGENTS[gone]}") NOTES+=('') only=("$gone") offset=2; fi
  fi
  for ((i = 0; i < ${#MODEL_IDS[@]}; i++)); do
    [ "${#MODEL_NAMES[i]}" -le "$wide" ] || wide=${#MODEL_NAMES[i]}
    [ "${#CONTEXTS[i]}" -le "${room:-0}" ] || room=${#CONTEXTS[i]}
  done
  [ $((wide + room + ${#unit} + 9)) -le "$COLS" ] || unit=' tokens'
  for ((i = 0; i < ${#MODEL_IDS[@]}; i++)); do
    LABELS+=("$(fit "${MODEL_NAMES[i]}" $((COLS - room - ${#unit} - 9)))") NOTES+=("$(pad_left "${CONTEXTS[i]}" "$room")$unit")
  done
  menu one 'Up and down to choose, Enter to go on' ''
  BEGIN=('' '')
  if [ "$AT" = 0 ]; then good 'It stays as it is'; return; fi
  row=$((AT - offset))
  if [ "$offset" = 2 ] && [ "$AT" -ge 2 ]; then only=(0 1); elif [ "$offset" = 2 ]; then row=$BEST; fi
  for i in "${only[@]}"; do [ "${PICKED[i]}" = 0 ] || BEGIN[i]=$row; done
  good "${LABELS[AT]}"
}

# ---- the files ----

# Puts our part of one JSON file (ADD, as the server made it) into the text of another (standard input), and leaves all the
# rest as it's written, to the last space. Ends with 0; 3: nothing to change; 4: it isn't plain JSON. With LOOSE it reads
# comments too, and only says whether there is something to change (4) or not (3). With DO=facts it prints what a file has of
# ours instead: address, key, default and model lines, with tabs. With DO=rename it gives what has the name OLD ours, ID, and ends
# in the same way. (awk, because every computer has it. The one of a Mac is
# old: no {n} in patterns, no functions of gawk. And no single quote in here.)
# shellcheck disable=SC2016
JSON='
function no() { exit 4 }
function skip(  c) {
  while ((c = substr(T, P, 1)) != "") {
    if (index(" \t\r\n", c)) P++
    else if (!LOOSE || c != "/") return
    else if (substr(T, P, 2) == "//") { while ((c = substr(T, P, 1)) != "" && c != "\n") P++ }
    else if (substr(T, P, 2) == "/*") { P += 2; while ((c = substr(T, P, 2)) != "" && c != "*/") P++; P += 2 }
    else return
  }
}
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
# The value at P: where it begins and ends, and the members of an object or a list. Its number is the result.
function value(depth,  id, c, end, k, v, a) {
  if (depth > 200) no()
  skip(); id = ++VALUES; FROM[id] = P; COUNT[id] = 0; c = substr(T, P, 1); OBJECT[id] = (c == "{"); LIST[id] = (c == "[")
  if (c == "\"") string()
  else if (c == "{" || c == "[") {
    end = c == "{" ? "}" : "]"
    P++; skip()
    if (substr(T, P, 1) == end) P++
    else do {
      if (OBJECT[id]) { skip(); a = P + 1; k = string(); skip(); if (substr(T, P++, 1) != ":") no() }
      v = value(depth + 1)
      KEY[id, ++COUNT[id]] = k; KEY_AT[id, COUNT[id]] = a; MEMBER[id, COUNT[id]] = v
      skip(); c = substr(T, P++, 1)
      if (c != "," && c != end) no()
      if (LOOSE && c == ",") { skip(); if (substr(T, P, 1) == end) { P++; break } }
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
function member(id, k,  i) { if (OBJECT[id]) for (i = COUNT[id]; i > 0; i--) if (KEY[id, i] == k) return MEMBER[id, i]; return 0 }
# A value without what is between its parts: the same for the same content, however it is laid out.
function tight(id,  i, s) {
  if (!OBJECT[id] && !LIST[id]) return substr(T, FROM[id], TO[id] - FROM[id])
  for (i = 1; i <= COUNT[id]; i++) s = s (i > 1 ? "," : "") (OBJECT[id] ? "\"" KEY[id, i] "\":" : "") tight(MEMBER[id, i])
  return OBJECT[id] ? "{" s "}" : "[" s "]"
}
# What a text or a number says; nothing for anything else.
function plain(id,  s) {
  if (!id || OBJECT[id] || LIST[id]) return ""
  s = substr(T, FROM[id], TO[id] - FROM[id])
  if (s !~ /^"/) return s
  s = substr(s, 2, length(s) - 2); gsub(/\\"/, "\"", s); gsub(/\\\//, "/", s); gsub(/\\\\/, "\\", s)
  return s
}
function pictures(list,  i) { for (i = 1; i <= COUNT[list]; i++) if (plain(MEMBER[list, i]) == "image") return "pictures"; return "text" }
function fact(what, s) { if (s != "") print what "\t" s }
# The names of the thinking levels; those with null there are not.
function levels(map,  i, k, s) { for (i = 1; i <= COUNT[map]; i++) if (plain(MEMBER[map, i]) != "null") { k = KEY[map, i]; s = s (s == "" ? "" : ", ") (k == "none" ? "off" : k) } return s == "" ? "none" : s }
function model(id, m, context, answer, input, thinking) { print "model\t" id "\t" (plain(member(m, "name")) == "" ? id : plain(member(m, "name"))) "\t" (plain(context) + 0) "\t" (plain(answer) + 0) "\t" pictures(input) "\t" levels(thinking) }
function facts(  top, our, list, i, m) {
  top = object(T)
  fact("key", plain(member(member(top, ID), "key")))
  if (our = member(member(top, "providers"), ID)) {
    fact("address", plain(member(our, "baseUrl"))); list = member(our, "models")
    for (i = 1; i <= COUNT[list]; i++) { m = MEMBER[list, i]; model(plain(member(m, "id")), m, member(m, "contextWindow"), member(m, "maxTokens"), member(m, "input"), member(m, "thinkingLevelMap")) }
  }
  if (our = member(member(top, "provider"), ID)) {
    fact("address", plain(member(member(our, "options"), "baseURL"))); list = member(our, "models")
    for (i = 1; i <= COUNT[list]; i++) { m = MEMBER[list, i]; model(KEY[list, i], m, member(member(m, "limit"), "context"), member(member(m, "limit"), "output"), member(member(m, "modalities"), "input"), member(m, "variants")) }
  }
  if (plain(member(top, "defaultModel")) != "") fact("default", plain(member(top, "defaultProvider")) "/" plain(member(top, "defaultModel")))
  fact("default", plain(member(top, "model")))
}
# Gives what is called OLD the name ID, where these agents have such names: our part itself, and what refers to it or to one of
# its models. Where both names have a part, the one with the old name goes.
function edit(from, to, new) { EDIT[++EDITS] = from; EDIT_TO[EDITS] = to; EDIT_NEW[EDITS] = new }
function rename(id, path,  i, k, v, n, next_) {
  n = length(OLD)
  if (!OBJECT[id] && !LIST[id]) {
    if (substr(T, FROM[id], n + 1) != "\"" OLD) return
    next_ = substr(T, FROM[id] + n + 1, 1)
    if (next_ == "\"" ? path ~ /^\t(defaultProvider|(enabled|disabled)_providers\t)$/ : (next_ == "/" || next_ == "\\") && path ~ /^\t(model|small_model|enabledModels\t|(agents?|mode|commands?)\t[^\t]*\tmodel)$/) edit(FROM[id] + 1, FROM[id] + n + 1, ID)
    return
  }
  for (i = 1; i <= COUNT[id]; i++) {
    k = KEY[id, i]; v = MEMBER[id, i]
    if (k == OLD && OBJECT[v] && path ~ /^(\tproviders?)?$/) {
      if (!member(id, ID)) edit(KEY_AT[id, i], KEY_AT[id, i] + n, ID)
      else if (i < COUNT[id]) edit(KEY_AT[id, i] - 1, KEY_AT[id, i + 1] - 1, "")
      else edit(TO[MEMBER[id, i - 1]], TO[v], "")
    } else {
      if (index(k, OLD "/") == 1 && path ~ /^\t(modelThinkingLevels|compaction\tmodelOverrides)$/) edit(KEY_AT[id, i], KEY_AT[id, i] + n, ID)
      rename(v, path "\t" k)
    }
  }
}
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
  if (DO == "facts") { T = old; facts(); exit 0 }
  if (DO == "rename") {
    T = old; rename(object(T), "")
    if (!EDITS) exit 3
    if (LOOSE) no()
    for (i = 1; i <= EDITS; i++) { out = out substr(T, i > 1 ? EDIT_TO[i - 1] : 1, EDIT[i] - (i > 1 ? EDIT_TO[i - 1] : 1)) EDIT_NEW[i] }
    ORS = ""; print out substr(T, EDIT_TO[EDITS]); exit 0
  }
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
    JSON[parts] = as_here(substr(add, FROM[at], TO[at] - FROM[at])); WANTED[parts] = tight(at)
  }
  T = old
  object(T)
  for (i_ = 1; i_ <= parts; i_++) {
    at = member(object(T), NAME[i_]); if (DEEP[i_] == 2) at = member(at, ID)
    if (at && tight(at) == WANTED[i_]) continue
    if (LOOSE) no()
    PATH[1] = NAME[i_]; PATH[2] = ID; put(DEEP[i_], JSON[i_])
  }
  if (LOOSE) exit 3
  if (T == TEXT) exit 3
  ORS = ""; print T
}
'
json() { { cat "$1" && printf x; } 2>/dev/null | LC_ALL=C awk -v ADD="$2" -v ID="${5:-$ID}" -v OLD="$OLD_ID" -v LOOSE="$3" -v DO="$4" "$JSON" 2>/dev/null; }
merge() {
  json "$1" "$2" >"$3"
  case $? in 4) json "$1" "$2" 1 ;; *) return $? ;; esac
}
# Of the part with our name, or with another.
facts() { [ ! -f "$1" ] || json "$1" '' 1 facts "$2"; }
key_fact() { if [ -f "$1" ] && [ -r "$1" ]; then printf 'key\t%s\n' "$(tr -d '[:space:]' <"$1")"; fi; }

# What is different between the facts of a file before and after, a line each: what sort of change, a tab, the change in words.
# Nothing when none of it was ours before. The third list has the names of the models now.
# shellcheck disable=SC2016
CHANGES='
function number(n,  s) { while (length(n) > 3) { s = "," substr(n, length(n) - 2) s; n = substr(n, 1, length(n) - 3) } return n s }
function site(s) { sub(/\/v1$/, "", s); return s }
function named(s) { if (index(s, ID "/") == 1) { s = substr(s, length(ID) + 2); if (s in TITLE) s = TITLE[s] } return s }
function change(sort, text) { print sort "\t" text; some = 1 }
FILENAME == ARGV[3] { TITLE[$1] = $2; next }
{ w = FILENAME == ARGV[1] ? "old" : "new" }
$1 != "model" { F[w, $1] = $2; next }
{ N[w]++; IDS[w, N[w]] = $2; NAME[w, $2] = $3; CONTEXT[w, $2] = $4; ANSWER[w, $2] = $5; TAKES[w, $2] = $6; LEVELS[w, $2] = $7 }
END {
  if (F["old", "address"] == "" && F["new", "address"] != "") exit
  if (F["old", "key"] == "" && F["new", "key"] != "") exit
  if (F["new", "key"] != F["old", "key"]) change("new key", "new key, ending in " substr(F["new", "key"], length(F["new", "key"]) - 3))
  if (F["new", "address"] != F["old", "address"]) change("new address", "new address: " site(F["new", "address"]))
  for (i = 1; i <= N["new"]; i++) {
    m = IDS["new", i]; name = NAME["new", m]; of = N["new"] > 1 ? name ": " : ""
    if (!(("old", m) in NAME)) { change("models", "model added: " name ", " number(CONTEXT["new", m]) " tokens of context"); continue }
    if (NAME["old", m] != name) change("names", "model renamed: " NAME["old", m] " → " name)
    if (CONTEXT["old", m] != CONTEXT["new", m]) change("context", of "context " number(CONTEXT["old", m]) " → " number(CONTEXT["new", m]))
    if (ANSWER["old", m] != ANSWER["new", m]) change("longest answer", of "longest answer " number(ANSWER["old", m]) " → " number(ANSWER["new", m]))
    if (TAKES["old", m] != TAKES["new", m]) change("pictures", of (TAKES["new", m] == "pictures" ? "reads pictures now" : "no longer reads pictures"))
    if (LEVELS["old", m] != LEVELS["new", m]) change("thinking levels", of "thinking levels: " LEVELS["new", m])
  }
  if (N["new"]) for (i = 1; i <= N["old"]; i++) if (!(("new", IDS["old", i]) in NAME)) change("models", "model removed: " NAME["old", IDS["old", i]])
  if (F["new", "default"] != "" && F["new", "default"] != F["old", "default"]) change("default model", "default model " (F["old", "default"] == "" ? "" : named(F["old", "default"]) " → ") named(F["new", "default"]))
  if (!some && F["new", "address"] != "") change("other settings", "other settings of the models")
}
'

# Works out what a file will be, without touching it: the file, what is put in, what that is, the agent, and "secret" if it's
# the key. Its state: new, change, same, or why it has to be done by hand. What changes goes to the file did0, did1, …
plan() {
  local file=$1 add=$2 real=$1 i=${#FILES[@]} n=0 about=$3 link up state from renamed=''
  while [ -L "$real" ] && [ "$n" -lt 20 ]; do
    link=$(readlink "$real") n=$((n + 1))
    case $link in /*) real=$link ;; *) real=$(dirname "$real")/$link ;; esac
  done
  up=$(dirname "$real")
  while [ ! -e "$up" ]; do up=$(dirname "$up"); done
  if [ ! -e "$real" ]; then
    if [ -d "$up" ] && [ -w "$up" ]; then cp "$add" "$TMP/new$i" && state=new; else state="can't be written to"; fi
  elif [ "$add" = "$TMP/key" ]; then
    if cmp -s "$add" "$real"; then state=same; else cp "$add" "$TMP/new$i" && state=change; fi
  else
    from=$real
    if [ -n "${MOVE[$4]}" ]; then
      json "$real" '' '' rename >"$TMP/renamed$i"
      case $? in
        0) renamed=1 from=$TMP/renamed$i ;;
        4) json "$real" '' 1 rename >/dev/null; [ $? != 4 ] || renamed=hand ;;
      esac
    fi
    merge "$from" "$add" "$TMP/new$i"
    case $?$renamed in
      0 | 01) state=change ;;
      3) state=same ;;
      31) cp "$from" "$TMP/new$i" && state=change ;;
      4* | ?hand) state="has comments or isn't plain JSON" ;;
      *) state="couldn't be read" ;;
    esac
  fi
  if [ "$state" = change ] && { [ ! -w "$up" ] || [ ! -w "$real" ]; }; then state="can't be written to"; fi
  : >"$TMP/did$i"
  if [ "$state" != same ] && [ "$state" != new ] && [ -n "${HAD[$4]}" ]; then
    if [ "$add" = "$TMP/key" ]; then key_fact "$real" >"$TMP/before"; key_fact "$add" >"$TMP/after"; 
    else
      facts "$from" "$([ "$renamed" != hand ] || echo "$OLD_ID")" >"$TMP/before"
      facts "$add" >"$TMP/after"
    fi
    [ "$renamed" != 1 ] || printf 'new name\tnew name: %s → %s\n' "$OLD_ID" "$ID" >"$TMP/did$i"
    awk -F '\t' -v ID="$ID" "$CHANGES" "$TMP/before" "$TMP/after" "$TMP/models" >>"$TMP/did$i"
    [ ! -s "$TMP/did$i" ] || about=$(cut -f 1 "$TMP/did$i" | awk '!(($0) in SEEN) { SEEN[$0]; ALL = ALL (ALL == "" ? "" : ", ") $0 } END { print ALL }')
  fi
  FILES[i]=$file REALS[i]=$real ADDS[i]=$add STATES[i]=${state:-"couldn't be prepared"} ABOUT[i]=$about OF[i]=$4 SECRET[i]=$5
  RENAME[i]=$renamed
}
planned() { case ${STATES[${#STATES[@]} - 1]} in new | change | same) ;; *) return 1 ;; esac; }

# Settings from the server, into a file.
settings() {
  ask_server "$@"
  [ "$STATUS" = 200 ] && return
  cp "$2" "$TMP/answer" 2>/dev/null
  if [ "$STATUS" = 000 ]; then give_up "Can't reach $ADDRESS any more. Nothing was changed."; fi
  give_up "$(reason)"
}

prepare() {
  local row old=$OPENCODE_KEYS/$OLD_ID.key
  if [ "${PICKED[0]}" = 1 ]; then
    row=${BEGIN[0]}
    printf '{\n  "%s": {\n    "type": "api_key",\n    "key": "%s"\n  }\n}\n' "$ID" "$KEY" >"$TMP/pi-key"
    settings /v1/setup/pi "$TMP/pi" -d provider=host
    plan "$PI_DIR/models.json" "$TMP/pi" "$(models)" 0
    planned || MOVE[0]='' # what still has the old name there needs its key and its default model
    plan "$PI_DIR/auth.json" "$TMP/pi-key" 'your key' 0 secret
    if [ -n "$row" ]; then
      settings /v1/setup/pi/default "$TMP/pi-default" -d provider=host --data-urlencode "default=${MODEL_IDS[row]}"
      plan "$PI_DIR/settings.json" "$TMP/pi-default" 'default model' 0
    elif [ -n "${MOVE[0]}" ] && [ -f "$PI_DIR/settings.json" ]; then
      json "$PI_DIR/settings.json" '' 1 rename >/dev/null
      if [ $? = 4 ]; then echo '{}' >"$TMP/nothing"; plan "$PI_DIR/settings.json" "$TMP/nothing" '' 0; fi
    fi
  fi
  if [ "${PICKED[1]}" = 1 ]; then
    row=${BEGIN[1]}
    printf '%s' "$KEY" >"$TMP/key"
    if [ -n "$row" ]; then settings /v1/setup/opencode "$TMP/opencode" -d provider=host --data-urlencode "default=${MODEL_IDS[row]}"; else settings /v1/setup/opencode "$TMP/opencode" -d provider=host; fi
    plan "$OPENCODE_KEYS/$ID.key" "$TMP/key" 'your key' 1 secret
    plan "$OPENCODE_FILE" "$TMP/opencode" "$(models)$([ -z "$row" ] || printf ', default model')" 1
    # Last, when nothing needs it any more.
    if planned && [ -n "${MOVE[1]}" ] && [ -f "$old" ]; then row=${#FILES[@]} FILES[row]=$old REALS[row]=$old STATES[row]=remove ABOUT[row]='removed, it has the new name now' OF[row]=1; : >"$TMP/did$row"; fi
  fi
}

# Each file is made whole beside its place, then takes it in one step.
# shellcheck disable=SC2015 # write_failed is for each of them, and ends the script
write_files() {
  local i real new stamp backup note file
  stamp=$(date +%Y%m%d-%H%M%S)
  trap '' INT TERM HUP # from here it's a moment, and all or nothing is better
  title 'Your files'
  BY_HAND='' WRITTEN=''
  : >"$TMP/did"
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
        WRITTEN=1
        sed "s/^/${OF[i]}	/" "$TMP/did$i" >>"$TMP/did"
        ;;
      remove) rm -f "$real" || write_failed "$i"; WRITTEN=1 ;;
      same) note='already up to date' ;;
      *) BY_HAND="$BY_HAND $i"; continue ;;
    esac
    file=$(short "${FILES[i]}")
    if [ $((${#file} + ${#note} + 6)) -le "$COLS" ]; then good "$file  $DIM$note$OFF"; else good "$file"; hint "  $note"; fi
    [ -z "$backup" ] || hint "  before: ${backup##*/}"
  done
  trap stop INT TERM HUP
}
write_failed() {
  [ -z "$2" ] || rm -f "$2"
  give_up "Couldn't write $(short "${FILES[$1]}"). Is the disk full? What is listed above was written."
}

# ---- the end ----

# In a few lines what is different from before. What is true of one agent only, where both were set up, says which.
summary() {
  local both=''
  [ -n "${HAD[0]}${HAD[1]}" ] || return
  if [ -z "$WRITTEN$BY_HAND" ]; then printf '\n'; good 'Everything was up to date already. Nothing was written.'; return; fi
  [ -s "$TMP/did" ] || return
  title 'What changed'
  [ "${PICKED[0]}${PICKED[1]}" != 11 ] || both=1
  awk -F '\t' -v BOTH="$both" '
    { if (!($3 in IN)) LINE[++n] = $3; IN[$3] = IN[$3] $1 }
    END { for (i = 1; i <= n; i++) { of = IN[LINE[i]]; print (BOTH && of !~ /0.*1/ ? (of ~ /0/ ? "pi: " : "opencode: ") : "") LINE[i] } }
  ' "$TMP/did" | while IFS= read -r line; do say "$line"; done
}

# Whether an agent now begins with one of our models.
ours_first() { [ -n "${BEGIN[$1]}" ] || [ -n "$(row_of "${DEFAULTS[$1]}")" ]; }

finish() {
  local i add ref=$ID/${MODEL_IDS[BEST]}
  trap - INT
  summary
  for i in $BY_HAND; do
    printf '\n'
    bad "$(short "${FILES[i]}") ${STATES[i]}, so I left it as it is."
    sed 's/^[^	]*	/    /' "$TMP/did$i"
    [ -z "${RENAME[i]}" ] || wrap "$OLD_ID is called $ID now: put the new name in its place there, wherever it is, and take out what is there twice." | sed 's/^/    /'
    if [ "$(cat "${ADDS[i]}")" = '{}' ]; then continue; fi
    printf '    Add this to it yourself, each part to the one of the same\n    name if there is one:\n\n'
    add=$(cat "${ADDS[i]}")
    printf '%s\n' "${add//"$KEY"/YOUR_KEY}" # the key stays off the screen here too
  done
  if [ -n "$BY_HAND" ]; then title 'After that, start with'; else title 'Start with'; fi
  if [ "${PICKED[0]}" = 1 ]; then
    if ours_first 0; then printf '  %spi%s\n' "$ACCENT" "$OFF"; else printf '  %spi --model %s%s\n' "$ACCENT" "$ref" "$OFF"; fi
    [ "${INSTALLED[0]}" = 1 ] || hint "It isn't installed here yet: https://pi.dev"
  fi
  if [ "${PICKED[1]}" = 1 ]; then
    if ours_first 1; then printf '  %sopencode%s\n' "$ACCENT" "$OFF"; else printf '  %sopencode%s  then choose the model with /models\n' "$ACCENT" "$OFF"; fi
    [ "${INSTALLED[1]}" = 1 ] || hint "It isn't installed here yet: https://opencode.ai"
  fi
  printf '\n'
}

main "$@"
