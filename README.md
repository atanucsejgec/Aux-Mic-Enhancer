<p align="center"><img src="docs/hero.svg" alt="One click on the top-bar mic icon cleans the microphone in a call: background noise drops from -52 dB to -77 dB. Page Up starts voice typing." width="100%"></p>

<div align="center">

[![Checks](https://img.shields.io/github/actions/workflow/status/atanucsejgec/Aux-Mic-Enhancer/ci.yml?branch=main&style=for-the-badge&logo=github&label=Checks)](https://github.com/atanucsejgec/Aux-Mic-Enhancer/actions)
![Linux](https://img.shields.io/badge/Linux-PipeWire-FCC624?style=for-the-badge&logo=linux&logoColor=black)
![GNOME](https://img.shields.io/badge/GNOME-46--50-4A86CF?style=for-the-badge&logo=gnome&logoColor=white)
![Python](https://img.shields.io/badge/Python-3.8%2B-3776AB?style=for-the-badge&logo=python&logoColor=white)
[![License](https://img.shields.io/badge/License-MIT-00C87A?style=for-the-badge)](LICENSE)

**One-click clean microphone for Google Meet, Microsoft Teams, Zoom and any other app on Linux**

<a href="https://github.com/atanucsejgec/Aux-Mic-Enhancer/releases/latest/download/Aux-Mic-Enhancer.deb"><img src="docs/download.svg" alt="Download for Linux" width="222"></a>
<a href="https://atanu.tech/Aux-Mic-Enhancer/"><img src="docs/test-mic.svg" alt="Test your mic online" width="222"></a>

[⬇️ Download for Linux](https://github.com/atanucsejgec/Aux-Mic-Enhancer/releases/latest/download/Aux-Mic-Enhancer.deb) • [🎙️ Test Your Mic](https://atanu.tech/Aux-Mic-Enhancer/) • [🚀 Get Started](#-install) • [🐛 Report Bug](https://github.com/atanucsejgec/Aux-Mic-Enhancer/issues/new) • [💡 Request Feature](https://github.com/atanucsejgec/Aux-Mic-Enhancer/issues/new)

</div>

---

## ✨ Features

### 🎙️ Clean microphone

<p align="center"><img src="docs/cleanup.svg" alt="Five WebRTC filters clean the mic: high-pass, echo cancellation, noise suppression, transient suppression and auto gain control" width="100%"></p>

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

#### Plugging and unplugging the aux cable

<p align="center"><img src="docs/jack.svg" alt="Pull the aux cable during a call and the enhanced mic switches to the built-in mic; plug it in and it switches back" width="100%"></p>

This is automatic while the enhanced mic is on: with the cable in, it uses the aux mic; without it, the laptop's
built-in mic, with the same cleanup. It switches live, even during a call or voice typing (`bin/aux-mic-jack`).

### 🤖 AI noise remover for meetings (optional)

`tools/setup-noise-remover.sh` adds [DeepFilterNet](https://github.com/Rikorose/DeepFilterNet) (50 MB, offline, runs on
the CPU). When you click the mic icon, meetings then get **Aux Mic (Noise-free)**: fans, keyboard and traffic are
removed. Other people's voices are not. Page Up voice typing doesn't use it. Switch it with `aux-mic-toggle ai-off`
and `aux-mic-toggle ai-on`. It may use at most 500 MB of RAM; if it stops, the normal enhanced mic takes over.

### ⌨️ Voice typing (Page Up)

<p align="center"><img src="docs/voice.svg" alt="Press Page Up and speak: whisper.cpp on your GPU types each phrase where your cursor is" width="100%"></p>

Press **Page Up** in any app, speak, and the text is typed where your cursor is. Press **Page Up** again to stop.
By default it runs offline on your GPU with whisper.cpp, using the enhanced mic; Google Gemini is optional, for other languages. See [voice-type/README.md](voice-type/README.md).
The installer finds whisper.cpp automatically, or pass `--whisper-dir <folder>`. No whisper.cpp yet:
`tools/setup-whisper.sh`.

- Say **"new line"**, **"new paragraph"**, **"scratch that"** (deletes the last phrase), **"clear"** / **"clear two"** / **"clear all"** (deletes words: "clear two" any words, "clear all" only dictated text), **"undo"** / **"restore"** (puts back what was cleared last), **"select all"**, **"copy"** (copies the selected text), **"paste"** (types what you copied last) or **"enter"** / **"send"** / **"done"** (press the
  Enter key) on their own, after a short pause. **"stop listening"** ends voice typing.
- Put names and technical terms in `~/.config/voice-type-words.txt`, one per line, and they are spelled your way.
  A copy of the author's list is kept in `voice-type/my-words.txt`; `install.sh` uses it on a new computer (change it to your own words).
- **Hold Page Up** to switch language: English with Whisper on your computer, or Bengali, Hindi and others with Google Gemini
  (your own API key; what you say is then sent to Google). **Google Transcribe Live** shows the words while you speak. If Google can't be reached,
  Whisper takes over. [Details](voice-type/README.md#bengali-hindi-and-other-languages-google-gemini)
- **Speak any language, get English**: choose "Any language → English" in the same popup. Whisper translates offline; it needs a
  model such as `small`, `medium` or `large-v3` (not a *turbo* one).
- Whisper keeps typing the same thing wrong? Add a line like `get hub = GitHub` to `~/.config/voice-type-fixes.txt`.
- The mic switches off as soon as you stop. To keep it open for a moment, so the next Page Up is ready at once, set
  `VOICE_MIC_LINGER_S=45` in `~/.config/voice-type.conf`.

### 🔎 Screen text (Page Down)

Press **Page Down** to freeze the screen and pick any text on it, like Google Lens: drag over words, then
press Ctrl+C. This needs the separate project [Laptop Screen Lens](https://github.com/atanucsejgec/Laptop-Screen-Lens);
without it, Page Down stays a normal key. After installing it, log out and back in once.

### 🎧 Mic test page

**[Open the mic test](https://atanu.tech/Aux-Mic-Enhancer/)** in any browser, on any computer or phone: live meter, waveform and spectrum. It records
each mic, plays the recordings back and scores them. Your voice stays in your browser; nothing is uploaded.

On Linux, `tools/ab-test.sh` also records the plain and enhanced mic **at the same moment** (plus a speaker echo test)
and prints a comparison table. Follow the beeps.

---

## 📲 Install

### What you need

- Linux with **PipeWire** + WirePlumber (default on Ubuntu 22.10+, Fedora 34+, Debian 12+, Arch, Pop!_OS, ...)
- The PipeWire WebRTC module (`libspa-aec-webrtc.so`): included in `libspa-0.2-modules` on Debian/Ubuntu
- `python3` (used by the installer)
- Optional: GNOME Shell 46–50 for the top-bar button; `ffmpeg` + `espeak-ng` for `tools/ab-test.sh`
- Optional, for Page Up voice typing: [whisper.cpp](https://github.com/ggml-org/whisper.cpp) and a speech model.
  This is the one part that needs a download (about 550 MB for the model) and a build:
  `tools/setup-whisper.sh` does it, and asks first.

Installed from source, the enhanced mic needs no sudo, no extra packages and no downloads: everything goes into your
home folder.

### Ubuntu and Debian: one file

1. **[Download Aux-Mic-Enhancer.deb](https://github.com/atanucsejgec/Aux-Mic-Enhancer/releases/latest/download/Aux-Mic-Enhancer.deb)**.
2. Double-click it and press **Install**. If App Center warns that it comes from a third party, that is normal for any
   file from outside the store: press **Install** again.
3. Open **Aux Mic Enhance** from the app menu. The first time, it finds your mic and sets itself up. Every click
   after that switches the clean mic on or off.
4. On GNOME, **log out and back in once** to see the top-bar button.

It picks the aux jack mic by itself. To pick another one, run `aux-mic-enhance --setup` in a terminal.
Voice typing is optional and needs a speech model: run `/usr/share/aux-mic-enhance/tools/setup-whisper.sh`, then
`aux-mic-enhance --setup`, then log out and in. Something not working? `aux-mic-enhance --check` lists what is missing. Uninstall: `sudo apt remove aux-mic-enhance`.

### Any Linux: from source

```bash
git clone https://github.com/atanucsejgec/Aux-Mic-Enhancer.git aux-mic-enhance
cd aux-mic-enhance
./install.sh            # lists your mics, suggests the aux jack one; press Enter to accept
./install.sh --check    # any time: changes nothing, lists what is missing, broken or out of date
```

Options: `./install.sh --list` (show mics only), `./install.sh --mic <node.name>` (no questions),
`./install.sh --eq` (experimental version with a voice EQ, see below).

On GNOME, **log out and back in once** after the first install to see the top-bar button.

### Uninstall

```bash
./uninstall.sh                      # installed from source
sudo apt remove aux-mic-enhance     # installed from the .deb
```

---

## 🚀 How to Use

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

---

## 🏗️ Tech Stack

| Technology | Purpose |
|---|---|
| PipeWire + WebRTC | The enhanced microphone: noise, echo and volume |
| DeepFilterNet (optional) | AI noise remover for meetings |
| whisper.cpp (optional) | Offline voice typing on the GPU |
| Python | Voice typing engine, aux jack follower |
| JavaScript (GNOME Shell) | Top-bar icon, Page Up key, language popup |
| Google Gemini API (optional) | Voice typing in Bengali, Hindi and other languages |
| Bash + systemd | Installer, on/off switch, background services |
| HTML + Web Audio | Mic test page |

---

## 🗺️ Architecture

```mermaid
flowchart LR
    A([🎤 Aux jack or built-in mic]) --> B[WebRTC filter<br/>noise, echo, auto gain]
    S[🔊 Speakers] -.echo reference.-> B
    B --> C([Aux Mic Enhanced])
    C --> D[DeepFilterNet<br/>optional]
    D --> E([Aux Mic Noise-free])
    C --> M[Meet / Teams / Zoom]
    E --> M
    C --> V[Voice typing] --> W[whisper.cpp] --> T[Text at your cursor]

    style A fill:#00D4FF,color:#000
    style C fill:#3DDC84,color:#000
    style E fill:#3DDC84,color:#000
    style W fill:#7F52FF,color:#fff
```

---

## 📁 Project Structure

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
- `index.html`: the mic test page, online at https://atanu.tech/Aux-Mic-Enhancer/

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
| `voice-type/my-words.txt` (or `voice-type-words.example.txt` if it is missing) | `~/.config/voice-type-words.txt` (only if missing) |
| `voice-type/voice-type-fixes.example.txt` | `~/.config/voice-type-fixes.txt` (only if missing) |

### Change it

Edit the files here, then run `./install.sh` again: it re-copies everything and restarts the filter if it was on.

- WebRTC switches are in `aec.args` in the config (`webrtc.noise_suppression`, `webrtc.gain_control`, ...).
- `config/experimental/aux-mic-enhanced-eq.conf.in` adds a voice EQ **before** WebRTC: a 4th-order low-cut at
  100 Hz, −2.5 dB at 250 Hz (less boomy), +3 dB at 3.2 kHz (clearer) and −3 dB above 9 kHz (less hiss). In a
  first test it was about 2.5 dB quieter in silence. **Known issue:** the mic's switch-on pop passes through the
  EQ and can hit full scale for about 0.5 s. Not yet compared with real speech.
- Debug: `journalctl --user -u aux-mic-enhanced -f`, `wpctl status`, `pw-link -l`.

---

## ❓ FAQ

**Q: The enhanced mic is not in the list.**
It exists only while it is switched on. Click the top-bar mic icon once, then open the list again.

**Q: Does it remove other people's voices?**
No. Both filters remove noise, not speech. Keep the mic close to your mouth.

**Q: Does it work on Windows?**
Not yet. See [docs/WINDOWS.md](docs/WINDOWS.md) for the plan. The mic test page works everywhere.

**Known limitations**

- The echo canceller needs 1–2 s to adapt when sound starts, so a faint echo can slip through at first. Headphones
  avoid echo completely.
- Auto gain cannot repair a signal that is already clipped at the sound card. If a hot mic distorts, lower the
  input volume in Settings → Sound → Input (or `alsamixer`, capture volume). At 100% Ubuntu can turn the mic boost and
  the capture gain both to maximum; then voice typing mishears words. About 30% is a good start.
- Some laptop jacks make a short "pop" when the mic is opened. This is hardware.

---

## 👨‍💻 Developer

<div align="center">

**Atanu Biswas**

[![GitHub](https://img.shields.io/badge/GitHub-181717?style=for-the-badge&logo=github&logoColor=white)](https://github.com/atanucsejgec)
[![LinkedIn](https://img.shields.io/badge/LinkedIn-0A66C2?style=for-the-badge&logo=linkedin&logoColor=white)](https://www.linkedin.com/in/atanu-biswas-58aa0b28b/)

Built with ❤️ for the Linux community

</div>

---

## 🤝 Contributors

<div align="center">

[![Contributors](https://contrib.rocks/image?repo=atanucsejgec/Aux-Mic-Enhancer)](https://github.com/atanucsejgec/Aux-Mic-Enhancer/graphs/contributors)

</div>

---

## 📄 License

This project is released under the [MIT License](LICENSE).

---

## 🙏 Acknowledgements

* [PipeWire](https://pipewire.org) and WebRTC audio processing
* [whisper.cpp](https://github.com/ggml-org/whisper.cpp)
* [DeepFilterNet](https://github.com/Rikorose/DeepFilterNet)

---

<div align="center">

⭐ If you find this useful, please star the repository! ⭐

[⬇️ Download for Linux](https://github.com/atanucsejgec/Aux-Mic-Enhancer/releases/latest/download/Aux-Mic-Enhancer.deb) • [🎙️ Test Your Mic](https://atanu.tech/Aux-Mic-Enhancer/) • [🚀 Get Started](#-install) • [🐛 Report Bug](https://github.com/atanucsejgec/Aux-Mic-Enhancer/issues/new) • [💡 Request Feature](https://github.com/atanucsejgec/Aux-Mic-Enhancer/issues/new)

</div>

<p align="center">
  <img src="https://capsule-render.vercel.app/api?type=waving&color=0:7F52FF,100:00D4FF&height=120&section=footer&animation=fadeIn" width="100%"/>
</p>
