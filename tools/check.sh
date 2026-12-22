#!/usr/bin/env bash
# Check an Aux Mic Enhance installation. Changes nothing, starts nothing, records nothing.
#
#   tools/check.sh        (the same as: ./install.sh --check, or aux-mic-enhance --check for the .deb package)
#
# Prints one line per check: ok, !! (works, but look at it) or xx (broken). Exit code 1 if anything is broken.
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
EXT_UUID="aux-mic-enhance@local"
bad=0
# this folder with the source, or the .deb package (then the programs are in /usr)?
if [ -d "$HERE/bin" ]; then PACKAGE=0; SETUP="./install.sh"; else PACKAGE=1; SETUP="aux-mic-enhance --setup"; fi
if [ -t 1 ]; then G=$'\033[1;32m'; Y=$'\033[1;33m'; R=$'\033[1;31m'; N=$'\033[0m'; else G=""; Y=""; R=""; N=""; fi
ok()   { printf '%s ok%s  %s\n' "$G" "$N" "$*"; }
warn() { printf '%s !!%s  %s\n' "$Y" "$N" "$*"; }
fail() { printf '%s xx%s  %s\n' "$R" "$N" "$*"; bad=1; }
head_() { printf '\n%s\n' "$*"; }

head_ "Sound system"
for c in pipewire wpctl pw-dump pw-record pw-link pw-metadata; do
  command -v "$c" >/dev/null || fail "$c not found (Debian/Ubuntu: pipewire-bin and wireplumber)"
done
if command -v pipewire >/dev/null; then
  ok "PipeWire $(pipewire --version 2>/dev/null | grep -oP 'libpipewire \K[0-9.]+' | head -1)"
fi
AEC=$(find /usr/lib* -path '*spa-0.2/aec/libspa-aec-webrtc.so' 2>/dev/null | head -1)
if [ -n "$AEC" ]; then ok "WebRTC module: $AEC"
else fail "PipeWire WebRTC module missing (Debian/Ubuntu: sudo apt install libspa-0.2-modules, Fedora: pipewire-libs-extra)"; fi
if command -v python3 >/dev/null && python3 -c 'import sys; sys.exit(sys.version_info < (3, 8))'; then
  ok "$(python3 --version)"
else fail "python3 3.8 or newer is needed"; fi
if systemctl --user show-environment >/dev/null 2>&1; then ok "systemd user services work"
else fail "systemctl --user does not work here (the on/off switch needs it)"; fi
command -v systemd-run >/dev/null || fail "systemd-run not found (voice typing's fast mode and the mic linger need it)"
command -v ss >/dev/null || warn "ss not found (package iproute2): voice typing can't tell if its port is taken"
command -v notify-send >/dev/null || warn "notify-send not found (package libnotify-bin): no pop-up messages"

head_ "Installed files"
same() {   # same <repo file> <installed file>
  if [ ! -e "$2" ]; then fail "not installed: $2  (run ./install.sh)"
  elif cmp -s "$1" "$2"; then ok "up to date: $2"
  else warn "differs from this folder: $2  (run ./install.sh to update)"; fi
}
if [ $PACKAGE = 1 ]; then
  for f in bin/aux-mic-toggle bin/aux-mic-jack bin/voice-type lib/systemd/user/aux-mic-enhanced.service lib/systemd/user/aux-mic-jack.service; do
    if [ -e "/usr/$f" ]; then ok "installed: /usr/$f"; else fail "missing: /usr/$f  (install Aux-Mic-Enhancer.deb again)"; fi
  done
  for f in bin/aux-mic-toggle bin/voice-type "share/gnome-shell/extensions/$EXT_UUID"; do
    [ -e "$HOME/.local/$f" ] && warn "an older copy in your home folder is used instead of the package: $HOME/.local/$f"
  done
else
same "$HERE/bin/aux-mic-toggle" "$HOME/.local/bin/aux-mic-toggle"
same "$HERE/bin/aux-mic-jack" "$HOME/.local/bin/aux-mic-jack"
same "$HERE/voice-type/voice-type" "$HOME/.local/bin/voice-type"
same "$HERE/systemd/aux-mic-enhanced.service" "$HOME/.config/systemd/user/aux-mic-enhanced.service"
same "$HERE/systemd/aux-mic-jack.service" "$HOME/.config/systemd/user/aux-mic-jack.service"
case ":$PATH:" in *":$HOME/.local/bin:"*) ok "$HOME/.local/bin is in your PATH" ;;
  *) warn "$HOME/.local/bin is not in your PATH: run the commands with the full path" ;; esac
fi
PWCONF="$HOME/.config/pipewire/aux-mic-enhanced.conf"
if [ -f "$PWCONF" ]; then
  MIC=$(grep -oP 'target\.object\s*=\s*"\Kalsa_input[^"]+' "$PWCONF" | head -1)
  if [ -z "$MIC" ]; then warn "no microphone named in $PWCONF"
  elif NODES=$(pw-dump 2>/dev/null) && grep -q "\"node.name\": \"$MIC\"" <<<"$NODES"; then ok "microphone: $MIC"
  else warn "the microphone in the config is not there right now: $MIC  (other machine? run $SETUP to pick one)"; fi
else
  fail "not installed: $PWCONF  (run $SETUP)"
fi

head_ "GNOME top-bar button"
if command -v gnome-shell >/dev/null; then
  VER=$(gnome-shell --version | grep -oP '\d+' | head -1)
  EXT="$HOME/.local/share/gnome-shell/extensions/$EXT_UUID"; META="$HERE/gnome-extension/$EXT_UUID/metadata.json"
  if [ $PACKAGE = 1 ]; then META="/usr/share/gnome-shell/extensions/$EXT_UUID/metadata.json"; fi
  if grep -q "\"$VER\"" "$META" 2>/dev/null; then ok "GNOME Shell $VER is supported"
  else warn "GNOME Shell $VER is not in the extension's list (add it to metadata.json and try)"; fi
  if [ $PACKAGE = 0 ]; then
    changed=0
    for f in "$HERE/gnome-extension/$EXT_UUID"/*; do
      same "$f" "$EXT/$(basename "$f")"
      cmp -s "$f" "$EXT/$(basename "$f")" || changed=1
    done
    if [ $changed = 1 ]; then warn "after updating the extension, log out and back in once"; fi
  fi
  if gsettings get org.gnome.shell enabled-extensions 2>/dev/null | grep -q "$EXT_UUID"; then ok "extension is enabled"
  else warn "extension is not enabled (run $SETUP, then log out and in)"; fi
  if [ -x "$HOME/.local/bin/screen-lens" ]; then ok "Screen Lens found: Page Down opens it"
  else ok "Screen Lens not installed: Page Down stays a normal key"; fi
else
  warn "no GNOME Shell: no top-bar button, Page Up voice typing needs it. Use aux-mic-toggle or the app menu"
fi

head_ "Voice typing (Page Up)"
VT_CONF="$HOME/.config/voice-type.conf"
get() {   # get KEY  -> value from the settings file, quotes removed, $HOME and ~ expanded
  local v
  v=$(grep -oP "^\s*$1\s*=\s*\K.*" "$VT_CONF" 2>/dev/null | tail -1 | sed -E "s/^[\"']//; s/[\"']\s*$//")
  v=${v//\$HOME/$HOME}; v=${v/#\~/$HOME}
  printf '%s' "$v"
}
if [ ! -f "$VT_CONF" ] && [ -s "$HOME/.config/voice-type-gemini.key" ]; then
  ok "voice typing uses Google Gemini (your key is saved); there is no Whisper on this computer"
elif [ ! -f "$VT_CONF" ]; then
  warn "no $VT_CONF: voice typing is not set up. Get whisper.cpp with tools/setup-whisper.sh, then $SETUP"
else
  W=$(get WHISPER_DIR); W=${W:-$HOME/whisper}
  DEV=$(get WHISPER_DEVICE); DEV=${DEV:-0}
  MODEL=$(get WHISPER_MODEL)
  [ -n "$MODEL" ] || MODEL=$(find "$W/models" -maxdepth 1 -name 'ggml-*.bin' 2>/dev/null | sort | head -1)
  if [ -x "$W/bin/whisper-cli" ]; then
    MISSING=$(LD_LIBRARY_PATH="$W/bin" ldd "$W/bin/whisper-cli" 2>/dev/null | grep 'not found' | awk '{print $1}' | tr '\n' ' ')
    if [ -n "$MISSING" ]; then fail "whisper-cli can't start, missing libraries: $MISSING"
    else ok "whisper-cli: $W/bin/whisper-cli"; fi
  else
    fail "whisper-cli not found in $W/bin (WHISPER_DIR in $VT_CONF). Get it with tools/setup-whisper.sh"
  fi
  if [ -n "$MODEL" ] && [ -f "$MODEL" ]; then ok "model: $MODEL ($(du -h "$MODEL" | cut -f1))"
  else fail "no Whisper model (ggml-*.bin) in $W/models"; fi
  if [ -x "$W/bin/whisper-server" ]; then
    ok "whisper-server found: fast mode (about 0.3 s per phrase)"
    GPUS=$(LD_LIBRARY_PATH="$W/bin" timeout 15 "$W/bin/whisper-server" --help 2>&1 | grep -oP 'ggml_vulkan: \K\d+ = [^|(]*' | sed 's/ *$//')
    if [ "$DEV" = cpu ]; then warn "WHISPER_DEVICE=cpu: works without a GPU, about 10x slower"
    elif [ -z "$GPUS" ]; then fail "whisper.cpp found no GPU. Set WHISPER_DEVICE=cpu in $VT_CONF and use a small model"
    elif grep -q "^$DEV = " <<<"$GPUS"; then ok "GPU $DEV: $(grep "^$DEV = " <<<"$GPUS" | sed 's/^[0-9]* = //')"
    else fail "WHISPER_DEVICE=$DEV is not a GPU of this computer, so Whisper would run on the slow CPU. Choose one of: $(tr '\n' ';' <<<"$GPUS")"; fi
  else
    warn "no whisper-server in $W/bin: voice typing works, but slower (about 1.6 s per phrase), and the GPU number can't be checked"
  fi
  if command -v nvidia-smi >/dev/null; then
    FREE=$(nvidia-smi --query-gpu=memory.free --format=csv,noheader,nounits 2>/dev/null | head -1)
    [ -n "$FREE" ] && { [ "$FREE" -ge 1000 ] && ok "NVIDIA GPU memory free: $FREE MiB" \
      || warn "NVIDIA GPU memory free: only $FREE MiB (large-v3-turbo needs about 900 MiB)"; }
  fi
  WORDS=$(get VOICE_WORDS_FILE); WORDS=${WORDS:-$HOME/.config/voice-type-words.txt}
  if [ -f "$WORDS" ]; then ok "your own words: $WORDS ($(grep -cvE '^\s*(#|$)' "$WORDS") words)"
  else ok "no words file yet ($WORDS): add names and technical terms there, one per line"; fi
fi

echo
if [ $bad = 0 ]; then echo "Nothing is broken."; else echo "Something is broken: see the xx lines above."; fi
exit $bad
