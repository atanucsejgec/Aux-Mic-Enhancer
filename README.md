# Aux Mic Enhancer

<p align="center"><img src="docs/hero.svg" alt="One click on the top-bar mic icon cleans the microphone in a call: background noise drops from -52 dB to -77 dB. Page Up starts voice typing." width="100%"></p>

One-click clean microphone for Google Meet, Microsoft Teams, Zoom and any other app on Linux.

It takes a cheap 3.5 mm (aux) microphone and runs it through the same **WebRTC** audio processing that Chrome uses,
then offers the result as a new microphone called **"Aux Mic (Enhanced)"**:

| Feature | What it removes |
|---|---|
| Noise suppression | fan noise, hiss, background noise |
| Echo cancellation | meeting voices coming out of your speakers and back into the mic |
| Auto gain control | your voice too quiet or jumping up and down |
| High-pass filter | low hum and rumble (charger, desk bumps) |
| Transient suppression | keyboard clicks |

It runs **only when you switch it on**, so the mic is not kept open (and the "recording" icon disappears) when you're not using it.

Measured on the original laptop: background noise dropped from **−52 dB to −77 dB** (25 dB quieter), with no
clipping. The voice-to-noise score went from 25 dB ("noisy") to 52 dB ("good"). Details are in
[docs/TEST-RESULTS.md](docs/TEST-RESULTS.md).

## Requirements

- Linux with **PipeWire** + WirePlumber (default on Ubuntu 22.10+, Fedora 34+, Debian 12+, Arch, Pop!_OS, ...)
- The PipeWire WebRTC module (`libspa-aec-webrtc.so`): included in `libspa-0.2-modules` on Debian/Ubuntu
- `python3` (used by the installer)
- Optional: GNOME Shell 46–50 for the top-bar button; `ffmpeg` + `espeak-ng` for `tools/ab-test.sh`
- Optional, for Page Up voice typing: [whisper.cpp](https://github.com/ggml-org/whisper.cpp) and a speech model.
  This is the one part that needs a download (about 550 MB for the model) and a build:
  `tools/setup-whisper.sh` does it, and asks first.

The enhanced mic itself needs no sudo, no extra packages and no downloads: everything installs into your home
folder.

## Install

```bash
git clone https://github.com/atanucsejgec/Aux-Mic-Enhancer.git aux-mic-enhance
cd aux-mic-enhance
./install.sh            # lists your mics, suggests the aux jack one; press Enter to accept
./install.sh --check    # any time: changes nothing, lists what is missing, broken or out of date
```

Options: `./install.sh --list` (show mics only), `./install.sh --mic <node.name>` (no questions),
`./install.sh --eq` (experimental version with a voice EQ, see below).

On GNOME, **log out and back in once** after the first install to see the top-bar button.

## Use

| How | On | Off |
|---|---|---|
| **Top-bar mic icon** (GNOME) | click → sound waves appear next to the mic icon | click → the waves disappear |
| App menu → "Aux Mic Enhance (on/off)" | click (or right-click → Turn on) | click (or right-click → Turn off) |
| Terminal | `aux-mic-toggle on` | `aux-mic-toggle off` |

`aux-mic-toggle` with no argument switches it; `aux-mic-toggle status` shows the state.

When it is on, "Aux Mic (Enhanced)" becomes the default microphone, so meeting apps set to "Default" use it
automatically. **Switch it on before joining a call.** If you switch mid-call, pick the mic again in the app.

In the meeting app: set its own noise reduction to **Low/Auto** (cleaning twice can sound robotic), and in Zoom turn
"Original sound" off.

### Plugging and unplugging the aux cable

<p align="center"><img src="docs/jack.svg" alt="Pull the aux cable during a call and the enhanced mic switches to the built-in mic; plug it in and it switches back" width="100%"></p>

This is automatic while the enhanced mic is on: with the cable in, it uses the aux mic; without it, the laptop's
built-in mic, with the same cleanup. It switches live, even during a call or voice typing (`bin/aux-mic-jack`).

## Screen text (Page Down)

Press **Page Down** to freeze the screen and pick any text on it, like Google Lens: drag over words, then
press Ctrl+C. It runs `~/.local/bin/screen-lens`, which is a separate project
(`~/Desktop/Google Lens alike feature for Laptop`, install it with its `install.sh`).
Without Screen Lens, Page Down stays a normal key. After installing it, log out and back in once.

## Voice typing (Page Up)

<p align="center"><img src="docs/voice.svg" alt="Press Page Up and speak: whisper.cpp on your GPU types each phrase where your cursor is" width="100%"></p>

Press **Page Up** in any app, speak, and the text is typed where your cursor is. Press **Page Up** again to stop.
It runs offline on your GPU with whisper.cpp, using the enhanced mic. See [voice-type/README.md](voice-type/README.md).
The installer finds whisper.cpp automatically, or pass `--whisper-dir <folder>`. No whisper.cpp yet:
`tools/setup-whisper.sh`.

- Say **"new line"**, **"new paragraph"**, **"scratch that"** (deletes the last phrase) or **"enter"** / **"send"** / **"done"** (press the
  Enter key) on their own, after a short pause.
- Put names and technical terms in `~/.config/voice-type-words.txt`, one per line, and they are spelled your way.
- The mic switches off as soon as you stop. To keep it open for a moment, so the next Page Up is ready at once, set
  `VOICE_MIC_LINGER_S=45` in `~/.config/voice-type.conf`.

## AI noise remover for meetings (optional)

`tools/setup-noise-remover.sh` adds [DeepFilterNet](https://github.com/Rikorose/DeepFilterNet) (50 MB, offline, runs on
the CPU). When you click the mic icon, meetings then get **Aux Mic (Noise-free)**: fans, keyboard and traffic are
removed. Other people's voices are not. Page Up voice typing doesn't use it. Switch it with `aux-mic-toggle ai-off`
and `aux-mic-toggle ai-on`. It may use at most 500 MB of RAM; if it stops, the normal enhanced mic takes over.

## Test your mic

- `tools/mic-test.html`: a browser page with a live meter, waveform and spectrum. It records each mic, plays the
  recordings back and scores them. Chrome only allows the mic on `https` or `localhost`, so serve it first:
  `cd tools && python3 -m http.server 8790 --bind 127.0.0.1`, then open http://localhost:8790/mic-test.html
- `tools/ab-test.sh`: records the plain and enhanced mic **at the same moment** (plus a speaker echo test) and
  prints a comparison table. Follow the beeps.

## How it works

<p align="center"><img src="docs/cleanup.svg" alt="Five WebRTC filters clean the mic: high-pass, echo cancellation, noise suppression, transient suppression and auto gain control" width="100%"></p>

```
aux jack ──► [ WebRTC: echo cancel + noise suppression + auto gain + high-pass ] ──► "Aux Mic (Enhanced)" ──► Meet / Teams / Zoom
                 ▲ echo reference = whatever your speakers play (monitor.mode)
```

- `config/aux-mic-enhanced.conf.in`: a standalone PipeWire config that loads `libpipewire-module-echo-cancel`
  with `aec/libspa-aec-webrtc`. `@MIC_SOURCE@` is replaced by the installer with your mic's `node.name`.
- `systemd/aux-mic-enhanced.service`: runs `pipewire -c aux-mic-enhanced.conf` as a user service. **Not enabled**
  at boot: it only runs when you switch it on.
- `bin/aux-mic-toggle`: starts/stops the service and sets the default mic. `AUX_MIC_QUIET=1` suppresses the
  desktop notification.
- `tools/check.sh` (`./install.sh --check`): a read-only health check. `tools/setup-whisper.sh`: gets whisper.cpp.
- `tests/`: `python3 -m unittest discover -s tests`. They need no GPU and no microphone, and run on every push
  (`.github/workflows/ci.yml`) together with shellcheck and syntax checks.
- `bin/aux-mic-toggle.desktop`: the app-menu launcher.
- `gnome-extension/aux-mic-enhance@local/`: the top-bar button. It watches the systemd unit over D-Bus, so the icon
  stays correct however the service is switched.

### Files it installs

| From this repo | Installed to |
|---|---|
| `config/aux-mic-enhanced.conf.in` | `~/.config/pipewire/aux-mic-enhanced.conf` |
| `systemd/*.service` | `~/.config/systemd/user/` |
| `bin/aux-mic-toggle`, `bin/aux-mic-jack` | `~/.local/bin/` |
| `bin/aux-mic-toggle.desktop` | `~/.local/share/applications/` |
| `gnome-extension/aux-mic-enhance@local/` | `~/.local/share/gnome-shell/extensions/` |
| `voice-type/voice-type` | `~/.local/bin/` |
| `voice-type/voice-type.conf.example` | `~/.config/voice-type.conf` (only if missing) |
| `voice-type/voice-type-words.example.txt` | `~/.config/voice-type-words.txt` (only if missing) |

## Modify

Edit the files here, then run `./install.sh` again: it re-copies everything and restarts the filter if it was on.

- WebRTC switches are in `aec.args` in the config (`webrtc.noise_suppression`, `webrtc.gain_control`, ...).
- `config/experimental/aux-mic-enhanced-eq.conf.in` adds a voice EQ **before** WebRTC: a 4th-order low-cut at
  100 Hz, −2.5 dB at 250 Hz (less boomy), +3 dB at 3.2 kHz (clearer) and −3 dB above 9 kHz (less hiss). In a
  first test it was about 2.5 dB quieter in silence. **Known issue:** the mic's switch-on pop passes through the
  EQ and can hit full scale for about 0.5 s. Not yet compared with real speech.
- Debug: `journalctl --user -u aux-mic-enhanced -f`, `wpctl status`, `pw-link -l`.

## Uninstall

```bash
./uninstall.sh
```

## Windows

Not supported yet. See [docs/WINDOWS.md](docs/WINDOWS.md) for the plan.

## Known limitations

- The echo canceller needs 1–2 s to adapt when sound starts, so a faint echo can slip through at first. Headphones
  avoid echo completely.
- Auto gain cannot repair a signal that is already clipped at the sound card. If a hot mic distorts, lower the
  input volume in Settings → Sound → Input (or `alsamixer`, capture volume).
- Some laptop jacks make a short "pop" when the mic is opened. This is hardware.

## License

MIT. See [LICENSE](LICENSE).
