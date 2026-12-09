#!/usr/bin/env bash
# Add the AI noise remover for meetings (DeepFilterNet, 50 MB, free, works offline on the CPU).
#
#   tools/setup-noise-remover.sh            download (it asks first) and install
#   tools/setup-noise-remover.sh --yes      don't ask
#   tools/setup-noise-remover.sh --remove   remove it again
#
# No sudo needed. Run ./install.sh first.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
LIB="$HOME/.local/lib/aux-mic-enhance/libdeep_filter_ladspa.so"
CFG="$HOME/.config/pipewire/aux-mic-ai.conf"; UNIT="$HOME/.config/systemd/user/aux-mic-ai.service"
URL="https://github.com/Rikorose/DeepFilterNet/releases/download/v0.5.6/libdeep_filter_ladspa-0.5.6-x86_64-unknown-linux-gnu.so"
SUM="2ca3205c2911d389604a826a240e745597d50252b5cab81c8248252b335e2236"
die() { printf 'xx  %s\n' "$*" >&2; exit 1; }
good() { echo "$SUM  $1" | sha256sum -c --status 2>/dev/null; }

case "${1:-}" in
  --remove)
    systemctl --user stop aux-mic-ai 2>/dev/null || true
    rm -f "$LIB" "$CFG" "$UNIT"; rmdir "$(dirname "$LIB")" 2>/dev/null || true
    systemctl --user daemon-reload
    echo "Removed. Meetings use the normal enhanced mic."; exit 0 ;;
  ""|--yes) ;;
  *) sed -n '2,8p' "$0"; exit 1 ;;
esac
[ "$(uname -m)" = x86_64 ] || die "Only set up for x86-64 computers."
if ! good "$LIB"; then
  if [ "${1:-}" != --yes ]; then
    [ -t 0 ] || die "Not started: run it in a terminal to answer the question, or add --yes"
    read -rp "Download the DeepFilterNet noise remover (50 MB) from github.com/Rikorose/DeepFilterNet? [y/N] " a
    case "$a" in y|Y|yes|Yes) ;; *) echo "Nothing was downloaded."; exit 0 ;; esac
  fi
  mkdir -p "$(dirname "$LIB")"
  curl -fL --progress-bar -o "$LIB.part" "$URL"
  good "$LIB.part" || { rm -f "$LIB.part"; die "The download is not the expected file; nothing was installed."; }
  mv "$LIB.part" "$LIB"
fi
mkdir -p "$(dirname "$CFG")" "$(dirname "$UNIT")"
sed "s|@PLUGIN@|$LIB|g" "$HERE/config/aux-mic-ai.conf.in" > "$CFG"
install -m 644 "$HERE/systemd/aux-mic-ai.service" "$UNIT"
systemctl --user daemon-reload
echo "Installed. The next time you switch the mic on, meetings get 'Aux Mic (Noise-free)'."
echo "Switch it off or on again: aux-mic-toggle ai-off / aux-mic-toggle ai-on"
