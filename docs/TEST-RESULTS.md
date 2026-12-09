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
