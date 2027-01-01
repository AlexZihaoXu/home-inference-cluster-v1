#!/usr/bin/env bash
# Sets up a coding agent on this computer (pi or opencode) with the models of the server this came from, updates that, or takes
# it out again.
#
# It asks for an API key, which agents to set up and whether to make a model their first one, and for pi three things more:
# whether to follow it from the server's web page, with which extras, and whether it may search the web. Then it writes to these
# files, and nowhere else. Whatever else is in them stays, and a file that was there before gets a dated copy beside it:
#   pi         ~/.pi/agent/auth.json (the key), models.json, and settings.json for the first model and the packages;
#              these are the folders hic-... there, hic-core and one for each extra, from @@ADDRESS@@/connect-pi.txt
#   opencode   ~/.local/share/opencode/SERVER.key (the key), ~/.config/opencode/opencode.json
# In all of them the server goes by its host name. It was inference-v1 at first: a setup from then gets the new name. The same
# goes for a model whose id has changed: what refers to it there gets the new one.
#
# Run again, it finds all that and offers to update or to remove it. A key from then is used again, and only ever sent to the
# server it was for. In the environment, NEW_KEY=1 makes it ask for another key, and REMOVE=1 goes straight to removing:
#   curl -fsSL @@ADDRESS@@/connect.sh | REMOVE=1 bash
#
# For bash 3.2 and newer, with curl. All of it is in main, which the last line calls, so a download that breaks off does nothing.

[ -n "$BASH_VERSION" ] || { echo 'This needs bash: curl -fsSL @@ADDRESS@@/connect.sh | bash' >&2; exit 1; }

main() {
  ADDRESS='@@ADDRESS@@'
  PRODUCT='@@PRODUCT@@'
  ID='@@ID@@' OLD_ID=inference-v1
  # Our package for pi, as this script expects it: hic-core, and its extras, each a package of its own beside it.
  HIC_VERSION='@@VERSION@@' HIC_SHA='@@SHA@@'
  EXTRAS=(hic-background-tasks hic-subagents hic-cron hic-todos hic-artifacts hic-notify) # an extra is its place here in all lists about them
  WERE=(hic-background hic-agents '' '' '' '') # what they were called before 1.25.0, when hic-core was hic
  EXTRA_NAMES=('Background commands' Subagents 'Scheduled jobs' 'To-do list' Artifacts Notifications)
  EXTRA_NOTES=('long ones go on while pi does something else' 'agents that pi gives work to, also in workflows' 'pi checks things at set times or every few minutes' 'pi keeps one for longer work, and you see it' 'pi publishes files to your artifacts when you ask' 'pi can notify your phone and computers')
  # Scheduled jobs are looked after by subagents: one needs the other.
  NEEDY=hic-cron NEEDED=hic-subagents
  # What is in their folders, now or in a version before, and the folders in there from the inside out. Only these are ever taken out.
  HIC_FILES='@@FILES@@'
  HIC_FOLDERS='@@FOLDERS@@'
  # Somebody else's package that lets pi search the web. Without a version here it isn't offered.
  WEB_VERSION=0.49.0 WEB_BEFORE=2026-12-18
  AGENTS=(pi opencode) # an agent is 0 or 1 in all lists about them
  FILES=() REALS=() ADDS=() STATES=() ABOUT=() SECRET=() OF=() RENAME=() NAMED=() WRITTEN=() BY_HAND=()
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
  ask_what
  if [ "$WHAT" = remove ]; then remove; return; fi
  ask_key
  ask_agents
  ask_first
  ask_follow
  ask_extras
  ask_web
  prepare
  write_files
  finish
}

# ---- how it looks: docs/remote-sessions.md, "How it looks in a terminal" ----

look() {
  local size
  size=$(stty size <&3 2>/dev/null)
  ROWS=${size% *} COLS=${size#* }
  [ "${ROWS:-0}" -gt 0 ] 2>/dev/null || ROWS=24
  [ "${COLS:-0}" -gt 0 ] 2>/dev/null || COLS=80
  FANCY=1 ACCENT=$'\033[38;5;173m' GREEN=$'\033[32m' RED=$'\033[31m' YELLOW=$'\033[33m' BOLD=$'\033[1m' DIM=$'\033[2m' OFF=$'\033[0m'
  [ -z "$NO_COLOR" ] || ACCENT='' GREEN='' RED='' YELLOW=''
  case ${TERM:-dumb} in dumb) FANCY='' ACCENT='' GREEN='' RED='' YELLOW='' BOLD='' DIM='' OFF='' ;; esac
  # How far text goes, and where long answers stand: behind their names, or below them where that's too narrow.
  WIDE=$((COLS - 1))
  [ "$WIDE" -le 76 ] || WIDE=76
  VALUES=17
  [ "$COLS" -ge 48 ] || VALUES=4
}

header() {
  GAP=1
  printf '\n'
  if [ "$COLS" -lt 48 ]; then printf '  %s%s%s\n  Set up your coding agent\n' "$BOLD" "$PRODUCT" "$OFF"; return; fi
  printf '  %s%s%s   %s\n' \
    "$ACCENT" ' ▄████████▄ ' "$OFF" '' \
    "$ACCENT" '████▀██▀████' "$OFF" "$BOLD$PRODUCT$OFF" \
    "$ACCENT" '████ ██ ████' "$OFF" 'Set up your coding agent' \
    "$ACCENT" '████████████' "$OFF" "$DIM$(fit "$ADDRESS" $((COLS - 18)))$OFF" \
    "$ACCENT" ' ▀████████▀ ' "$OFF" ''
}
# An empty line, before the first answer only: they stand together.
gap() { [ -z "$GAP" ] || printf '\n'; GAP=''; }

# A text in lines of at most so many characters, in WRAPPED. (fold would count bytes on some computers.)
wrap() {
  local word line='' word_wide=$2 globs=$-
  set -f
  WRAPPED=()
  for word in $1; do
    if [ -z "$line" ]; then line=$word
    elif [ $((${#line} + ${#word} + 1)) -le "$word_wide" ]; then line="$line $word"
    else WRAPPED+=("$line") line=$word; fi
  done
  WRAPPED+=("$line")
  case $globs in *f*) ;; *) set +f ;; esac
}
# A text with a color, from a column on.
say() {
  local line
  wrap "$2" $((WIDE - $3))
  for line in "${WRAPPED[@]}"; do printf '%*s%s%s%s\n' "$3" '' "$1" "$line" "$OFF"; done
}
# The same for one line of a list: what doesn't fit goes on two further.
item() {
  local i
  wrap "$1" $((WIDE - 4))
  printf '  %s\n' "${WRAPPED[0]}"
  for ((i = 1; i < ${#WRAPPED[@]}; i++)); do printf '    %s\n' "${WRAPPED[i]}"; done
}
title() { printf '\n  %s%s%s\n' "$BOLD" "$1" "$OFF"; }
hint() { say "$DIM" "$1" "${2:-2}"; }
# A line with a mark in the first column.
marked() {
  local i
  gap
  wrap "$3" $((WIDE - 4))
  printf '  %s%s%s %s\n' "$1" "$2" "$OFF" "${WRAPPED[0]}"
  for ((i = 1; i < ${#WRAPPED[@]}; i++)); do printf '    %s\n' "${WRAPPED[i]}"; done
}
good() { marked "$GREEN" ✓ "$1"; }
bad() { marked "$RED" ✗ "$1"; }
not_now() { marked "$YELLOW" ○ "$1"; }
# What was answered: its name, and the answer beside it. "whole": it's one line as it is.
answered() {
  local i
  gap
  if [ "$3" = whole ]; then WRAPPED=("$2"); else wrap "$2" $((WIDE - VALUES)); fi
  if [ "$VALUES" = 4 ] && { [ -n "$3" ] || [ $((${#2} + 18)) -gt "$COLS" ]; }; then
    printf '  %s✓%s %s\n' "$GREEN" "$OFF" "$1"
    for i in "${WRAPPED[@]}"; do printf '    %s\n' "$i"; done
    return
  fi
  printf '  %s✓%s %s%s\n' "$GREEN" "$OFF" "$(pad "$1" 13)" "${WRAPPED[0]}"
  for ((i = 1; i < ${#WRAPPED[@]}; i++)); do printf '%*s%s\n' "$VALUES" '' "${WRAPPED[i]}"; done
}
# Rows of two columns, from the lists LEFT and RIGHT. Where one doesn't fit, all have the right one below.
columns() {
  local i wide=0 below='' mark='' room=$((COLS - $1 - 1))
  # Of a path that is too long, its end says more.
  for ((i = 0; i < ${#LEFT[@]}; i++)); do [ "${#LEFT[i]}" -le "$room" ] || LEFT[i]=…${LEFT[i]:$((${#LEFT[i]} - room + 1))}; done
  for ((i = 0; i < ${#LEFT[@]}; i++)); do [ "${#LEFT[i]}" -le "$wide" ] || wide=${#LEFT[i]}; done
  for ((i = 0; i < ${#LEFT[@]}; i++)); do [ $((wide + ${#RIGHT[i]} + $1 + 3)) -le "$COLS" ] || below=1; done
  [ -z "$2" ] || mark="$GREEN$2$OFF "
  for ((i = 0; i < ${#LEFT[@]}; i++)); do
    if [ -z "$below" ]; then printf '%*s%s%s   %s%s%s\n' $(($1 - (${#2} ? 2 : 0))) '' "$mark" "$(pad "${LEFT[i]}" "$wide")" "$DIM" "${RIGHT[i]}" "$OFF"
    else
      [ -z "${LEFT[i]}" ] || printf '%*s%s%s\n' $(($1 - (${#2} ? 2 : 0))) '' "$mark" "${LEFT[i]}"
      [ -z "${RIGHT[i]}" ] || hint "${RIGHT[i]}" $(($1 + (${#2} ? 0 : 2)))
    fi
  done
}

# A path as people write it.
short() { case $1 in "$HOME"/*) printf '~%s' "${1#"$HOME"}" ;; *) printf '%s' "$1" ;; esac; }
# 307200 as 307,200.
number() {
  local n=$1 rest=''
  while [ "${#n}" -gt 3 ]; do rest=,${n:$((${#n} - 3))}$rest n=${n%???}; done
  printf '%s' "$n$rest"
}
# A text with spaces after it, or before it, up to a width. (printf would count bytes.)
pad() { if [ "${#1}" -lt "$2" ]; then printf '%s%*s' "$1" $(($2 - ${#1})) ''; else printf '%s' "$1"; fi; }
pad_left() { if [ "${#1}" -lt "$2" ]; then printf '%*s%s' $(($2 - ${#1})) '' "$1"; else printf '%s' "$1"; fi; }
# At most this long.
fit() { if [ "${#1}" -gt "$2" ]; then printf '%s…' "${1:0:$(($2 - 1))}"; else printf '%s' "$1"; fi; }
models() { if [ "${#MODEL_IDS[@]}" = 1 ]; then printf '1 model'; else printf '%s models' "${#MODEL_IDS[@]}"; fi; }

leave() {
  tty_mode "$SAVED"
  [ -z "$FANCY" ] || printf '\033[?25h'
  rm -rf "$TMP"
}
stop() {
  printf '\n\n  Stopped. Nothing was changed.\n\n'
  exit 130
}
give_up() {
  [ -n "$GAP" ] || printf '\n'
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

# The one of a Mac warns about where its output goes, though all is well.
tty_mode() { stty "$@" <&3 >&3 2>/dev/null; }
# Ready for single keys. What was typed or pasted before the question was there doesn't answer it.
keys_on() {
  tty_mode -echo -icanon min 0 time 0
  dd bs=4096 count=1 <&3 >/dev/null 2>&1
  tty_mode min 1 time 0
}
keys_off() { tty_mode "$SAVED"; }

# ---- a question: a block of lines that goes when it's answered ----

# Begins one, in BLOCK: a title, something beside it, and what there is to know, in lines of their own. A line there that begins
# with "! " is about something that didn't work, one with "= " is as it should look.
block() {
  local text line mark
  BLOCK=('')
  wrap "$1" $((WIDE - 2))
  for line in "${WRAPPED[@]}"; do BLOCK+=("  $BOLD$line$OFF"); done
  if [ $((${#line} + ${#2} + 4)) -gt "$WIDE" ]; then BLOCK+=("  $DIM$2$OFF"); elif [ -n "$2" ]; then BLOCK[${#BLOCK[@]} - 1]="  $BOLD$line$OFF  $DIM$2$OFF"; fi
  shift 2
  for text; do
    case $text in
      '= '*) BLOCK+=("${text#= }"); continue ;;
      '! '*) mark="  ${RED}✗$OFF " text=${text#! }; wrap "$text" $((WIDE - 4)) ;;
      *) mark="  $DIM"; wrap "$text" $((WIDE - 2)) ;;
    esac
    for line in "${WRAPPED[@]}"; do
      BLOCK+=("$mark$line$OFF")
      case $mark in *✗*) mark='    ' ;; esac
    done
  done
}
draw() {
  local line
  for line in "${BLOCK[@]}"; do if [ -n "$FANCY" ]; then printf '%s\033[K\n' "$line"; else printf '%s\n' "$line"; fi; done
}
erase() { [ -z "$FANCY" ] || printf '\033[%dA\r\033[J' "${#BLOCK[@]}"; }

# The API key, in KEY: a dot for each character, up to 32.
read_hidden() {
  local dots n
  KEY=''
  if [ -z "$FANCY" ]; then
    printf '  > '
    tty_mode -echo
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

# Chooses among LABELS, with NOTES beside them, beginning at row AT, below what `block` has begun. "many": what is picked is 1 in
# ON. "any": the same, and it may be nothing. "one": the row is AT.
menu() {
  local kind=$1 n=${#LABELS[@]} wide=0 below='' warn='' said='' drawn='' i row mark tint
  [ "${#BLOCK[@]}" -le 2 ] || BLOCK+=('')
  local top=("${BLOCK[@]}")
  for ((i = 0; i < n; i++)); do [ "${#LABELS[i]}" -le "$wide" ] || wide=${#LABELS[i]}; done
  for ((i = 0; i < n; i++)); do [ $((wide + ${#NOTES[i]} + 10)) -le "$COLS" ] || [ -z "${NOTES[i]}" ] || below=1; done
  if [ -z "$FANCY" ] || [ $((${#BLOCK[@]} + n * (${#below} + 1) + 2)) -gt "$ROWS" ]; then menu_plain "$kind" "$wide"; return; fi
  keys_on
  printf '\033[?25l'
  while :; do
    [ -z "$drawn" ] || printf '\033[%dA\r' "${#BLOCK[@]}"
    drawn=1 BLOCK=("${top[@]}")
    for ((i = 0; i < n; i++)); do
      mark='' tint=''
      if [ "$i" = "$AT" ]; then row="  ${ACCENT}› " tint=$ACCENT; else row='    '; fi
      if [ "$kind" != one ]; then if [ "${ON[i]}" = 1 ]; then mark="${GREEN}✓$OFF $tint"; else mark="$OFF${DIM}○$OFF $tint"; fi; fi
      row=$row$mark
      if [ -z "$below" ]; then BLOCK+=("$row$(pad "${LABELS[i]}" "$wide")$OFF   $DIM${NOTES[i]}$OFF"); continue; fi
      BLOCK+=("$row$(fit "${LABELS[i]}" $((COLS - 7)))$OFF")
      [ -z "${NOTES[i]}" ] || BLOCK+=("      $DIM$(fit "${NOTES[i]}" $((COLS - 7)))$OFF")
    done
    if [ -n "$warn" ]; then BLOCK+=("  ${RED}✗$OFF $warn")
    elif [ -n "$said" ]; then BLOCK+=("  $(fit "$said" $((COLS - 3)))")
    elif [ "$kind" != one ]; then BLOCK+=("  ${DIM}↑↓ move, Space picks, Enter goes on$OFF")
    else BLOCK+=("  ${DIM}↑↓ choose, Enter goes on$OFF"); fi
    warn='' said=''
    draw
    key
    case $K in
      up | k) AT=$(((AT + n - 1) % n)) ;;
      down | j) AT=$(((AT + 1) % n)) ;;
      space) [ "$kind" = one ] || { ON[AT]=$((1 - ON[AT])); in_pairs "$AT"; } ;;
      enter)
        [ "$kind" = many ] || break
        case ${ON[*]} in *1*) break ;; esac
        warn='Pick at least one with Space'
        ;;
    esac
  done
  erase
  printf '\033[?25h'
  keys_off
}

# Of the rows in `pair` the first needs the second, so it's never picked alone. $1: the row that was just changed; the other one
# follows it, and `said` says so.
in_pairs() {
  local needy=${pair% *} needed=${pair#* }
  if [ -z "$pair" ] || [ "${ON[needy]}${ON[needed]}" != 10 ]; then return; fi
  if [ "$1" = "$needed" ]; then ON[needy]=0 said="${LABELS[needy]} need ${LABELS[needed]}: both out"
  else ON[needed]=1 said="${LABELS[needy]} need ${LABELS[needed]}: both in"; fi
}

# The same for a terminal that can't move the cursor, by number.
menu_plain() {
  local n=${#LABELS[@]} i now='' answer one good_ones
  draw
  for ((i = 0; i < n; i++)); do
    if [ -z "${NOTES[i]}" ]; then printf '  %*s  %s\n' "${#n}" $((i + 1)) "${LABELS[i]}"
    elif [ $(($2 + ${#NOTES[i]} + 9)) -le "$COLS" ]; then printf '  %*s  %s   %s\n' "${#n}" $((i + 1)) "$(pad "${LABELS[i]}" "$2")" "${NOTES[i]}"
    else printf '  %*s  %s\n     %s\n' "${#n}" $((i + 1)) "${LABELS[i]}" "${NOTES[i]}"; fi
    if [ "$1" != one ]; then [ "${ON[i]}" != 1 ] || now="$now $((i + 1))"; fi
  done
  [ "$1" != one ] || now=" $((AT + 1))"
  while :; do
    case $1 in one) printf '  Number' ;; many) printf '  Numbers, with spaces between them' ;; any) printf '  Numbers, with spaces between them, or 0 for none' ;; esac
    [ -z "$now" ] || printf ' [%s]' "${now# }"
    printf ': '
    IFS= read -r answer <&3 || stop
    answer=${answer:-$now}
    case $1$answer in any | any0) good_ones=' ' ;; *) good_ones='' ;; esac
    answer=${answer//[!0-9]/ }
    for one in $answer; do [ "${#one}" -lt 4 ] && [ "$one" -ge 1 ] && [ "$one" -le "$n" ] && good_ones="$good_ones $((one - 1))"; done
    [ -n "$good_ones" ] || continue
    for ((i = 0; i < n; i++)); do ON[i]=0; done
    for one in $good_ones; do ON[one]=1 AT=$one; done
    return
  done
}
# Yes or no, beginning with one of them; the answer is the status.
yes_no() {
  LABELS=(Yes No) NOTES=('' '') AT=0
  [ "$1" = yes ] || AT=1
  menu one
  return "$AT"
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
# whether what has the old name there is this server's, or moves to it, and so gets the new one. FROM: another server it was for.
# NAMES: those that are set up. Of our package for pi: HIC, its version, when pi has it; HIC_ASKED, whether it was offered before;
# HIC_OTHER, another server it follows, as pi has it only once; HIC_WHOLE, whether it's from before the extras, with all of them in
# it; HIC_AT, its name, which is the one from before 1.25.0 as long as pi has only that; HIC_LINK, why it's left alone: it's a link of
# somebody who works on it, or other, which isn't ours. Of
# each extra: IN, whether pi has it, under either name; IS, how it is with its folder: none, ours, a link of somebody who works on it,
# or other, which isn't ours. OURS: the names of all that are. OLDS: those of them from before 1.25.0.
# WEB_IS: how pi-web-access is there already, or why it can't be offered; WEB_ASKED.
find_earlier() {
  local i was key old old_key name at
  PI_DIR=${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}
  # shellcheck disable=SC2088 # as pi reads it
  case $PI_DIR in '~') PI_DIR=$HOME ;; '~/'*) PI_DIR=$HOME/${PI_DIR#??} ;; esac
  PI_DIR=${PI_DIR%/}
  HIC_DIR=$PI_DIR/hic-core HIC_OLD=$PI_DIR/hic # the second one also has what the package keeps, state.json
  OPENCODE_FILE=${XDG_CONFIG_HOME:-$HOME/.config}/opencode/opencode.json
  if [ ! -e "$OPENCODE_FILE" ] && [ -e "${OPENCODE_FILE}c" ]; then OPENCODE_FILE=${OPENCODE_FILE}c; fi
  OPENCODE_KEYS=$HOME/.local/share/opencode

  OURS="hic-core hic ${EXTRAS[*]} ${WERE[*]}"
  for i in "$ID" "$OLD_ID"; do
    { facts "$PI_DIR/auth.json" "$i"; facts "$PI_DIR/models.json" "$i"; facts "$PI_DIR/settings.json" "$i"; } >"$TMP/$i.0"
    { facts "$OPENCODE_FILE" "$i"; key_fact "$OPENCODE_KEYS/$i.key"; } >"$TMP/$i.1"
  done
  HAD=() KEYS=() DEFAULTS=() MOVE=() FROM=('' '') NAMES=''
  for i in 0 1; do
    was=$(fact address "$TMP/$ID.$i") key=$(fact key "$TMP/$ID.$i") old=$(fact address "$TMP/$OLD_ID.$i") old_key=$(fact key "$TMP/$OLD_ID.$i")
    DEFAULTS[i]=$(fact default "$TMP/$ID.$i") KEYS[i]='' HAD[i]='' MOVE[i]=''
    [ -n "$was$key$old$old_key" ] || continue
    # With both names there, one that is for another server stays what it is.
    if [ -z "$was" ] || [ -z "$old" ] || same_server "$old"; then
      MOVE[i]=1 was=${was:-$old} key=${key:-$old_key}
      case ${DEFAULTS[i]} in "$OLD_ID"/*) DEFAULTS[i]=$ID/${DEFAULTS[i]#*/} ;; esac
    fi
    HAD[i]=1 NAMES=${NAMES:+$NAMES and }${AGENTS[i]}
    if same_server "$was"; then if whole_key "$key"; then KEYS[i]=$key; fi; else FROM[i]=$(origin "$was") FROM[i]=${FROM[i]:-another server}; fi
  done

  HIC='' HIC_AT=hic-core HIC_ASKED='' HIC_OTHER='' HIC_WHOLE='' HIC_LINK='' WEB_IS=$(fact web "$TMP/$ID.0") WEB_ASKED=''
  if ! has_entry hic-core; then case $(how_is hic) in ours | link) if has_entry hic || { [ ! -e "$HIC_DIR" ] && [ -f "$HIC_OLD/hic.json" ]; }; then HIC_AT=hic; fi ;; esac; fi
  at=$PI_DIR/$HIC_AT
  if [ -e "$at" ] || [ -L "$at" ]; then
    HIC_ASKED=1
    case $(how_is "$HIC_AT") in link) HIC_LINK='link' ;; other) HIC_LINK=other ;; esac
    { facts "$at/package.json"; facts "$at/hic.json"; } >"$TMP/hic-was"
    WEB_ASKED=$(fact asked "$TMP/hic-was") HIC_OTHER=$(fact of "$TMP/hic-was")
    case $HIC_OTHER in "$ID" | "$OLD_ID") HIC_OTHER='' ;; esac
    if has_entry "$HIC_AT" && [ -f "$at/package.json" ]; then HIC=$(fact version "$TMP/hic-was") HIC=${HIC:-0}; else HIC_OTHER=''; fi
    case $HIC in 0 | 0.* | 1.[0-9].* | 1.1[0-9].* | 1.2[01].*) HIC_WHOLE=1 ;; esac
    [ -z "$HIC_OTHER" ] || HIC=''
  fi
  OURS='' OLDS='' IS=() IN=()
  [ "$HIC_LINK" = other ] || OURS=hic-core
  case $(how_is hic) in other) ;; link) OURS="$OURS hic" ;; *) OLDS=hic ;; esac
  for i in "${!EXTRAS[@]}"; do
    name=${EXTRAS[i]} was=${WERE[i]} IS[i]=$(how_is "${EXTRAS[i]}") IN[i]=0
    if [ "${IS[i]}" != other ]; then
      OURS="$OURS $name"
      ! has_entry "$name" || IN[i]=1
    fi
    [ -n "$was" ] || continue
    case $(how_is "$was") in
      other) ;;
      link) OURS="$OURS $was"; [ "${IS[i]}" != none ] || IS[i]='link' ;;
      *) OLDS="$OLDS $was"; [ "${IS[i]}" = other ] || ! has_entry "$was" || IN[i]=1 ;;
    esac
  done
  OURS="$OURS $OLDS"
  [ ! -e "$PI_DIR/extensions/pi-web-access" ] || WEB_IS=${WEB_IS:-$PI_DIR/extensions/pi-web-access}
}

# How it is with the folder of a package of ours: none, ours, link or other, which isn't ours. The first two may have no package in them,
# but only what is kept there.
how_is() {
  local at=$PI_DIR/$1 name
  if [ ! -e "$at" ] && [ ! -L "$at" ]; then echo none; return; fi
  name=$(facts "$at/package.json" | fact name -)
  if [ "$name" != "$1" ]; then case $1$name in hic-core | hic) [ -L "$at" ] || [ -e "$at/hic.json" ] || [ -e "$at/state.json" ] || { echo other; return; } ;; *) echo other; return ;; esac; fi
  if [ -L "$at" ]; then echo link; else echo ours; fi
}
# Whether pi's settings have one of our packages.
has_entry() { grep -qx "entry	$1" "$TMP/$ID.0"; }

# WHAT: set up, update, change or remove.
ask_what() {
  WHAT='set up'
  if [ -n "$REMOVE" ]; then WHAT=remove; return; fi
  [ -n "$NAMES" ] || return
  LABELS=(Update Change 'Remove HIC') NOTES=('keeps your key and your answers' 'agents, first model and extras' "from $NAMES") AT=0
  LABELS[2]="Remove $PRODUCT"
  block "$PRODUCT is set up here for $NAMES" ''
  menu one
  case $AT in 0) WHAT=update ;; 1) WHAT=change ;; 2) WHAT=remove; return ;; esac
  answered "${LABELS[AT]}" "$NAMES"
  if [ -n "${FROM[0]}" ] && [ "${FROM[0]}" = "${FROM[1]}" ]; then not_now "Both were for ${FROM[0]} so far and move here"; return; fi
  for AT in 0 1; do [ -z "${FROM[AT]}" ] || not_now "${AGENTS[AT]} was for ${FROM[AT]} so far and moves here"; done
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
  [ -z "$FANCY" ] || printf '  %sChecking the key…%s' "$DIM" "$OFF"
  ask_server /v1/setup/models "$TMP/answer" -d details=1 -d ids=1
  [ -z "$FANCY" ] || printf '\r\033[K'
  case $STATUS in
    200) cp "$TMP/answer" "$TMP/models" ;;
    401 | 429) return 1 ;;
    000) give_up "Can't reach $ADDRESS. Check your connection, then try again." ;;
    *) give_up "$(reason)" ;;
  esac
}

# KEY: the one an earlier run left, if the server still takes it. With two different ones, the first that works, for both. What
# is wrong with one goes to WRONG.
use_earlier() {
  local i one='' whose
  WRONG=()
  [ -z "$NEW_KEY" ] || return 1
  if [ -z "${HAD[0]}" ] || [ -z "${HAD[1]}" ]; then one=1
  elif [ "${KEYS[0]}" = "${KEYS[1]}" ]; then one=1 KEYS[1]=''; fi
  for i in 0 1; do
    [ -n "${KEYS[i]}" ] || continue
    if [ -n "$one" ]; then whose='the key you have'; else whose="the key of ${AGENTS[i]}"; fi
    if check_key "${KEYS[i]}"; then answered 'API key' "the one ${whose#the key }, $(ending "$KEY")$([ -n "$one" ] || printf ', for both')"; return; fi
    WRONG+=("! T${whose#t}, $(ending "$KEY"), can't be used. $(reason)")
  done
  return 1
}

ask_key() {
  local id name context answer takes others i most=0 wrong
  if ! use_earlier; then
    wrong=("${WRONG[@]}")
    while :; do
      block 'Your API key' '' "${wrong[@]}" "Paste one from $PRODUCT, under Settings > API keys. It stays hidden."
      draw
      read_hidden
      erase
      KEY=${KEY//[[:space:]]/} wrong=()
      case $KEY in
        '') continue ;;
        sk-inf-*) if ! whole_key "$KEY"; then wrong=("! That isn't a whole key. Copy it once more."); continue; fi ;;
        *) wrong=("! That isn't a key from here. They begin with sk-inf-."); continue ;;
      esac
      if check_key "$KEY"; then break; fi
      wrong=("! $(reason)")
    done
    answered 'API key' "$(ending "$KEY")"
  fi

  # BEST: to suggest when one has to be named. The server's default, else the one with the most context.
  MODEL_IDS=() MODEL_NAMES=() CONTEXTS=() ANSWERS=() TAKES=() BEST=0
  while IFS=$'\t' read -r id name context answer takes others; do
    [ "$context" -le "$most" ] || most=$context BEST=${#MODEL_IDS[@]}
    MODEL_IDS+=("$id") MODEL_NAMES+=("$name") CONTEXTS+=("$(number "$context")") ANSWERS+=("$(number "$answer")")
    if [ "$takes" = pictures ]; then TAKES+=('reads pictures'); else TAKES+=('text only'); fi
    # What an agent begins with may have another id of it.
    for i in 0 1; do case $'\t'$others$'\t' in *$'\t'"${DEFAULTS[i]#"$ID"/}"$'\t'*) [ "${DEFAULTS[i]#"$ID"/}" = "${DEFAULTS[i]}" ] || DEFAULTS[i]=$ID/$id ;; esac; done
  done <"$TMP/models"
  [ "${MODEL_IDS[0]}" != default ] || BEST=0
  NAMED=("$TMP/models" "$TMP/models")
  [ "${#MODEL_IDS[@]}" -gt 0 ] || give_up 'There is no model to use right now. Try again later.'
  show_models
}

# What there is to use: the same numbers that go into the files. A name, then what it can take; one line each when there are many.
show_models() {
  local i n=${#MODEL_IDS[@]} room=$((WIDE - VALUES)) name facts takes
  for ((i = 0; i < n; i++)); do
    name=$(fit "${MODEL_NAMES[i]}" "$room") takes=${TAKES[i]}
    if [ $((${#name} + ${#takes} + 2)) -le "$room" ] && [ "$n" -le 5 ]; then name="$name  $DIM$takes$OFF" takes=''; fi
    if [ "$i" = 0 ]; then answered "$([ "$n" = 1 ] && echo Model || echo Models)" "$name" whole; else printf '%*s%s\n' "$VALUES" '' "$name"; fi
    if [ "$n" -gt 5 ]; then hint "${CONTEXTS[i]} tokens of context" "$VALUES"; continue; fi
    facts="${CONTEXTS[i]} tokens of context, answers up to ${ANSWERS[i]}"
    if [ "${#facts}" -le "$room" ]; then hint "$facts" "$VALUES"; [ -z "$takes" ] || hint "$takes" "$VALUES"
    else hint "${CONTEXTS[i]} tokens of context" "$VALUES"; hint "answers up to ${ANSWERS[i]}" "$VALUES"; [ -z "$takes" ] || hint "$takes" "$VALUES"; fi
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
    if [ -z "$NAMES" ]; then ON[i]=${INSTALLED[i]}; else ON[i]=${HAD[i]:-0}; fi
    [ -z "${HAD[i]}" ] || NOTES[i]="${NOTES[i]}, set up already"
  done
  if [ "$WHAT" = update ]; then PICKED=("${ON[@]}") CHOSEN=$NAMES; return; fi
  [ "${ON[0]}${ON[1]}" != 01 ] || AT=1
  block 'Which agents?' ''
  menu many
  PICKED=("${ON[@]}") CHOSEN=''
  for i in 0 1; do [ "${PICKED[i]}" = 0 ] || CHOSEN=${CHOSEN:+$CHOSEN and }${AGENTS[i]}; done
  answered Agents "$CHOSEN"
}

# The row of a model of ours, from what a setting has: PROVIDER/its-id.
row_of() {
  local i
  for ((i = 0; i < ${#MODEL_IDS[@]}; i++)); do [ "$ID/${MODEL_IDS[i]}" != "$1" ] || { printf '%s' "$i"; return; }; done
}

# BEGIN: for each agent the row of the model that becomes its first one, or nothing.
ask_first() {
  local i row now who begins gone='' kept='' none=1 room=0 only=(0 1) offset=1 text=()
  BEGIN=('' '')
  for i in 0 1; do
    [ "${PICKED[i]}" = 1 ] || continue
    now=${DEFAULTS[i]} row=$(row_of "${DEFAULTS[i]}") who=${AGENTS[i]} begins=begins
    if [ "${PICKED[0]}${PICKED[1]}" = 11 ] && [ "${DEFAULTS[0]}" = "${DEFAULTS[1]}" ]; then
      [ "$i" = 0 ] || break
      who=Both begins=begin
    fi
    if [ -z "$now" ]; then kept=1; [ "$who" = Both ] || [ "${PICKED[0]}${PICKED[1]}" != 11 ] || text+=("$who has none set now."); continue; fi
    none=''
    if [ -n "$row" ]; then text+=("$who $begins with ${MODEL_NAMES[row]} now."); kept=1
    else
      case $now in
        "$ID"/*) text+=("! $who $begins with ${now#*/} now, which isn't available any more"); gone=$i ;;
        *) text+=("$who $begins with $now now."); kept=1 ;;
      esac
    fi
  done
  # An update keeps it, unless it's gone.
  if [ "$WHAT" = update ] && [ -z "$gone" ]; then return; fi

  LABELS=("$(if [ -n "$none" ]; then echo 'None of these'; else echo 'Keep it as it is'; fi)") NOTES=('') AT=0
  if [ -n "$none" ]; then AT=$((BEST + 1))
  elif [ -n "$gone" ]; then
    AT=$((BEST + 1))
    # Another agent's model isn't touched by replacing the one that's gone.
    if [ -n "$kept" ]; then AT=1 LABELS+=("${MODEL_NAMES[BEST]}, only in ${AGENTS[gone]}") NOTES+=('') only=("$gone") offset=2; fi
  fi
  for ((i = 0; i < ${#MODEL_IDS[@]}; i++)); do [ "${#CONTEXTS[i]}" -le "$room" ] || room=${#CONTEXTS[i]}; done
  for ((i = 0; i < ${#MODEL_IDS[@]}; i++)); do LABELS+=("${MODEL_NAMES[i]}") NOTES+=("$(pad_left "${CONTEXTS[i]}" "$room") tokens"); done
  block "Which model to begin with?" '' "${text[@]}"
  menu one
  if [ "$AT" = 0 ]; then answered 'First model' "$(if [ -n "$none" ]; then echo none; else echo 'as it is'; fi)"; return; fi
  row=$((AT - offset))
  if [ "$offset" = 2 ] && [ "$AT" -ge 2 ]; then only=(0 1); elif [ "$offset" = 2 ]; then row=$BEST; fi
  for i in "${only[@]}"; do [ "${PICKED[i]}" = 0 ] || BEGIN[i]=$row; done
  answered 'First model' "${LABELS[AT]}"
}

# FOLLOW: whether pi gets our package. One that is there is only updated. Whoever said no, or took it out, is asked again, with
# no selected.
ask_follow() {
  FOLLOW=''
  [ "${PICKED[0]}" = 1 ] || return
  [ "$HIC_LINK" != other ] || not_now "$PRODUCT can't follow pi. There is another folder $(short "$PI_DIR/$HIC_AT")"
  [ -z "$HIC_LINK" ] || return
  if [ -n "$HIC" ] && [ "$WHAT" = update ]; then FOLLOW=1; return; fi
  block "Follow pi from $PRODUCT?" '' 'Adds /remote-control to pi: it shows a session on your page, live, and you can reply from there. No session is shown until you type it.' ${HIC_OTHER:+"Now it's $HIC_OTHER that it is followed from. This takes its place."}
  if yes_no "$(if [ -n "$HIC" ] || [ -z "$HIC_ASKED" ]; then echo yes; else echo no; fi)"; then FOLLOW=1; answered 'Follow pi' 'yes, with /remote-control'; else answered 'Follow pi' no; fi
}

# EXTRA: of each extra, 1 when pi gets it. An update keeps those that are there. At first all are picked, and all come along from
# a package that had them in it.
ask_extras() {
  local i at all=$HIC_WHOLE rows=() texts=() names='' pair='' said='' needed=''
  EXTRA=()
  [ -n "$FOLLOW" ] || return
  case "$HIC ${IN[*]}" in ' '*1*) ;; ' '*) all=1 ;; esac
  LABELS=() NOTES=() ON=() AT=0
  for i in "${!EXTRAS[@]}"; do
    EXTRA[i]=${IN[i]}
    [ "${EXTRAS[i]}" != "$NEEDED" ] || needed=$i
    case ${IS[i]} in
      other) texts+=("${EXTRA_NAMES[i]} can't be added. There is another folder $(short "$PI_DIR/${EXTRAS[i]}")"); continue ;;
      link) continue ;;
    esac
    if [ "${EXTRAS[i]}" = "$NEEDY" ]; then
      case ${IS[needed]} in other) texts+=("${EXTRA_NAMES[i]} can't be added without ${EXTRA_NAMES[needed]}"); continue ;; link) ;; *) pair="${#rows[@]} $((${#rows[@]} - 1))" ;; esac
    fi
    [ -z "$all" ] || EXTRA[i]=1
    rows+=("$i") LABELS+=("${EXTRA_NAMES[i]}") NOTES+=("${EXTRA_NOTES[i]}") ON+=("${EXTRA[i]}")
  done
  if [ -n "$HIC" ] && [ "$WHAT" = update ]; then
    [ "$HIC_AT" = hic-core ] || for i in "${texts[@]}"; do not_now "$i"; done
    # Told once: by the update from the version before it.
    for i in "${!EXTRAS[@]}"; do case ${EXTRAS[i]}${IS[i]}${IN[i]}$HIC in hic-cronnone01.22.*) not_now "There is a new extra, ${EXTRA_NAMES[i]}. Change adds it" ;; esac; done
    return
  fi
  [ "${#rows[@]}" -gt 0 ] || return
  block 'Which extras for pi?' '' "${texts[@]/#/! }" 'Each is a small package beside hic-core. You can add or remove them later, with Change.'
  menu any
  in_pairs ''
  for at in "${!rows[@]}"; do
    EXTRA[rows[at]]=${ON[at]}
    [ "${ON[at]}" = 0 ] || names=${names:+$names, }${LABELS[at]}
  done
  case ${#rows[@]}${ON[*]} in *0*) ;; "${#EXTRAS[@]}"*) names=all ;; esac
  answered Extras "${names:-none}"
  [ -z "$said" ] || not_now "$said"
}

# WEB: whether to install pi-web-access, which isn't ours. Only with npm behind pi: with another, its dependencies can't be held
# at a date. An answer from before holds, unless it's to be changed.
ask_web() {
  WEB='' WEB_OFFERED=''
  [ -n "$WEB_VERSION" ] && [ "${PICKED[0]}${INSTALLED[0]}" = 11 ] && [ -z "$WEB_IS" ] && [ -z "$(fact npm "$TMP/$ID.0")" ] || return
  [ "$WHAT" != update ] || [ "$WEB_ASKED" != no ] || return
  block 'Let pi search the web?' recommended \
    "Installs pi-web-access $WEB_VERSION by nicobailon. It isn't part of $PRODUCT and runs with your rights." \
    'Searches go to Exa. A page can contain text that tries to steer pi.'
  WEB_OFFERED=1 WEB_ASKED=''
  if yes_no no; then WEB=1; answered 'Web search' "yes, pi-web-access $WEB_VERSION"; else answered 'Web search' no; fi
}

# ---- the files ----

# Puts our part of one JSON file (ADD, as the server made it) into the text of another (standard input), and leaves all the
# rest as it's written, to the last space. Ends with 0; 3: nothing to change; 4: it isn't plain JSON. With LOOSE it reads
# comments too, and only says whether there is something to change (4) or not (3). With DO=facts it prints what a file has of
# ours instead: address, key, default and model lines and some more, with tabs. With DO=rename it gives what has the name OLD
# ours, ID, and our models the ids they have now, by the list MODELS, and says so in the file SAID, and with DO=strip it takes out what is ours, or with ONLY only our packages; both end in the same way. DO=what says in
# words what that would be. (awk, because every computer has it. The one of a Mac is old: no {n} in patterns, no functions of
# gawk. And no single quote in here.)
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
function value(depth,  id, c, end, k, v, a, s) {
  if (depth > 200) no()
  skip(); id = ++VALUES; FROM[id] = P; COUNT[id] = 0; c = substr(T, P, 1); OBJECT[id] = (c == "{"); LIST[id] = (c == "[")
  if (c == "\"") string()
  else if (c == "{" || c == "[") {
    end = c == "{" ? "}" : "]"
    P++; skip()
    if (substr(T, P, 1) == end) P++
    else do {
      skip(); s = P
      if (OBJECT[id]) { a = P + 1; k = string(); skip(); if (substr(T, P++, 1) != ":") no() }
      v = value(depth + 1)
      KEY[id, ++COUNT[id]] = k; KEY_AT[id, COUNT[id]] = a; START[id, COUNT[id]] = s; MEMBER[id, COUNT[id]] = v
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
  return s ~ /^"/ ? unquoted(substr(s, 2, length(s) - 2)) : s
}
function unquoted(s) { gsub(/\\"/, "\"", s); gsub(/\\\//, "/", s); gsub(/\\\\/, "\\", s); return s }
function pictures(list,  i) { for (i = 1; i <= COUNT[list]; i++) if (plain(MEMBER[list, i]) == "image") return "pictures"; return "text" }
function fact(what, s) { if (s != "") print what "\t" s }
# The names of the thinking levels; those with null there are not.
function levels(map,  i, k, s) { for (i = 1; i <= COUNT[map]; i++) if (plain(MEMBER[map, i]) != "null") { k = KEY[map, i]; s = s (s == "" ? "" : ", ") (k == "none" ? "off" : k) } return s == "" ? "none" : s }
# A price, or 0.
function price(v) { v = plain(v); return v == "" ? 0 : v }
function model(id, m, context, answer, input, thinking, cached,  cost) { cost = member(m, "cost"); print "model\t" id "\t" (plain(member(m, "name")) == "" ? id : plain(member(m, "name"))) "\t" (plain(context) + 0) "\t" (plain(answer) + 0) "\t" pictures(input) "\t" levels(thinking) "\t" price(member(cost, "input")) "\t" price(member(cost, cached)) "\t" price(member(cost, "output")) }
# Which package of ours an entry of pi packages is, of those in OURS: the folder of that name beside its settings, however that is
# written. Nothing when it is none.
function source(v) { return plain(v) == "" ? plain(member(v, "source")) : plain(v) }
function is_us(s,  at) {
  if (s == "" || s ~ /^(npm|git|github|https?|ssh|builtin):/) return ""
  if (substr(s, 1, 2) == "~/") s = ENVIRON["HOME"] substr(s, 2)
  if (s !~ /^\//) s = ENVIRON["PI_AT"] "/" s
  while (sub(/\/\.\//, "/", s)) continue
  sub(/\/+$/, "", s)
  at = ENVIRON["PI_AT"] "/"
  if (index(s, at) != 1) return ""
  s = substr(s, length(at) + 1)
  return s !~ /[ \/]/ && index(" " ENVIRON["OURS"] " ", " " s " ") ? s : ""
}
function facts(  top, our, list, i, m) {
  top = object(T); list = member(top, "packages")
  for (i = 1; i <= COUNT[list]; i++) {
    m = source(MEMBER[list, i])
    fact("entry", is_us(m))
    if (m ~ /(^|[\/:])pi-web-access([@#\/.]|$)/) fact("web", m)
  }
  if (member(top, "npmCommand")) fact("npm", "other")
  fact("name", plain(member(top, "name"))); fact("version", plain(member(top, "version"))); fact("of", plain(member(top, "provider"))); fact("asked", plain(member(top, "web"))); fact("device", plain(member(top, "device")))
  fact("key", plain(member(member(top, ID), "key")))
  if (our = member(member(top, "providers"), ID)) {
    fact("address", plain(member(our, "baseUrl"))); list = member(our, "models")
    for (i = 1; i <= COUNT[list]; i++) { m = MEMBER[list, i]; model(plain(member(m, "id")), m, member(m, "contextWindow"), member(m, "maxTokens"), member(m, "input"), member(m, "thinkingLevelMap"), "cacheRead") }
  }
  if (our = member(member(top, "provider"), ID)) {
    fact("address", plain(member(member(our, "options"), "baseURL"))); list = member(our, "models")
    for (i = 1; i <= COUNT[list]; i++) { m = MEMBER[list, i]; model(KEY[list, i], m, member(member(m, "limit"), "context"), member(member(m, "limit"), "output"), member(member(m, "modalities"), "input"), member(m, "variants"), "cache_read") }
  }
  if (plain(member(top, "defaultModel")) != "") fact("default", plain(member(top, "defaultProvider")) "/" plain(member(top, "defaultModel")))
  fact("default", plain(member(top, "model")))
}
# Gives what is called OLD the name ID, where these agents have such names: our part itself, and what refers to it or to one of
# its models. Where both names have a part, the one with the old name goes. And gives our models, wherever that refers to them, the
# ids they have now. And the entries of our packages the names of now, by SWAP: "old=new old=new". The rest of an entry stays.
function edit(from, to, new) { EDIT[++EDITS] = from; EDIT_TO[EDITS] = to; EDIT_NEW[EDITS] = new }
# The name of ours that stands at a place in T, and ends there.
function name_at(at) {
  if (OLD != "" && substr(T, at, length(OLD) + 1) ~ /["\/\\]$/ && substr(T, at, length(OLD)) == OLD) return OLD
  return substr(T, at, length(ID) + 1) ~ /["\/\\]$/ && substr(T, at, length(ID)) == ID ? ID : ""
}
# The id of a model from one place in T to another, also with how much it thinks behind it. As a key in an object, unless that has
# the new one too.
function model_id(at, end, among,  s, m) {
  s = substr(T, at, end - at); m = unquoted(s)
  if (!(m in NOW) && match(s, /[:#][^:#\/]*$/)) { end = at + RSTART - 1; m = unquoted(substr(s, 1, RSTART - 1)) }
  if (!(m in NOW) || (among && member(among, ID "/" NOW[m]))) return
  edit(at, end, NOW[m]); MOVED[m]; MODELS_MOVED++
}
# PROVIDER/its-id, from a place in T to another.
function reference(at, end, among,  name) {
  name = name_at(at)
  if (name == "") return
  if (name == OLD) edit(at, at + length(OLD), ID)
  at += length(name)
  if (at < end) model_id(at + (substr(T, at, 1) == "\\" ? 2 : 1), end, among)
}
function rename(id, path,  i, k, v, n) {
  n = length(OLD)
  if (path == "\tpackages" && LIST[id]) {
    for (i = 1; i <= COUNT[id]; i++) {
      v = MEMBER[id, i]; k = is_us(source(v)); if (!(k in SWAP)) continue
      if (OBJECT[v]) v = member(v, "source")
      edit(FROM[v] + 1, TO[v] - 1, SWAP[k]); SWAPPED++; if (LOOSE || k != "hic") print "the packages\tpackage renamed: " k " → " SWAP[k] >SAID
    }
    return
  }
  if (!OBJECT[id] && !LIST[id]) {
    if (substr(T, FROM[id], 1) != "\"") return
    if (path == "\tdefaultModel") { if (FIRST == ID || (OLD != "" && FIRST == OLD)) model_id(FROM[id] + 1, TO[id] - 1); return }
    if (path ~ /^\t(defaultProvider|(enabled|disabled)_providers\t)$/ ? plain(id) == name_at(FROM[id] + 1) : plain(id) ~ /\// && path ~ /^\t(model|small_model|enabledModels\t|(agents?|mode|commands?)\t[^\t]*\tmodel)$/) reference(FROM[id] + 1, TO[id] - 1)
    return
  }
  for (i = 1; i <= COUNT[id]; i++) {
    k = KEY[id, i]; v = MEMBER[id, i]
    if (OLD != "" && k == OLD && OBJECT[v] && path ~ /^(\tproviders?)?$/) {
      if (!member(id, ID)) edit(KEY_AT[id, i], KEY_AT[id, i] + n, ID)
      else if (i < COUNT[id]) edit(KEY_AT[id, i] - 1, KEY_AT[id, i + 1] - 1, "")
      else edit(TO[MEMBER[id, i - 1]], TO[v], "")
    } else {
      if (path ~ /^\t(modelThinkingLevels|compaction\tmodelOverrides)$/) reference(KEY_AT[id, i], KEY_AT[id, i] + length(k), id)
      rename(v, path "\t" k)
    }
  }
}
# What is ours: in words what a member of an object or a list is, or nothing. FIRST is whether the first model is one of ours.
function of_us(path, k, v,  n) {
  # What is empty only because of us.
  if ((path "\t" k) in EMPTIED && !COUNT[v]) return "-"
  if (path == "\tpackages") return ONLY != "rest" && is_us(source(v)) != "" ? "the package" (SEVERAL ? "s" : "") : ""
  if (ONLY == "plugin") return ""
  if (path ~ /^(\tproviders?)?$/ && k == ID && OBJECT[v]) { n = COUNT[member(v, "models")]; return path == "" ? "your key" : n == 1 ? "1 model" : n ? n " models" : "the provider" }
  if (path == "" && FIRST && (k == "defaultProvider" || k == "defaultModel")) return "first model"
  if (index(plain(v), ID "/") == 1) {
    if (path == "" && k == "model") return "first model"
    if (path == "" && k == "small_model") return "small model"
    if (path == "\tenabledModels") return "choices for its models"
    if (k == "model" && path ~ /^\t(agents?|mode|commands?)\t[^\t]*$/) return "models of agents"
  }
  if (path ~ /^\t(enabled|disabled)_providers$/ && plain(v) == ID) return "choices"
  if (path ~ /^\t(modelThinkingLevels|compaction\tmodelOverrides)$/ && index(k, ID "/") == 1) return "choices for its models"
  return ""
}
# Finds what is ours. Says all of it, or takes the first out of T; the status is whether there was some.
function strip(id, path,  i, n, v, what, k) {
  for (i = 1; i <= COUNT[id]; i++) {
    v = MEMBER[id, i]; what = of_us(path, KEY[id, i], v)
    if (what != "") {
      FOUND = 1
      if (DO == "what") { print what; continue }
      n = COUNT[id]
      if (n == 1) { T = substr(T, 1, FROM[id]) substr(T, TO[id] - 1); if (path ~ /^\t(packages|enabledModels|modelThinkingLevels|compaction|compaction\tmodelOverrides|(enabled|disabled)_providers)$/) EMPTIED[path] }
      else if (i < n) T = substr(T, 1, START[id, i] - 1) substr(T, START[id, i + 1])
      else {
        n = TO[v]
        # Where all was on one line, the new one behind ours came with it.
        if (!index(substr(T, FROM[id], START[id, 1] - FROM[id]), "\n") && substr(T, n, length(LINE)) == LINE) {
          n += length(LINE); k = path
          while (sub(/\t[^\t]*$/, "", k) && substr(T, n, length(TAB)) == TAB) n += length(TAB)
        }
        T = substr(T, 1, TO[MEMBER[id, i - 1]] - 1) substr(T, n)
      }
      return 1
    }
    if ((OBJECT[v] || LIST[v]) && strip(v, path "\t" KEY[id, i])) return 1
  }
  return 0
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
# How many entries of a list are ours, or are this one of ours.
function entries(list, name,  i, s, n) { n = 0; for (i = 1; i <= COUNT[list]; i++) { s = is_us(source(MEMBER[list, i])); if (s != "" && (name == "" || s == name)) n++ } return n }
# An entry of ours as the last one of a list, written like the one before it.
function enter(list, name,  last, before) {
  if (!LIST[list]) no()
  name = "\"" name "\""
  if (!COUNT[list]) { T = substr(T, 1, FROM[list]) name substr(T, TO[list] - 1); return }
  last = MEMBER[list, COUNT[list]]
  before = COUNT[list] > 1 ? substr(T, TO[MEMBER[list, COUNT[list] - 1]], FROM[last] - TO[MEMBER[list, COUNT[list] - 1]]) : "," substr(T, FROM[list] + 1, FROM[last] - FROM[list] - 1)
  if (COUNT[list] == 1 && before == ",") before = ", "
  T = substr(T, 1, TO[last] - 1) before name substr(T, TO[last])
}
{ TEXT = TEXT (NR > 1 ? "\n" : "") $0 }
END {
  TEXT = substr(TEXT, 1, length(TEXT) - 1) # an x, so that a last line without an end can be told from one with
  if (substr(TEXT, 1, 3) == "\357\273\277") TEXT = substr(TEXT, 4)
  old = TEXT ~ /[^ \t\r\n]/ ? TEXT : "{}\n"
  if (DO == "facts") { T = old; facts(); exit 0 }
  if (DO == "rename") {
    T = old; top = object(T); FIRST = plain(member(top, "defaultProvider"))
    while (MODELS != "" && (getline line < MODELS) > 0) {
      n = split(line, part, "\t")
      for (i = 6; i <= n; i++) if (part[1] !~ /["\\]/) { WAS[++was] = part[i]; NOW[part[i]] = part[1] }
    }
    n = split(ENVIRON["SWAP"], part, " ")
    for (i = 1; i <= n; i++) SWAP[substr(part[i], 1, index(part[i], "=") - 1)] = substr(part[i], index(part[i], "=") + 1)
    rename(top, "")
    if (!EDITS) exit 3
    if (EDITS > MODELS_MOVED + SWAPPED) print "new name\tnew name: " OLD " → " ID >SAID
    for (i = 1; i <= was; i++) if (WAS[i] in MOVED) print "names\tmodel renamed: " WAS[i] " → " NOW[WAS[i]] >SAID
    close(SAID)
    if (LOOSE) no()
    for (i = 1; i <= EDITS; i++) { out = out substr(T, i > 1 ? EDIT_TO[i - 1] : 1, EDIT[i] - (i > 1 ? EDIT_TO[i - 1] : 1)) EDIT_NEW[i] }
    ORS = ""; print out substr(T, EDIT_TO[EDITS]); exit 0
  }
  LINE = index(old, "\r\n") ? "\r\n" : "\n"
  # As far as its first line inside is from the edge; two spaces when it is all on one line.
  TAB = match(old, /^[ \t\r\n]*[{][ \t\r\n]*\n[ \t]+"/) ? substr(old, 1, RLENGTH - 1) : "  "
  while (index(TAB, "\n")) TAB = substr(TAB, index(TAB, "\n") + 1)
  if (DO == "what" || DO == "strip") {
    T = old; top = object(T); FIRST = plain(member(top, "defaultProvider")) == ID; SEVERAL = entries(member(top, "packages")) > 1
    if (DO == "what") { strip(top, ""); exit FOUND ? 0 : 3 }
    while (strip(top, "")) top = object(T)
    if (!FOUND) exit 3
    ORS = ""; print T; exit 0
  }
  while ((getline line < ADD) > 0) add = add line "\n"
  top = object(add)
  for (i = 1; i <= COUNT[top]; i++) {
    at = MEMBER[top, i]
    if (KEY[top, i] == "$schema") continue
    if (LIST[at]) { while (packages < COUNT[at]) { packages++; PACKAGE[packages] = plain(MEMBER[at, packages]) } LISTED = as_here(substr(add, FROM[at], TO[at] - FROM[at])); continue }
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
  for (p = 1; p <= packages; p++) {
    at = member(object(T), "packages")
    if (entries(at, PACKAGE[p])) continue
    if (LOOSE) no()
    if (at) enter(at, PACKAGE[p])
    else { PATH[1] = "packages"; put(1, LISTED) }
  }
  if (LOOSE) exit 3
  if (T == TEXT) exit 3
  ORS = ""; print T
}
'
# Of a file: what to put in, LOOSE, what to do, the name to do it with, and "plugin" for only our packages, "rest" for all but those.
json() { { cat "$1" && printf x; } 2>/dev/null | PI_AT=$PI_DIR OURS=$OURS SWAP=$SWAP LC_ALL=C awk -v ADD="$2" -v ID="${5:-$ID}" -v OLD="$OLD" -v MODELS="$MODELS" -v SAID="$TMP/said" -v LOOSE="$3" -v DO="$4" -v ONLY="$6" "$JSON" 2>/dev/null; }
merge() {
  json "$1" "$2" >"$3"
  case $? in 4) json "$1" "$2" 1 ;; *) return $? ;; esac
}
# Gives a file of an agent the names of now; LOOSE as above. What is new goes to the file said.
rename() {
  local OLD=${MOVE[$2]:+$OLD_ID} MODELS=${NAMED[$2]}
  : >"$TMP/said"
  json "$1" '' "$3" rename
}
# Of the part with our name, or with another.
facts() { [ ! -f "$1" ] || json "$1" '' 1 facts "$2"; }
key_fact() { if [ -f "$1" ] && [ -r "$1" ]; then printf 'key\t%s\n' "$(tr -d '[:space:]' <"$1")"; fi; }

# What is different between the facts of a file before and after, a line each: what sort of change, a tab, the change in words.
# Nothing when none of it was ours before. The first list has the models now, with their names and other ids.
# shellcheck disable=SC2016
CHANGES='
function number(n,  s) { while (length(n) > 3) { s = "," substr(n, length(n) - 2) s; n = substr(n, 1, length(n) - 3) } return n s }
function site(s) { sub(/\/v1$/, "", s); return s }
function now(s) { return s in NOW ? NOW[s] : s }
function named(s) { if (index(s, ID "/") == 1) { s = substr(s, length(ID) + 2); if (s in TITLE) s = TITLE[s] } return s }
function change(sort, text) { print sort "\t" text; some = 1 }
FILENAME == ARGV[1] { TITLE[$1] = $2; for (i = 6; i <= NF; i++) NOW[$i] = $1; next }
{ w = FILENAME == ARGV[2] ? "old" : "new" }
$1 == "default" && index($2, ID "/") == 1 { $2 = ID "/" now(substr($2, length(ID) + 2)) }
$1 != "model" { F[w, $1] = $2; next }
w == "old" && $2 in NOW { WAS[NOW[$2]] = $2; $2 = NOW[$2] }
{ N[w]++; IDS[w, N[w]] = $2; PRICES[w, $2] = $8 "\t" $9 "\t" $10; NAME[w, $2] = $3; CONTEXT[w, $2] = $4; ANSWER[w, $2] = $5; TAKES[w, $2] = $6; LEVELS[w, $2] = $7 }
END {
  if (F["old", "address"] == "" && F["new", "address"] != "") exit
  if (F["old", "key"] == "" && F["new", "key"] != "") exit
  if (F["new", "key"] != F["old", "key"]) change("new key", "new key, ending in " substr(F["new", "key"], length(F["new", "key"]) - 3))
  if (F["new", "address"] != F["old", "address"]) change("new address", "new address: " site(F["new", "address"]))
  for (i = 1; i <= N["new"]; i++) {
    m = IDS["new", i]; name = NAME["new", m]; of = N["new"] > 1 ? name ": " : ""
    if (!(("old", m) in NAME)) { change("models", "model added: " name ", " number(CONTEXT["new", m]) " tokens of context"); continue }
    if (m in WAS) change("names", "model renamed: " WAS[m] " → " m)
    else if (NAME["old", m] != name) change("names", "model renamed: " NAME["old", m] " → " name)
    if (CONTEXT["old", m] != CONTEXT["new", m]) change("context", of "context " number(CONTEXT["old", m]) " → " number(CONTEXT["new", m]))
    if (ANSWER["old", m] != ANSWER["new", m]) change("longest answer", of "longest answer " number(ANSWER["old", m]) " → " number(ANSWER["new", m]))
    if (TAKES["old", m] != TAKES["new", m]) change("pictures", of (TAKES["new", m] == "pictures" ? "reads pictures now" : "no longer reads pictures"))
    if (LEVELS["old", m] != LEVELS["new", m]) change("thinking levels", of "thinking levels: " LEVELS["new", m])
    if (PRICES["old", m] != PRICES["new", m]) { split(PRICES["new", m], p, "\t"); change("prices", of (p[1] + p[2] + p[3] ? "prices for a million tokens: $" p[1] " in, $" p[2] " cached, $" p[3] " out" : "no prices any more")) }
  }
  if (N["new"]) for (i = 1; i <= N["old"]; i++) if (!(("new", IDS["old", i]) in NAME)) change("models", "model removed: " NAME["old", IDS["old", i]])
  if (F["new", "default"] != "" && F["new", "default"] != F["old", "default"]) change("first model", "first model " (F["old", "default"] == "" ? "" : named(F["old", "default"]) " → ") named(F["new", "default"]))
  if (!some && F["new", "address"] != "") change("other settings", "other settings of the models")
}
'

# Works out what a file will be, without touching it: the file, what is put in, what that is, the agent, and "secret" if it's
# the key. Its state: new, change, same, or why it has to be done by hand. What changes goes to the file did0, did1, …
plan() {
  local file=$1 add=$2 real=$1 i=${#FILES[@]} n=0 about=$3 link up state from renamed='' dropped=''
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
    rename "$real" "$4" >"$TMP/renamed$i"
    case $? in
      0) renamed=1 from=$TMP/renamed$i ;;
      4) rename "$real" "$4" 1 >/dev/null; [ ! -s "$TMP/said" ] || renamed=hand ;;
    esac
    if [ "${#GO[@]}" -gt 0 ] && [ "$file" = "$PI_DIR/settings.json" ]; then
      OURS="${GO[*]}" json "$from" '' '' strip '' plugin >"$TMP/dropped$i"
      case $? in 0) dropped=1 from=$TMP/dropped$i ;; 4) dropped=hand ;; esac
    fi
    merge "$from" "$add" "$TMP/new$i"
    n=$?
    # Something to take out by hand, and nothing to add.
    [ "$n$renamed$dropped" != 3hand ] || [ -n "$renamed" ] || echo '{}' >"$add"
    case $n$renamed$dropped in
      0 | 01 | 011) state=change ;;
      3) state=same ;;
      31 | 311) cp "$from" "$TMP/new$i" && state=change ;;
      4* | *hand) state="has comments or isn't plain JSON" ;;
      *) state="couldn't be read" ;;
    esac
  fi
  if [ "$state" = change ] && { [ ! -w "$up" ] || [ ! -w "$real" ]; }; then state="can't be written to"; fi
  : >"$TMP/did$i"
  if [ "$state" != same ] && [ "$state" != new ] && [ -n "${HAD[$4]}" ]; then
    if [ "$add" = "$TMP/key" ]; then key_fact "$real" >"$TMP/before"; key_fact "$add" >"$TMP/after"
    else
      facts "$from" "$([ "$renamed" != hand ] || ! grep -q '^new name' "$TMP/said" || echo "$OLD_ID")" >"$TMP/before"
      facts "$add" >"$TMP/after"
    fi
    { [ -z "$renamed" ] || cat "$TMP/said"; awk -F '\t' -v ID="$ID" "$CHANGES" "$TMP/models" "$TMP/before" "$TMP/after"; } | awk '!($0 in SEEN) { SEEN[$0]; print }' >"$TMP/did$i"
    [ ! -s "$TMP/did$i" ] || about=$(cut -f 1 "$TMP/did$i" | awk '!(($0) in SEEN) { SEEN[$0]; ALL = ALL (ALL == "" ? "" : ", ") $0 } END { print ALL }')
  fi
  FILES[i]=$file REALS[i]=$real ADDS[i]=$add STATES[i]=${state:-"couldn't be prepared"} ABOUT[i]=$about OF[i]=$4 SECRET[i]=''
  [ "$5" != secret ] || SECRET[i]=1
  RENAME[i]=$renamed
}
planned() { case ${STATES[${#STATES[@]} - 1]} in new | change | same) ;; *) return 1 ;; esac; }
# Something else to do, in the same list: what, its state, what it is, the agent, and what changes.
also() {
  local i=${#FILES[@]}
  FILES[i]=$1 REALS[i]=$1 ADDS[i]='' STATES[i]=$2 ABOUT[i]=$3 OF[i]=$4 SECRET[i]='' RENAME[i]=''
  if [ -n "$5" ]; then printf '%s\t%s\n' "$3" "$5" >"$TMP/did$i"; else : >"$TMP/did$i"; fi
}

# Settings from the server, into a file.
settings() {
  ask_server "$@"
  [ "$STATUS" = 200 ] && return
  cp "$2" "$TMP/answer" 2>/dev/null
  if [ "$STATUS" = 000 ]; then give_up "Can't reach $ADDRESS any more. Nothing was changed."; fi
  give_up "$(reason)"
}

sha_of() {
  local tool
  for tool in 'sha256sum' 'shasum -a 256' 'openssl dgst -sha256 -r'; do
    command -v "${tool%% *}" >/dev/null || continue
    $tool "$1" | cut -c 1-64
    return
  done
}
# The first file of a package of ours that isn't in its folder as it should be; nothing when all are.
differs() {
  local file
  while IFS= read -r file; do
    case $file in "$1"/*) cmp -s "$TMP/files/$file" "$PI_DIR/$file" || { printf '%s' "${file#*/}"; return; } ;; esac
  done <"$TMP/list"
}
# Our packages for pi: gets them, checks them, and works out what there is to do with their folders. PUT: those that are written.
# GO: those that go, with their entries. SWAP: whose entries get the name of now. FORMER: those from before 1.25.0 whose folders go
# after that, "old=new", or "old=" for one that has no place any more.
prepare_packages() {
  local file name i now=$HIC_VERSION web='' text new
  mkdir -p "$TMP/files/hic-core"
  if [ -n "$FOLLOW" ]; then
    curl -fsS -m 30 -o "$TMP/package" "$ADDRESS/connect-pi.txt" 2>/dev/null || give_up "Can't get the package for pi from $ADDRESS. Nothing was changed. Try again."
    [ "$(sha_of "$TMP/package")" = "$HIC_SHA" ] || give_up "The package for pi didn't arrive as it should be. Nothing was changed. Run the command again."
    # A file begins after a line with its name, and goes on until the next such line.
    awk '/^=====> /{ print $2 }' "$TMP/package" >"$TMP/list"
    while IFS= read -r file; do [ -d "$TMP/files/${file%/*}" ] || mkdir -p "$TMP/files/${file%/*}"; done <"$TMP/list"
    LC_ALL=C awk -v TO="$TMP/files/" '/^=====> /{ if (f) close(f); f = TO $2; printf "" > f; next } f { print > f }' "$TMP/package" || give_up "Can't write to $TMP. Is the disk full? Nothing was changed."
  else : >"$TMP/list"; fi
  if [ -n "$WEB" ]; then web=yes; elif [ -n "$WEB_ASKED" ]; then web=$WEB_ASKED; elif [ -n "$WEB_OFFERED" ]; then web=no; fi
  printf '{\n  "provider": "%s",\n  "address": "%s"%s\n}\n' "$ID" "$ADDRESS" "${web:+,
  \"web\": \"$web\"}" >"$TMP/files/hic-core/hic.json"
  echo hic-core/hic.json >>"$TMP/list"

  if [ -n "$HIC_LINK" ] || { [ -n "$HIC_OTHER" ] && [ -z "$FOLLOW" ]; }; then return; fi
  # The last one is hic.json.
  file=$(differs hic-core)
  if [ -n "$HIC" ] && [ -z "$FOLLOW" ] && [ "$HIC_AT" = hic-core ]; then GO+=(hic-core)
  elif [ -z "$file" ]; then also "$HIC_DIR" same '' 0
  elif [ -z "$FOLLOW" ] || { [ -n "$HIC" ] && [ "$file" = hic.json ]; }; then also "$HIC_DIR/hic.json" answers 'your answers, for next time' 0
  else
    PUT+=(hic-core)
    if [ -z "$HIC" ]; then also "$HIC_DIR" package "hic-core $now" 0 "followed from $PRODUCT with /remote-control, by the package hic-core $now"
    elif [ "$HIC" = "$now" ]; then also "$HIC_DIR" package "hic-core $now" 0 "hic-core $now as it should be"
    elif [ "$HIC_AT" = hic ]; then also "$HIC_DIR" package "hic-core $now" 0 "hic $HIC → hic-core $now"
    else also "$HIC_DIR" package "hic-core $HIC → $now" 0 "hic-core $HIC → $now"; fi
  fi
  for i in "${!EXTRAS[@]}"; do
    name=${EXTRAS[i]} text=''
    case ${IS[i]} in other | link) continue ;; esac
    if [ "${EXTRA[i]}" = 1 ]; then
      if [ -n "$HIC_WHOLE" ]; then text='hic is in parts now, each in a folder of its own'
      elif [ "${IN[i]}" = 0 ]; then text="extra added: ${EXTRA_NAMES[i]}"
      elif [ -z "$(differs "$name")" ]; then continue
      elif [ "$HIC" = "$now" ]; then text="$name $now as it should be"; fi
      PUT+=("$name")
      also "$PI_DIR/$name" package "$name $now" 0 "$text"
    # What pi doesn't have any more, but is still there, only goes when it was asked for.
    elif { [ "${IS[i]}" = ours ] || has_entry "$name"; } && { [ "$WHAT" != update ] || [ -z "$HIC" ]; }; then GO+=("$name"); fi
  done
  for name in $OLDS; do
    new=''
    if [ "$name" = hic ]; then [ -z "$FOLLOW" ] || new=hic-core
    else for i in "${!EXTRAS[@]}"; do [ "${WERE[i]}${EXTRA[i]}" != "${name}1" ] || [ "${IS[i]}" = other ] || new=${EXTRAS[i]}; done; fi
    if has_entry "$name"; then if [ -n "$new" ] && ! has_entry "$new"; then SWAP="$SWAP $name=$new"; else GO+=("$name"); fi; fi
    ! former_there "$name" || FORMER+=("$name=$new")
  done
}
# Whether there is more of a package from before 1.25.0 than what stays of it, see drop_former.
former_there() {
  [ -d "$PI_DIR/$1" ] || return 1
  [ "$1" != hic ] || [ -z "$FOLLOW" ] || [ -e "$HIC_OLD/src/index.ts" ] || { [ -e "$HIC_OLD/hic.json" ] && [ ! -e "$HIC_OLD/package.json" ]; }
}

prepare() {
  local row add about name i old
  PUT=() GO=() SWAP='' FORMER=()
  if [ "${PICKED[0]}" = 1 ]; then
    row=${BEGIN[0]} name=''
    printf '{\n  "%s": {\n    "type": "api_key",\n    "key": "%s"\n  }\n}\n' "$ID" "$KEY" >"$TMP/pi-key"
    settings /v1/setup/pi "$TMP/pi" -d provider=host
    plan "$PI_DIR/models.json" "$TMP/pi" "$(models)" 0
    planned || MOVE[0]='' NAMED[0]='' # what still has the old names there needs its key and its first model
    plan "$PI_DIR/auth.json" "$TMP/pi-key" 'your key' 0 secret
    prepare_packages
    add='' about=''
    if [ -n "$row" ]; then
      settings /v1/setup/pi/default "$TMP/first" -d provider=host --data-urlencode "default=${MODEL_IDS[row]}"
      about='first model' add=$(sed '1d;$d' "$TMP/first")
    fi
    if [ -n "$FOLLOW" ]; then
      name='"hic-core"'
      for i in "${!EXTRAS[@]}"; do [ "${EXTRA[i]}" != 1 ] || name="$name,
    \"${EXTRAS[i]}\""; done
      add="${add:+$add,
}  \"packages\": [
    $name
  ]"
    fi
    case ${GO[*]}$name in '') ;; '"hic-core"') about="${about:+$about, }the package hic-core" ;; *) about="${about:+$about, }the packages" ;; esac
    printf '{\n%s\n}\n' "$add" >"$TMP/pi-settings"
    [ -n "$add" ] || echo '{}' >"$TMP/pi-settings"
    if [ -n "$add" ] || [ -f "$PI_DIR/settings.json" ]; then
      plan "$PI_DIR/settings.json" "$TMP/pi-settings" "$about" 0
      # Without anything to put in, it was only looked at.
      if [ -z "$add${GO[*]}" ] && { [ "${STATES[${#STATES[@]} - 1]}" = same ] || [ -z "${RENAME[${#RENAME[@]} - 1]}" ]; }; then STATES[${#STATES[@]} - 1]=same; fi
    fi
    # Now that pi doesn't look for them any more.
    for name in "${GO[@]}"; do
      case " $OLDS " in *" $name "*) continue ;; esac
      about="not followed from $PRODUCT any more"
      for i in "${!EXTRAS[@]}"; do [ "${EXTRAS[i]}" != "$name" ] || about="extra removed: ${EXTRA_NAMES[i]}"; done
      also "$PI_DIR/$name" drop removed 0 "$about"
    done
    # Those from before stay as long as it may still look for them: whoever has to change the settings by hand still has them then.
    if [ "${FILES[${#FILES[@]} - 1]}" = "$PI_DIR/settings.json" ] && ! planned; then FORMER=(); fi
    for name in "${FORMER[@]}"; do
      old=${name%%=*} new=${name#*=} about=''
      if [ -z "$new" ] && has_entry "$old"; then
        about="not followed from $PRODUCT any more"
        for i in "${!EXTRAS[@]}"; do [ "${WERE[i]}" != "$old" ] || about="extra removed: ${EXTRA_NAMES[i]}"; done
      fi
      also "$PI_DIR/$old" "$([ -n "$new" ] && echo former || echo drop)" "${new:+now }${new:-removed}" 0 "$about"
    done
  fi
  if [ "${PICKED[1]}" = 1 ]; then
    row=${BEGIN[1]}
    printf '%s' "$KEY" >"$TMP/key"
    if [ -n "$row" ]; then settings /v1/setup/opencode "$TMP/opencode" -d provider=host --data-urlencode "default=${MODEL_IDS[row]}"; else settings /v1/setup/opencode "$TMP/opencode" -d provider=host; fi
    plan "$OPENCODE_KEYS/$ID.key" "$TMP/key" 'your key' 1 secret
    plan "$OPENCODE_FILE" "$TMP/opencode" "$(models)$([ -z "$row" ] || printf ', first model')" 1
    # Last, when nothing needs it any more.
    if planned && [ -n "${MOVE[1]}" ] && [ -f "$OPENCODE_KEYS/$OLD_ID.key" ]; then also "$OPENCODE_KEYS/$OLD_ID.key" remove 'removed, it has the new name now' 1; fi
  fi
}

# Text into a file: made whole beside its place, then in one step. With the rights the old one had, or for a key only the user's.
put_file() {
  local to=$1 from=$2 beside=$1.$ID-$$
  mkdir -p "$(dirname "$to")" && { [ ! -e "$to" ] || cp -p "$to" "$beside"; } &&
    { [ -z "$3" ] || { : >>"$beside" && chmod 600 "$beside"; }; } && cat "$from" >"$beside" && mv -f "$beside" "$to" && return
  rm -f "$beside"
  return 1
}
# The folders in PUT, all of them or none: each whole beside its place, then one after the other into it. What else is in a folder
# stays in it. The old ones stay beside until all is written. STUCK: the one that couldn't be.
put_packages() {
  local name at
  for name in "${PUT[@]}"; do
    at=$PI_DIR/$name.new-$$ STUCK=$PI_DIR/$name
    { [ ! -d "$PI_DIR/$name" ] || cp -Rp "$PI_DIR/$name" "$at"; } && mkdir -p "$at" && take_ours "$at" && cp -R "$TMP/files/$name/." "$at" || { undo_packages; return 1; }
  done
  for name in "${PUT[@]}"; do
    at=$PI_DIR/$name STUCK=$PI_DIR/$name MOVED+=("$name")
    { [ ! -d "$at" ] || mv "$at" "$at.old-$$"; } && mv "$at.new-$$" "$at" || { undo_packages; return 1; }
  done
  STUCK=''
}
# All of them as they were.
undo_packages() {
  local name at
  for name in "${MOVED[@]}"; do
    at=$PI_DIR/$name
    # Without one beside it, the one in its place is the new one.
    [ -d "$at.new-$$" ] || rm -rf "${PI_DIR:?}/${name:?}"
    [ ! -d "$at.old-$$" ] || mv "$at.old-$$" "$at"
  done
  for name in "${PUT[@]}"; do rm -rf "${PI_DIR:?}/${name:?}.new-$$"; done
  MOVED=()
}
forget_old_packages() { local name; for name in "${MOVED[@]}"; do rm -rf "${PI_DIR:?}/${name:?}.old-$$"; done; }
# Takes what is ours out of a folder, by its name. Where a link leads is somebody else's.
# shellcheck disable=SC2086
take_ours() {
  (
    cd "$1" || exit 1
    outer=''
    for folder in $HIC_FOLDERS; do outer="$folder $outer"; done
    for folder in $outer; do [ ! -L "$folder" ] || rm -f "$folder" || exit 1; done
    rm -f $HIC_FILES || exit 1
    rmdir $HIC_FOLDERS 2>/dev/null
    exit 0
  )
}
# Takes out a folder of ours, but nothing in it that isn't.
drop_package() {
  [ ! -L "$1" ] || { rm -f "$1"; return; }
  [ -d "$1" ] || return 0
  take_ours "$1" && rm -f "$1/hic.json" "$1/state.json" || return 1
  rmdir "$1" 2>/dev/null
  return 0
}
# Takes out one from before 1.25.0. Of hic stays state.json, where the package of now has it too, and what a pi that is still open with
# the old one looks for: without it, that pi would think it was removed. pi doesn't load it, and hic-core takes it out later.
drop_former() {
  local HIC_FILES=" $HIC_FILES " version
  if [ "$1" != "$HIC_OLD" ]; then drop_package "$1"; return; fi
  if [ ! -e "$1/package.json" ]; then take_ours "$1" && rm -f "$1/hic.json"; rmdir "$1" 2>/dev/null; return 0; fi
  version=$(facts "$1/package.json" | fact version -)
  printf '{\n  "name": "hic",\n  "version": "%s",\n  "private": true,\n  "description": "Only for a pi that is still open since before hic-core took its place."\n}\n' "$version" >"$TMP/former"
  HIC_FILES=${HIC_FILES/ package.json / }
  take_ours "$1" && put_file "$1/package.json" "$TMP/former"
}

write_files() {
  local i real backup
  STAMP=$(date +%Y%m%d-%H%M%S) KEPT='' MOVED=() STUCK=''
  trap '' INT TERM HUP # from here it's a moment, and all or nothing is better
  : >"$TMP/did"
  for ((i = 0; i < ${#FILES[@]}; i++)); do
    real=${REALS[i]}
    case ${STATES[i]} in
      new) put_file "$real" "$TMP/new$i" "${SECRET[i]}" || write_failed "$i" ;;
      change)
        backup=${FILES[i]}.backup-$STAMP
        cp -p "$real" "$backup" || { rm -f "$backup"; write_failed "$i"; }
        put_file "$real" "$TMP/new$i" "${SECRET[i]}" || { rm -f "$backup"; write_failed "$i"; }
        KEPT=1
        ;;
      package) [ "${#MOVED[@]}" -gt 0 ] || put_packages || write_failed "$i" ;; # the first of them is for all
      answers) put_file "$real" "$TMP/files/hic-core/hic.json" || write_failed "$i" ;;
      former) drop_former "$real" || write_failed "$i" ;;
      drop) drop_package "$real" && { [ "$real" != "$HIC_DIR" ] || put_file "$real/hic.json" "$TMP/files/hic-core/hic.json"; } || write_failed "$i" ;;
      remove) rm -f "$real" || write_failed "$i" ;;
      same) continue ;;
      *) BY_HAND+=("$i"); continue ;;
    esac
    WRITTEN+=("$i")
    sed "s/^/${OF[i]}	/" "$TMP/did$i" >>"$TMP/did"
  done
  forget_old_packages
  trap stop INT TERM HUP
}
write_failed() {
  local i written=()
  case ${STATES[$1]}${OF[$1]} in
    # Without their entries in settings.json, the new packages would be less than the old one was.
    new0 | change0)
      undo_packages
      for i in "${WRITTEN[@]}"; do [ "${STATES[i]}" = package ] || written+=("$i"); done
      WRITTEN=("${written[@]}")
      ;;
    *) forget_old_packages ;;
  esac
  show_written
  give_up "Couldn't write $(short "${STUCK:-${FILES[$1]}}"). Is the disk full?$([ "${#WRITTEN[@]}" = 0 ] || printf ' What is listed above was written.')"
}
show_written() {
  local i
  [ "${#WRITTEN[@]}" -gt 0 ] || return
  LEFT=() RIGHT=()
  for i in "${WRITTEN[@]}"; do LEFT+=("$(short "${FILES[i]}")") RIGHT+=("${ABOUT[i]}"); done
  title Written
  columns 4 ✓
  [ -z "$KEPT" ] || hint "What was there before is beside each, as .backup-$STAMP" 4
}

# ---- the end ----

# In a few lines what is different from before. What is true of one agent only, where both were set up, says which.
summary() {
  local both='' line
  [ -n "$NAMES" ] || return
  if [ "${#WRITTEN[@]}${#BY_HAND[@]}${WEB:+web}" = 00 ]; then printf '\n'; good 'Everything is up to date. Nothing was written.'; return; fi
  [ -s "$TMP/did" ] || return
  title 'What changed'
  [ "${PICKED[0]}${PICKED[1]}" != 11 ] || both=1
  awk -F '\t' -v BOTH="$both" '
    { if (!($3 in IN)) LINE[++n] = $3; IN[$3] = IN[$3] $1 }
    END { for (i = 1; i <= n; i++) { of = IN[LINE[i]]; print (BOTH && of !~ /0.*1/ ? (of ~ /0/ ? "pi: " : "opencode: ") : "") LINE[i] } }
  ' "$TMP/did" >"$TMP/lines"
  while IFS= read -r line; do item "$line"; done <"$TMP/lines"
}

# What has to be done by hand, with what to put in.
by_hand() {
  local i add
  for i in "${BY_HAND[@]}"; do
    printf '\n'
    bad "$(short "${FILES[i]}") ${STATES[i]}, so it was left as it is"
    while IFS=$'\t' read -r _ add; do say '' "$add" 4; done <"$TMP/did$i"
    [ "${#GO[@]}" = 0 ] || [ "${FILES[i]}" != "$PI_DIR/settings.json" ] || say '' "Take out of packages there: ${GO[*]}" 4
    [ -z "${RENAME[i]}" ] || say '' 'Put the new names in the place of the old ones there, wherever they are, and take out what is there twice.' 4
    add=$(cat "${ADDS[i]}")
    [ "$add" != '{}' ] || continue
    say '' 'Add this to it yourself, each part to the one of the same name if there is one:' 4
    printf '\n%s\n' "${add//"$KEY"/YOUR_KEY}" # the key stays off the screen here too
  done
}

# Somebody else's package, with pi's own command, after our files: that one writes to settings.json too.
install_web() {
  local at
  [ -n "$WEB" ] || return
  printf '\n'
  [ -z "$FANCY" ] || printf '  %sInstalling pi-web-access…%s' "$DIM" "$OFF"
  # Its dependencies as they were at a date, and without running anything of theirs while they're installed.
  if npm_config_before=$WEB_BEFORE npm_config_ignore_scripts=true pi install "npm:pi-web-access@$WEB_VERSION" </dev/null >"$TMP/log" 2>&1; then
    # Where it looks for its settings. Without any it would use every key it finds, and may be told to do more than reading.
    at=$PI_DIR
    if [ -z "$PI_CODING_AGENT_DIR" ] && [ -n "$XDG_CONFIG_HOME" ]; then at=$XDG_CONFIG_HOME/pi; fi
    if [ ! -e "$at/web-search.json" ] && [ -e "$HOME/.pi/web-search.json" ]; then at=$HOME/.pi; fi
    if [ ! -e "$at/web-search.json" ]; then
      cat >"$TMP/web" <<'JSON'
{
  "retrievalOnly": true,
  "allowBrowserCookies": false,
  "workflow": "none",
  "webSearch": { "allowedProviders": ["exa"] },
  "fetchRouting": { "providers": ["http"] },
  "pdf": { "provider": "unpdf" },
  "githubClone": { "enabled": false },
  "video": { "enabled": false },
  "youtube": { "enabled": false },
  "commands": { "google-account": { "enabled": false } }
}
JSON
      put_file "$at/web-search.json" "$TMP/web" || not_now "Couldn't write $(short "$at/web-search.json"), which keeps it to reading pages"
    fi
    [ -z "$FANCY" ] || printf '\r\033[K'
    good "pi-web-access $WEB_VERSION is installed"
    hint "Its settings: $(short "$at/web-search.json")" 4
  else
    [ -z "$FANCY" ] || printf '\r\033[K'
    not_now "pi-web-access couldn't be installed. All else is done"
    hint 'Try it later:' 4
    hint "pi install npm:pi-web-access@$WEB_VERSION" 4
  fi
}

# Whether an agent now begins with one of our models.
ours_first() { [ -n "${BEGIN[$1]}" ] || [ -n "$(row_of "${DEFAULTS[$1]}")" ]; }

finish() {
  local i pi_changed=''
  summary
  show_written
  install_web
  by_hand
  trap - INT
  for i in "${WRITTEN[@]}"; do [ "${OF[i]}" != 0 ] || pi_changed=1; done
  if [ "$WHAT" = update ]; then
    [ -z "$pi_changed$WEB" ] || { printf '\n'; hint "A pi that is open takes it over with /reload$([ -z "$FOLLOW" ] || [ -n "$HIC" ] || printf ', then /remote-control shows its session on %s' "$PRODUCT")"; }
    printf '\n'
    return
  fi
  if [ "${#BY_HAND[@]}" -gt 0 ]; then title 'After that, start with'; else title 'Start with'; fi
  LEFT=() RIGHT=()
  if [ "${PICKED[0]}" = 1 ]; then
    if ours_first 0; then LEFT+=(pi) RIGHT+=(''); else LEFT+=("pi --model $ID/${MODEL_IDS[BEST]}") RIGHT+=(''); fi
    if [ "${INSTALLED[0]}" != 1 ]; then RIGHT[0]='not installed here yet: https://pi.dev'; elif [ -n "$FOLLOW" ]; then RIGHT[0]="then /remote-control to follow it from $PRODUCT"; fi
  fi
  if [ "${PICKED[1]}" = 1 ]; then
    LEFT+=(opencode)
    if [ "${INSTALLED[1]}" != 1 ]; then RIGHT+=('not installed here yet: https://opencode.ai'); elif ours_first 1; then RIGHT+=(''); else RIGHT+=('then choose the model with /models'); fi
  fi
  columns 2
  printf '\n'
}

# ---- taking it out again ----

# What of ours is in a file, in words, for a name we have there; nothing if there is none.
ours_in() { [ ! -f "$1" ] || json "$1" '' 1 what "$2" "${HIC_OTHER:+rest}" | awk '!($0 in SEEN) { SEEN[$0]; ALL = ALL (ALL == "" ? "" : ", ") $0 } END { printf "%s", ALL }'; }

remove() {
  local file name what device i ids=("$ID") goes=() copies=() problems=() parts hand=() here='' folders=() bases=()
  [ -z "${MOVE[0]}${MOVE[1]}" ] || ids+=("$OLD_ID")
  LEFT=() RIGHT=()
  for file in "$PI_DIR/settings.json" "$PI_DIR/models.json" "$PI_DIR/auth.json" "$OPENCODE_FILE"; do
    if [ "$file" = "$OPENCODE_FILE" ] && [ -z "$HIC_OTHER" ]; then
      for name in hic-core hic; do
        case $(how_is "$name") in ours | link) ;; *) continue ;; esac
        here=1 bases+=("$name") LEFT+=("$(short "$PI_DIR/$name")")
        if [ -e "$PI_DIR/$name/src/index.ts" ]; then RIGHT+=('the package'); elif [ -e "$PI_DIR/$name/state.json" ]; then RIGHT+=('what it keeps'); else RIGHT+=('your answers'); fi
      done
      for name in "${EXTRAS[@]}" ${WERE[@]}; do case $(how_is "$name") in ours | link) folders+=("$name") ;; esac; done
      i=${#folders[@]}
      [ "$i" = 0 ] || { here=1 LEFT+=("$i $([ "$i" = 1 ] && echo folder || echo folders) in $(short "$PI_DIR")") RIGHT+=("$([ "$i" = 1 ] && echo "its extra, ${folders[0]}" || echo 'its extras, hic-*')"); }
    fi
    parts=''
    for name in "${ids[@]}"; do what=$(ours_in "$file" "$name"); case ", $parts, " in *", $what, "*) ;; *) parts=${parts:+$parts, }$what ;; esac; done
    parts=${parts%, }
    [ -n "$parts" ] || continue
    goes+=("$file") LEFT+=("$(short "$file")")
    json "$file" '' '' what >/dev/null
    if [ $? != 4 ] && [ -w "$file" ] && [ -w "$(dirname "$file")" ]; then RIGHT+=("$parts"); hand+=(''); else RIGHT+=("$parts, by hand"); hand+=("$parts"); fi
  done
  for name in "${ids[@]}"; do
    file=$OPENCODE_KEYS/$name.key
    [ ! -f "$file" ] || { copies+=("$file") LEFT+=("$(short "$file")") RIGHT+=('your key'); }
  done
  # Copies this script made that have a key of ours in them.
  i=${#copies[@]}
  for file in "$PI_DIR"/auth.json.backup-* "$OPENCODE_KEYS"/*.key.backup-*; do
    [ -f "$file" ] || continue
    for name in "${ids[@]}"; do
      case $file in *.key.backup-*) [ "${file##*/}" != "${file##*/"$name".key.backup-}" ] || continue ;; *) [ -n "$(facts "$file" "$name" | awk '$1 == "key"')" ] || continue ;; esac
      copies+=("$file")
      break
    done
  done
  i=$((${#copies[@]} - i))
  [ "$i" = 0 ] || { LEFT+=("$i older $([ "$i" = 1 ] && echo copy || echo copies)") RIGHT+=("of $([ "$i" = 1 ] && echo it || echo them) with a key, *.backup-*"); }

  if [ "${#LEFT[@]}" = 0 ]; then not_now "$PRODUCT isn't set up on this computer"; printf '\n'; return; fi
  what=()
  while IFS= read -r file; do what+=("= $file"); done < <(columns 2)
  block "Remove $PRODUCT from this computer" '' "${what[@]}" '= ' 'All else in these files stays, and so do your sessions.'
  LABELS=(Remove Cancel) NOTES=('' '') AT=0
  menu one
  if [ "$AT" = 1 ]; then not_now 'Nothing was changed'; printf '\n'; return; fi

  # The server forgets this computer, so that its gray rows go too. It works without.
  device=$([ -n "$HIC_OTHER" ] || facts "$HIC_OLD/state.json" | awk -F '\t' '$1 == "device" { print $2 }') KEY=${KEYS[0]}
  case $device in
    '' | *[!0-9A-Za-z-]*) ;;
    *) [ -z "$KEY" ] || printf 'header = "Authorization: Bearer %s"\n' "$KEY" | curl -s -K - -m 3 -X DELETE -o /dev/null "$ADDRESS/v1/remote/device?id=$device" 2>/dev/null ;;
  esac

  trap '' INT TERM HUP
  for ((i = 0; i < ${#goes[@]}; i++)); do
    file=${goes[i]}
    [ -z "${hand[i]}" ] || continue
    for name in "${ids[@]}"; do
      json "$file" '' '' strip "$name" "${HIC_OTHER:+rest}" >"$TMP/stripped"
      case $? in
        0) put_through "$file" "$TMP/stripped" || { problems+=("$(short "$file")"); break; } ;;
        3) ;;
        *) problems+=("$(short "$file")"); break ;;
      esac
    done
  done
  for file in "${copies[@]}"; do rm -f "$file" || problems+=("$(short "$file")"); done
  # The packages stay if something went wrong, so that this finds them again.
  if [ "${#problems[@]}" = 0 ] && [ -z "$HIC_OTHER" ]; then for name in "${folders[@]}" "${bases[@]}"; do drop_package "$PI_DIR/$name" || problems+=("$(short "$PI_DIR/$name")"); done; fi

  if [ "${#problems[@]}" -gt 0 ]; then bad "$PRODUCT is only partly removed"; say '' "Couldn't change ${problems[*]}. Try again." 4
  else good "$PRODUCT is removed from ${NAMES:-pi}"; fi
  for ((i = 0; i < ${#goes[@]}; i++)); do
    [ -z "${hand[i]}" ] || { bad "$(short "${goes[i]}") has comments or can't be written to, so it was left as it is"; say '' "Take out what is about $ID there: ${hand[i]}." 4; }
  done
  hint "Now delete the key in $PRODUCT, under Settings > API keys" 4
  [ -z "$here" ] || hint 'A pi that is open lets go of it with /reload' 4
  case $WEB_IS in '') ;; npm:* | git:*) hint 'pi-web-access stays. To remove it:' 4; hint "pi remove $WEB_IS" 4 ;; *) hint "pi-web-access stays: $(short "$WEB_IS")" 4 ;; esac
  printf '\n'
}
# Like put_file, but where a file is a link, what it points to is written.
put_through() {
  local real=$1 link n=0
  while [ -L "$real" ] && [ "$n" -lt 20 ]; do
    link=$(readlink "$real") n=$((n + 1))
    case $link in /*) real=$link ;; *) real=$(dirname "$real")/$link ;; esac
  done
  put_file "$real" "$2"
}

main "$@"
