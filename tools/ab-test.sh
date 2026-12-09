#!/usr/bin/env bash
# A/B test: records the plain mic and the enhanced mic AT THE SAME TIME from the same speech,
# plays a fake "meeting voice" on the speakers to test echo cancellation, then prints a comparison.
#
#   tools/ab-test.sh [plain-mic-node-name]
#
# Follow the beeps:  0-3 s silent | 1 beep: count 1..10 | 2 beeps: stay silent (speaker echo test)
# Needs: pw-record, pw-play, ffmpeg, espeak-ng (optional, for the echo test voice)
set -euo pipefail
OUT="${TMPDIR:-/tmp}/aux-mic-abtest-$(date +%H%M%S)"; mkdir -p "$OUT"
RAW="${1:-$(grep -oP 'target.object\s*=\s*"\K[^"]+' "$HOME/.config/pipewire/aux-mic-enhanced.conf" | head -1)}"
[ -n "$RAW" ] || { echo "Give the plain mic node name as argument"; exit 1; }

was_on=1; systemctl --user is-active --quiet aux-mic-enhanced || { was_on=0; aux-mic-toggle on >/dev/null; }
wait_s() { timeout "$1" tail -f /dev/null || true; }

ffmpeg -loglevel error -y -f lavfi -i "sine=f=880:d=0.15" "$OUT/beep.wav"
if command -v espeak-ng >/dev/null; then
  espeak-ng -s 150 -w "$OUT/far.wav" "Hello, this is the other person in the meeting. Can you hear me clearly? This sound should not go back into the call."
else
  ffmpeg -loglevel error -y -f lavfi -i "anoisesrc=c=pink:a=0.1:d=7" "$OUT/far.wav"
fi

echo "Recording 22 s. Stay SILENT now; count 1..10 after ONE beep; stay silent after TWO beeps."
timeout -s INT 22 pw-record --target "$RAW"            --rate 48000 --channels 1 --format s16 "$OUT/plain.wav" &
timeout -s INT 22 pw-record --target aux_mic_enhanced  --rate 48000 --channels 1 --format s16 "$OUT/enhanced.wav" &
wait_s 3; pw-play "$OUT/beep.wav"
wait_s 8; pw-play "$OUT/beep.wav"; pw-play "$OUT/beep.wav"
wait_s 1; pw-play "$OUT/far.wav"
wait
[ $was_on = 0 ] && aux-mic-toggle off >/dev/null

rms() { ffmpeg -hide_banner -nostats -ss "$2" -t "$3" -i "$1" -af astats=metadata=0 -f null - 2>&1 \
        | grep -A20 Overall | grep -m1 "$4" | awk '{printf "%.1f", $NF}'; }
printf '\n%-10s %12s %12s %14s %16s\n' "" "voice RMS" "voice peak" "speaker echo" "silence/noise"
for f in plain enhanced; do
  printf '%-10s %9s dB %9s dB %11s dB %13s dB\n' "$f" \
    "$(rms "$OUT/$f.wav" 3 8 'RMS level dB')" "$(rms "$OUT/$f.wav" 3 8 'Peak level dB')" \
    "$(rms "$OUT/$f.wav" 12.6 7.5 'RMS level dB')" "$(rms "$OUT/$f.wav" 20.3 1.4 'RMS level dB')"
done
echo
echo "Good result: enhanced has similar/higher voice, much lower echo and noise, voice peak below -1 dB."
ffmpeg -loglevel error -y -i "$OUT/plain.wav" -f lavfi -t 1 -i anullsrc=r=48000:cl=mono -i "$OUT/enhanced.wav" \
  -filter_complex "[0][1][2]concat=n=3:v=0:a=1" "$OUT/plain_then_enhanced.wav"
echo "Listen: pw-play $OUT/plain_then_enhanced.wav"
