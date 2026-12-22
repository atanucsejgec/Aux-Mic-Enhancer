#!/usr/bin/env bash
# Remove Aux Mic Enhance for the current user. Your mic goes back to normal.
set -u
EXT_UUID="aux-mic-enhance@local"
systemctl --user stop voice-type-mic-linger aux-mic-ai aux-mic-enhanced voice-type-server voice-type-server-idle.timer 2>/dev/null
rm -f "$HOME/.config/pipewire/aux-mic-enhanced.conf" \
      "$HOME/.config/pipewire/pipewire.conf.d/60-aux-mic-enhanced.conf" \
      "$HOME/.config/systemd/user/aux-mic-enhanced.service" \
      "$HOME/.config/systemd/user/aux-mic-jack.service" \
      "$HOME/.local/bin/aux-mic-jack" \
      "$HOME/.config/pipewire/aux-mic-ai.conf" \
      "$HOME/.config/systemd/user/aux-mic-ai.service" \
      "$HOME/.config/aux-mic-no-ai" \
      "$HOME/.local/lib/aux-mic-enhance/libdeep_filter_ladspa.so" \
      "$HOME/.local/bin/aux-mic-toggle" \
      "$HOME/.local/bin/voice-type" \
      "$HOME/.local/share/applications/aux-mic-toggle.desktop"
systemctl --user daemon-reload
if command -v gnome-extensions >/dev/null; then
  gnome-extensions disable "$EXT_UUID" 2>/dev/null
  cur=$(gsettings get org.gnome.shell enabled-extensions 2>/dev/null || echo "[]")
  new=$(echo "$cur" | sed -E "s/, ?'$EXT_UUID'//; s/'$EXT_UUID', ?//; s/'$EXT_UUID'//")
  gsettings set org.gnome.shell enabled-extensions "$new" 2>/dev/null
  rm -rf "$HOME/.local/share/gnome-shell/extensions/$EXT_UUID"
fi
echo "Aux Mic Enhance removed. (Your voice-typing settings in ~/.config/voice-type.conf and your words and corrections in ~/.config/voice-type-words.txt and voice-type-fixes.txt were kept, and your Gemini key, if you saved one, in ~/.config/voice-type-gemini.key, and the language you chose in ~/.config/voice-type-mode.)"
