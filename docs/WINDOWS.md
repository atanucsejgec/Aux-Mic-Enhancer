# Windows plan

The Linux version is built on PipeWire, which doesn't exist on Windows. The *idea* carries over: a virtual mic that
apps pick, fed by the real mic through a processing chain, with a tray on/off switch. The parts map like this:

| Linux piece | Windows equivalent |
|---|---|
| PipeWire virtual source "Aux Mic (Enhanced)" | A virtual audio cable driver: [VB-Audio Virtual Cable](https://vb-audio.com/Cable/) (free), or Voicemeeter |
| WebRTC echo cancel + noise suppression + auto gain | Either (a) Equalizer APO + an RNNoise VST plugin, or (b) your own app using the WebRTC audio-processing library |
| `aux-mic-toggle` + systemd user service | A small tray app (start/stop the processing, switch the default recording device) |
| GNOME top-bar button | Windows tray icon (one click = on/off) |
| [Mic test page](https://atanu.tech/Aux-Mic-Enhancer/) (`index.html`) | Works as-is in Chrome/Edge on Windows |

## Option A: no code (quickest)

1. Install **Equalizer APO** and select the mic jack in its Configurator ("Capture devices").
2. Add the **RNNoise** VST (from the `noise-suppression-for-voice` project) as a VST plugin in Equalizer APO's editor.
   Add a high-pass at 100 Hz and the same EQ as `config/experimental`.
3. Meeting apps already do echo cancellation and auto gain on Windows, so leave those on in the app.
4. On/off: Equalizer APO's per-device enable, or a `.bat` that renames `config.txt`.

## Option B: a real cross-platform app (best long-term)

Write one small program that works on both systems:

- Audio I/O: **miniaudio** (C) or **cpal** (Rust): capture from the jack mic, play into the virtual cable's input.
- Processing: **webrtc-audio-processing** (the same library PipeWire uses here) for AEC, NS and AGC, plus optional
  **RNNoise** or **DeepFilterNet** for stronger AI noise removal.
- AEC reference: WASAPI loopback capture of the speakers (the Windows version of PipeWire's `monitor.mode`).
- Tray: Rust `tray-icon` crate, or Python `pystray`.
- On Linux the same app would output to a PipeWire virtual source, so one codebase covers both.

Suggested layout if you add it to this repo:

```
windows/
  README.md
  equalizer-apo/config.txt      # option A
app/                            # option B (cross-platform)
```
