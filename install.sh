#!/usr/bin/env bash
# Install Aux Mic Enhance for the current user (no sudo needed).
#
#   ./install.sh                 pick the mic interactively (Enter = suggested one)
#   ./install.sh --mic <name>    use this PipeWire source node.name
#   ./install.sh --list          only list the microphones it can see
#   ./install.sh --eq            use the experimental voice-EQ version (config/experimental)
#   ./install.sh --whisper-dir D  folder with whisper.cpp (bin/whisper-cli + models/) for Page Up voice typing
#   ./install.sh --system        used by the .deb package: only your own settings (the programs are in /usr already)
#   ./install.sh --check         change nothing: report what is missing or out of date (tools/check.sh)
#
# Re-run it any time after you change files in this folder: it copies them again.
# No whisper.cpp yet? tools/setup-whisper.sh downloads and builds it (it asks first).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
CFG="$HOME/.config/pipewire"
UNIT_DIR="$HOME/.config/systemd/user"
BIN="$HOME/.local/bin"
APPS="$HOME/.local/share/applications"
EXT_UUID="aux-mic-enhance@local"
EXT_DIR="$HOME/.local/share/gnome-shell/extensions/$EXT_UUID"

say()  { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!! \033[0m %s\n' "$*"; }
die()  { printf '\033[1;31mxx \033[0m %s\n' "$*"; exit 1; }

MIC=""; LIST=0; SYSTEM=0; WHISPER_DIR="${WHISPER_DIR:-}"; TEMPLATE="$HERE/config/aux-mic-enhanced.conf.in"
while [ $# -gt 0 ]; do
  case "$1" in
    --mic) [ $# -ge 2 ] || die "--mic needs a name (see ./install.sh --list)"; MIC="$2"; shift 2 ;;
    --list) LIST=1; shift ;;
    --system) SYSTEM=1; shift ;;
    --whisper-dir) [ $# -ge 2 ] || die "--whisper-dir needs a folder"; WHISPER_DIR="$2"; shift 2 ;;
    --eq) TEMPLATE="$HERE/config/experimental/aux-mic-enhanced-eq.conf.in"; shift ;;
    --check) exec "$HERE/tools/check.sh" ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1"; exit 1 ;;
  esac
done

# ---- 1. requirements -------------------------------------------------------
command -v pipewire >/dev/null || die "PipeWire is not installed (this tool needs PipeWire)."
command -v wpctl    >/dev/null || die "wpctl (WirePlumber) not found."
command -v pw-dump  >/dev/null || die "pw-dump not found (package: pipewire-bin)."
command -v python3  >/dev/null || die "python3 is needed to read the device list."
AEC=$(find /usr/lib* -path '*spa-0.2/aec/libspa-aec-webrtc.so' 2>/dev/null | head -1 || true)
[ -n "$AEC" ] || die "PipeWire WebRTC module missing. Install it, e.g. Debian/Ubuntu: sudo apt install libspa-0.2-modules  (Fedora: pipewire-libs-extra)"
say "PipeWire $(pipewire --version | grep -oP 'libpipewire \K[0-9.]+' | head -1) with WebRTC found"

# ---- 2. choose the microphone ----------------------------------------------
# real hardware inputs only (not monitors, not our own virtual mics)
mapfile -t SOURCES < <(pw-dump | python3 -c '
import json, sys
for o in json.load(sys.stdin):
    p = (o.get("info") or {}).get("props") or {}
    if p.get("media.class") != "Audio/Source": continue
    n = p.get("node.name", "")
    if n.startswith("aux_mic") or ".monitor" in n: continue
    print(n + "\t" + p.get("node.description", n))
')
[ ${#SOURCES[@]} -gt 0 ] || die "No microphones found. Plug the mic in and try again."

if [ $LIST = 1 ] || [ -z "$MIC" ]; then
  # suggestion: an analog jack mic ("Mic", not the built-in digital array), else the first one
  SUGGEST=0
  for i in "${!SOURCES[@]}"; do
    case "${SOURCES[$i]}" in *Digital*|*dmic*|*DMIC*) ;; *[Mm]ic*) SUGGEST=$i; break ;; esac
  done
  echo "Microphones found:"
  for i in "${!SOURCES[@]}"; do
    mark=" "; [ "$i" = "$SUGGEST" ] && mark="*"
    printf '  %s %d) %s\n       %s\n' "$mark" $((i+1)) "${SOURCES[$i]#*$'\t'}" "${SOURCES[$i]%%$'\t'*}"
  done
  [ $LIST = 1 ] && exit 0
  if [ -t 0 ]; then
    read -rp "Which mic should be enhanced? [$((SUGGEST+1))]: " pick
    pick=${pick:-$((SUGGEST+1))}
    [[ "$pick" =~ ^[0-9]+$ ]] && [ "$pick" -ge 1 ] && [ "$pick" -le ${#SOURCES[@]} ] || die "Invalid choice."
    MIC="${SOURCES[$((pick-1))]%%$'\t'*}"
  else
    MIC="${SOURCES[$SUGGEST]%%$'\t'*}"
  fi
fi
say "Mic: $MIC"

# ---- 3. install files ------------------------------------------------------
# voice typing may be keeping the mic open for a moment after a dictation: that does not count as "on"
if systemctl --user is-active --quiet voice-type-mic-linger; then
  systemctl --user stop voice-type-mic-linger aux-mic-enhanced
fi
was_on=0; systemctl --user is-active --quiet aux-mic-enhanced && was_on=1 && systemctl --user stop aux-mic-enhanced
mkdir -p "$CFG"
sed "s|@MIC_SOURCE@|$MIC|g" "$TEMPLATE" > "$CFG/aux-mic-enhanced.conf"
if [ $SYSTEM = 0 ]; then
mkdir -p "$UNIT_DIR" "$BIN" "$APPS"
install -m 644 "$HERE/systemd/aux-mic-enhanced.service" "$HERE/systemd/aux-mic-jack.service" "$UNIT_DIR/"
install -m 755 "$HERE/bin/aux-mic-toggle" "$HERE/bin/aux-mic-jack" "$BIN/"
install -m 644 "$HERE/bin/aux-mic-toggle.desktop" "$APPS/"
systemctl --user daemon-reload
say "Installed PipeWire config, systemd user service, aux-mic-toggle command and app-menu launcher"
case ":$PATH:" in *":$BIN:"*) ;; *) warn "$BIN is not in your PATH; run it as $BIN/aux-mic-toggle" ;; esac

# ---- voice typing (Page Up) ----------------------------------------------
install -m 755 "$HERE/voice-type/voice-type" "$BIN/"
fi
VT_CONF="$HOME/.config/voice-type.conf"
if [ -z "$WHISPER_DIR" ] && [ -f "$VT_CONF" ]; then
  WHISPER_DIR=$(grep -oP '^\s*WHISPER_DIR\s*=\s*\K.*' "$VT_CONF" | tail -1 | sed -E "s/^[\"']//; s/[\"']?\s*$//" || true)
  WHISPER_DIR=${WHISPER_DIR//\$HOME/$HOME}; WHISPER_DIR=${WHISPER_DIR//\$\{HOME\}/$HOME}; WHISPER_DIR=${WHISPER_DIR/#\~/$HOME}
fi
if [ -z "$WHISPER_DIR" ]; then
  WHISPER_DIR=$(dirname "$(dirname "$(find "$HOME" -maxdepth 4 -type f -name whisper-cli -path '*/bin/*' 2>/dev/null | head -1)")" 2>/dev/null || true)
  [ "$WHISPER_DIR" = "." ] && WHISPER_DIR=""
fi
if [ -n "$WHISPER_DIR" ] && [ -x "$WHISPER_DIR/bin/whisper-cli" ] && ls "$WHISPER_DIR"/models/ggml-*.bin >/dev/null 2>&1; then
  if [ ! -f "$VT_CONF" ]; then
    cp "$HERE/voice-type/voice-type.conf.example" "$VT_CONF"
    # new settings file: pick the GPU. whisper.cpp numbers them; take the first separate graphics card
    # ("uma: 0"), else GPU 0. A wrong number would quietly run on the slow CPU.
    if [ -x "$WHISPER_DIR/bin/whisper-server" ]; then
      GPUS=$(LD_LIBRARY_PATH="$WHISPER_DIR/bin" "$WHISPER_DIR/bin/whisper-server" --help 2>&1 | grep -oP 'ggml_vulkan: \K\d+ = .*' || true)
      if [ -n "$GPUS" ]; then
        DEV=$(grep -m1 'uma: 0' <<<"$GPUS" | grep -oP '^\d+' || true)
        sed -i "s|^WHISPER_DEVICE=.*|WHISPER_DEVICE=${DEV:-0}|" "$VT_CONF"
        say "Voice typing: using GPU ${DEV:-0} ($(grep -m1 "^${DEV:-0} = " <<<"$GPUS" | sed -E 's/^[0-9]+ = ([^|(]*).*/\1/; s/ *$//'))"
      else
        sed -i "s|^WHISPER_DEVICE=.*|WHISPER_DEVICE=cpu|" "$VT_CONF"
        warn "Voice typing: whisper.cpp found no GPU, so it will use the CPU (slow; use a small model such as base.en)"
      fi
    fi
  fi
  if grep -qE '^#?\s*WHISPER_DIR\s*=' "$VT_CONF"; then sed -i "s|^#\?\s*WHISPER_DIR\s*=.*|WHISPER_DIR=\"$WHISPER_DIR\"|" "$VT_CONF"
  else printf 'WHISPER_DIR="%s"\n' "$WHISPER_DIR" >> "$VT_CONF"; fi
  say "Voice typing: Whisper found in $WHISPER_DIR (settings: $VT_CONF)"
  if [ -x "$WHISPER_DIR/bin/whisper-server" ]; then
    say "Voice typing: whisper-server found: fast mode (~0.3 s per phrase)"
  else
    warn "Voice typing: no whisper-server in $WHISPER_DIR/bin: works, but slower (~1.6 s per phrase). See voice-type/README.md to build it."
  fi
else
  warn "Voice typing: whisper.cpp not found. Get it with tools/setup-whisper.sh (it asks before downloading), then re-run: ./install.sh --whisper-dir <folder>"
fi
WORDS="$HOME/.config/voice-type-words.txt"
# your own list from the repo (voice-type/my-words.txt) if there is one, otherwise the example
WORDS_SRC="$HERE/voice-type/my-words.txt"
[ -f "$WORDS_SRC" ] || WORDS_SRC="$HERE/voice-type/voice-type-words.example.txt"
[ -f "$WORDS" ] || install -m 644 "$WORDS_SRC" "$WORDS"
FIXES="$HOME/.config/voice-type-fixes.txt"
[ -f "$FIXES" ] || install -m 644 "$HERE/voice-type/voice-type-fixes.example.txt" "$FIXES"

# old always-on version from the first setup: remove so it does not run twice
if [ -f "$CFG/pipewire.conf.d/60-aux-mic-enhanced.conf" ]; then
  rm "$CFG/pipewire.conf.d/60-aux-mic-enhanced.conf"
  warn "Removed the old always-on config; restarting PipeWire"
  systemctl --user restart pipewire pipewire-pulse wireplumber
fi

# ---- 4. GNOME top-bar button (only on GNOME) -------------------------------
if command -v gnome-shell >/dev/null && [[ "${XDG_CURRENT_DESKTOP:-}" == *GNOME* ]]; then
  if [ $SYSTEM = 0 ]; then
    mkdir -p "$EXT_DIR"
    install -m 644 "$HERE/gnome-extension/$EXT_UUID/"* "$EXT_DIR/"
  fi
  cur=$(gsettings get org.gnome.shell enabled-extensions)
  if [[ "$cur" != *"$EXT_UUID"* ]]; then
    if [[ "$cur" == "@as []" || "$cur" == "[]" ]]; then new="['$EXT_UUID']"; else new="${cur%]}, '$EXT_UUID']"; fi
    gsettings set org.gnome.shell enabled-extensions "$new"
  fi
  gnome-extensions enable "$EXT_UUID" 2>/dev/null \
    && say "Top-bar button enabled" \
    || warn "Top-bar button installed: log out and back in once to see it (GNOME loads new extensions at login)"
else
  warn "Not GNOME: skipped the top-bar button. Use the app-menu launcher or 'aux-mic-toggle'."
fi

[ $SYSTEM = 1 ] && BIN=/usr/bin
if [ $was_on = 1 ]; then "$BIN/aux-mic-toggle" on >/dev/null || warn "The enhanced mic did not start again. To see why: journalctl --user -u aux-mic-enhanced -n 20"; fi
say "Done. Switch on with the top-bar mic icon, the 'Aux Mic Enhance' launcher, or: aux-mic-toggle on"
if [ $SYSTEM = 1 ]; then CHECK="aux-mic-enhance --check"; else CHECK="./install.sh --check"; fi
say "Check the installation any time with: $CHECK"
