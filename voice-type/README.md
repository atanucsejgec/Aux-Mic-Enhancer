# Page Up voice typing

Press **Page Up**, speak, and your words are typed into whatever window is focused: text editor, browser, chat,
terminal. Press **Page Up** again to stop. The phrase you were saying is still typed.

- Speech recognition runs **on your own computer** with [whisper.cpp](https://github.com/ggml-org/whisper.cpp) on
  the GPU. Nothing is sent to the internet.
- It listens on the **enhanced mic**. If enhance was off, it switches it on and turns it off again when you stop.
- Text appears **phrase by phrase**: about **0.3 s** after each pause with `whisper-server` (large-v3-turbo on an
  RTX 3050 Ti), or about 1.6 s without it.

### Fast mode (whisper-server)

If `WHISPER_DIR/bin/whisper-server` exists, the model is loaded **once** and kept on the GPU:

| | whisper-cli only | whisper-server |
|---|---|---|
| each phrase | 1.5–1.6 s | **0.27–0.33 s** |
| first Page Up after idle | none | about 3 s to load, absorbed while you're still talking |

The server runs as the systemd user unit `voice-type-server` (localhost only, port 8178). It stops
`VOICE_SERVER_IDLE_MIN` minutes (default 10) after your last dictation to free ~860 MB of GPU memory and ~290 MB
of RAM. The next Page Up starts it again. If it can't start, whisper-cli is used automatically.
Status: `systemctl --user status voice-type-server`. Stop it now: `systemctl --user stop voice-type-server`.

**Auto-stop:** if no words are typed for **1 minute**, voice typing stops by itself, just like pressing Page Up,
and shows a "Voice typing stopped" notification. Background noise, a fan or a TV doesn't keep it running: only
text that was actually typed resets the timer.

The auto-stop is **only for voice typing**. Meetings are never timed out:

- If the enhanced mic was already on (for example you switched it on for a call), voice typing leaves it on when it
  stops.
- If voice typing switched it on, and a meeting app started using it in the meantime, it is also left on, so your
  call doesn't lose its mic. It's switched off only when nothing else is using it.

After pressing Page Up, wait for the icon background to flash **red** once (2 seconds), then speak. While it is orange the mic is still
opening and words would be lost.

Top-bar icon while dictating: **orange** = wait (getting ready, or finishing after you stop), a short **red** flash = speak now. After the flash it looks normal while it keeps listening. Clicking the icon also
stops dictation.

## Pieces

| File | What |
|---|---|
| `voice-type` | the engine (Python 3, no extra packages). It cuts the audio at pauses, runs `whisper-cli` and prints `TEXT ...` lines |
| `voice-type.conf.example` | settings, installed to `~/.config/voice-type.conf` |
| `../gnome-extension/.../extension.js` | catches Page Up, runs the engine, types the text |

Try the engine alone in a terminal: `voice-type` (speak, then press Ctrl+C). Test with a file:
`VOICE_INPUT_FILE=recording.wav voice-type`.

## Settings (`~/.config/voice-type.conf`)

| Key | Default | |
|---|---|---|
| `WHISPER_DIR` | found by `install.sh` | folder with `bin/whisper-cli` and `models/ggml-*.bin` |
| `WHISPER_DEVICE` | `1` | GPU number for whisper.cpp (Vulkan); `cpu` = no GPU |
| `VOICE_LANG` | `en` | `hi`, `bn`, ... or `auto` |
| `VOICE_PAUSE_MS` | `700` | pause length that ends a phrase; raise it if sentences get cut |
| `VOICE_MIN_PEAK_DB` | `-30` | a phrase must reach this loudness, else it's noise. Lower it (e.g. `-38`) if quiet speech is ignored |
| `VOICE_MIN_SPEECH_MS` | `300` | minimum voiced sound in a phrase |
| `VOICE_IDLE_STOP_S` | `60` | stop by itself after this many seconds with **no words typed**; `0` = never |

Debug: `VOICE_DEBUG=1 voice-type` prints why each phrase was sent to Whisper or ignored.

Changes apply the next time you press Page Up.

## Whisper on another machine

Build whisper.cpp (Vulkan works on NVIDIA, AMD and Intel GPUs) and download a model:

```bash
git clone https://github.com/ggml-org/whisper.cpp && cd whisper.cpp
cmake -B build -DGGML_VULKAN=ON -DCMAKE_BUILD_TYPE=Release && cmake --build build --target whisper-cli whisper-server -j8
mkdir -p ~/whisper/bin ~/whisper/models && cp build/bin/whisper-cli build/bin/whisper-server build/bin/*.so* ~/whisper/bin/ 2>/dev/null; cp build/src/*.so* build/ggml/src/*.so* ~/whisper/bin/ 2>/dev/null
sh ./models/download-ggml-model.sh large-v3-turbo-q5_0 && cp models/ggml-large-v3-turbo-q5_0.bin ~/whisper/models/
```

Then run `./install.sh --whisper-dir ~/whisper`. No GPU? Set `WHISPER_DEVICE=cpu` and use a smaller model
(`base.en` or `small.en`).

## Fake "Thank you." lines (fixed)

On clips with no real speech, Whisper invents text: "Thank you.", "you", "The End". Three things stop it:

1. **Switch-on pop:** the jack thumps when the mic opens, which happens at every Page Up. If the audio starts
   loud, it is skipped until it has been quiet for 300 ms.
2. **Noise gate:** a phrase is only sent to Whisper if it gets loud enough (`VOICE_MIN_PEAK_DB`) and has enough
   voiced sound. Breaths, clicks and keyboard noise don't pass.
3. **Filter:** a phrase that is *only* a typical made-up phrase ("thank you", "you", "bye", "the end", ...) is
   dropped, and so is the same phrase repeated. Side effect: saying just "thank you" on its own isn't typed. Say
   it as part of a longer sentence.

## Limits / ideas

- **Page Up is taken over everywhere** while the extension is on, so apps no longer see it. Change `HOTKEY` in
  `extension.js` to use another key.
- Typing uses GNOME's input method where the app supports it, otherwise a virtual keyboard. A few apps (some games,
  remote-desktop windows) may ignore it.
- If you already have whisper-cli built, add the server with the **same whisper.cpp version** so it can share the
  libraries: `git clone --depth 1 --branch v<version> ...` then `cmake --build build --target whisper-server` and copy
  `build/bin/whisper-server` into `WHISPER_DIR/bin/`.
- The very first server start on a machine can take 10+ s while the GPU driver compiles its shaders. After that
  they are cached.
- Windows: the engine is plain Python; the Page Up hook and typing would need e.g. `keyboard` / `pynput`.
