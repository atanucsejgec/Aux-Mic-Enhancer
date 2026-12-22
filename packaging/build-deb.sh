#!/usr/bin/env bash
# Build dist/Aux-Mic-Enhancer.deb (needs only dpkg-deb). The version comes from the extension's metadata.json.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
UUID="aux-mic-enhance@local"
VERSION=$(grep -oP '"version-name": "\K[0-9.]+' "$HERE/gnome-extension/$UUID/metadata.json")
R=$(mktemp -d); trap 'rm -rf "$R"' EXIT
chmod 755 "$R"
S="$R/usr/share/aux-mic-enhance"
put() { install -D -m "$1" "$2" "$3"; }   # put <mode> <file> <where>

for f in bin/aux-mic-toggle bin/aux-mic-jack voice-type/voice-type packaging/aux-mic-enhance; do
  put 755 "$HERE/$f" "$R/usr/bin/$(basename "$f")"
done
for f in aux-mic-enhanced aux-mic-jack; do
  put 644 "$HERE/systemd/$f.service" "$R/usr/lib/systemd/user/$f.service"
done
sed -i 's|%h/.local/bin|/usr/bin|' "$R/usr/lib/systemd/user/aux-mic-jack.service"
for f in "$HERE/gnome-extension/$UUID"/*; do
  put 644 "$f" "$R/usr/share/gnome-shell/extensions/$UUID/$(basename "$f")"
done
put 644 "$HERE/packaging/aux-mic-enhance.desktop" "$R/usr/share/applications/aux-mic-enhance.desktop"
put 644 "$HERE/packaging/aux-mic-enhance.svg" "$R/usr/share/icons/hicolor/scalable/apps/aux-mic-enhance.svg"
put 644 "$HERE/LICENSE" "$R/usr/share/doc/aux-mic-enhance/copyright"
# what the first start needs to write your settings
put 755 "$HERE/install.sh" "$S/install.sh"
put 755 "$HERE/tools/setup-whisper.sh" "$S/tools/setup-whisper.sh"
put 755 "$HERE/tools/check.sh" "$S/tools/check.sh"
put 644 "$HERE/config/aux-mic-enhanced.conf.in" "$S/config/aux-mic-enhanced.conf.in"
put 644 "$HERE/config/experimental/aux-mic-enhanced-eq.conf.in" "$S/config/experimental/aux-mic-enhanced-eq.conf.in"
for f in voice-type.conf.example voice-type-words.example.txt voice-type-fixes.example.txt; do put 644 "$HERE/voice-type/$f" "$S/voice-type/$f"; done
echo "$VERSION" > "$S/VERSION"; chmod 644 "$S/VERSION"

mkdir "$R/DEBIAN"
cat > "$R/DEBIAN/control" <<EOF
Package: aux-mic-enhance
Version: $VERSION
Architecture: all
Maintainer: Atanu Biswas <154270931+atanucsejgec@users.noreply.github.com>
Depends: pipewire, pipewire-bin, wireplumber, libpipewire-0.3-modules, libspa-0.2-modules, python3 (>= 3.8), libnotify-bin, iproute2, libglib2.0-bin
Installed-Size: $(du -sk "$R/usr" | cut -f1)
Section: sound
Priority: optional
Homepage: https://github.com/atanucsejgec/Aux-Mic-Enhancer
Description: one-click clean microphone for meetings
 Removes noise and echo from the microphone and evens out its volume, with the
 WebRTC audio processing of PipeWire. Adds a top-bar button on GNOME.
EOF
cat > "$R/DEBIAN/prerm" <<'EOF'
#!/bin/sh
# switch the mic filter off for everybody who is logged in
if [ "$1" = remove ]; then
  for d in /run/user/*; do
    u=$(id -nu "$(basename "$d")" 2>/dev/null) || continue
    timeout 10 systemctl --user -M "$u@" stop aux-mic-enhanced voice-type-server >/dev/null 2>&1 || true
  done
fi
exit 0
EOF
chmod 755 "$R/DEBIAN/prerm"
mkdir -p "$HERE/dist"
dpkg-deb --root-owner-group --build "$R" "$HERE/dist/Aux-Mic-Enhancer.deb"
