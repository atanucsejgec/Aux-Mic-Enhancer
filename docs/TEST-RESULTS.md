# Test results

Test laptop: AMD Ryzen (Realtek ALC245 codec), Ubuntu with GNOME 50, PipeWire 1.6.2. The mic was a 3.5 mm aux
mic in the combo jack (`Mic Jack: on`).

## Raw aux input (before any enhancement)

| | Mic 1 | Mic 2 |
|---|---|---|
| Voice peak | −5 dBFS | 0 dBFS (**clipped**, about 2,400 samples) |
| Noise floor (silence) | −50 to −58 dBFS | −48 to −50 dBFS (after filtering out rumble) |
| Voice vs noise | about 35 dB | about 40–45 dB |
| Notes | low-frequency rumble (40–160 Hz) louder than the voice band in silence | very sensitive; card capture volume was at max (63/63) |

Both mics produced a full-scale "pop" for 1–2 s when the input was opened. This comes from the jack, not the mics.

## Enhanced vs plain, recorded at the same moment (`tools/ab-test.sh` method)

| Test | Plain | Enhanced | Change |
|---|---|---|---|
| Voice (counting) | −22.6 dB RMS | −19.7 dB RMS | voice kept, slightly louder (auto gain) |
| Silence / noise | −52 dB | **−77 dB** | **25 dB quieter** |
| Speaker echo (fake meeting voice) | −37.5 dB | −48.5 dB average (mostly −60 to −80) | mostly removed; leaks for the first 1–2 s while it adapts |
| Clipping | none | none | |

## Browser test page (`tools/mic-test.html`)

| Recording | Voice peak | Noise | Voice vs noise | Score |
|---|---|---|---|---|
| Enhanced | −4.2 dB | −68.5 dB | 52 dB | Good |
| Plain | −11.1 dB | −50.6 dB | 25 dB | Noisy |

In the plain recording, the low rumble (40–160 Hz, −36 dB) was louder than the voice band (300–3000 Hz, −37.6 dB).
A narrow-band check found no 50/60 Hz mains tone: it is broadband low rumble, so a low-cut filter is the right fix
rather than a notch. This is what the experimental EQ config targets.

## Voice typing: real short words vs. made-up text

Whisper's own "no speech" score is useless with large-v3-turbo: it was 0.00 for silence, noise and speech alike.
So voice typing measures the sound itself (`voice_evidence` in `voice-type/voice-type`): how many milliseconds have
a pitch of 80–360 Hz together with overtones.

| Clip (16 kHz) | Whisper said | Voice found | First-word confidence (server) | Result |
|---|---|---|---|---|
| "yes" (speech synthesiser) | Yes. | 160 ms | 0.71 | typed |
| "no" | No. | 300 ms | 0.82 | typed |
| "okay" | Okay. | 400 ms | 1.00 | typed |
| "thanks" | Thanks. | 220 ms | 1.00 | typed |
| "thank you" | Thank you. | 320 ms | 0.75 | typed |
| "enter" (8 synthetic voices and speeds) | Enter. | 200–420 ms | 0.77–0.99 | Enter key |
| "enter", Scottish synthetic voice | Intel. | | | typed as text, no key |
| 3 s of digital silence | Thank you. | 0 ms | 0.25 | dropped |
| 120 Hz thump | Thank you. | 0 ms | 0.46 | dropped |
| pink / brown / white noise, hiss | ".", "So", "We'll be right back." | 0 ms | | dropped |
| clicks | "Bye.", "you" | 0 ms (80 ms before the overtone check) | 0.29 | dropped |
| 100+200+300 Hz hum | "." | 0 ms | | dropped |
| two real 10 s voice recordings | the spoken sentences | 3220 and 3920 ms | | typed |

Limits: "yes" at 160 ms is close to the 120 ms line, and all short words were synthetic (`espeak-ng`), not a
person at the real microphone. Thresholds are the constants `SOFT_*`, `STRICT_*` and `ANY_VOICE_MS`.

Your own words: "I asked Zylphar to open the Quorvex dashboard" came out as "Zilfar ... QAVX" without the words
file and correctly with it. On noise, Whisper repeated the hint ("I asked him to send the report."); that is why a
phrase that only repeats the hint is transcribed again without it.

Speed in fast mode: 0.27–0.35 s per phrase, the same as before (the extra confidence numbers cost nothing; asking
the server for language probabilities would have added 0.25 s, so that is not used).

Holding Page Up for 2.5 s in a test session toggled voice typing 68 times before the fix and once after it.
