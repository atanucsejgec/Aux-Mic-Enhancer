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

If the server can't start (GPU memory full, a library missing), you get one message saying why, and whisper-cli
takes over at once. A wrong `WHISPER_DEVICE` number is not an error for whisper.cpp: it quietly uses the CPU,
about 10 times slower. Voice typing notices and tells you which numbers this computer has.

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

**Ready at once the second time (off by default):** the mic closes as soon as you stop. Opening it again takes
about 3 s, mostly waiting for the jack's switch-on pop to fade. With `VOICE_MIC_LINGER_S=45` the mic stays open for
45 seconds after you stop, and a new Page Up in that time is ready immediately. Meanwhile nothing is recorded, saved
or transcribed: the sound is thrown away. Then the mic is switched off, unless a meeting app has started to use it.
A click on the top-bar icon (or `aux-mic-toggle`) always wins and cancels the pending switch-off. During those
seconds the top-bar icon shows the mic as on, and GNOME shows its microphone indicator.
This only happens when voice typing switched the mic on itself.

Pressing Page Up twice by accident, or holding it down, is harmless: it stops cleanly and the mic is closed.

## Spoken commands

Say one of these **on its own**, with a short pause before and after. Inside a sentence they are typed as normal
words ("press the enter key" types exactly that).

| Say | What happens |
|---|---|
| "new line" | a new line. Sent as Shift+Enter, so chat apps (WhatsApp, Slack, Teams, most AI chats) start a new line instead of sending the message |
| "new paragraph" | two new lines |
| "scratch that" | deletes the last phrase voice typing typed (say it again for the one before). It never deletes anything if you clicked into another window since |
| "clear" | deletes the last word before the cursor, dictated **or typed by hand**. "clear two", "clear three" ... (up to 50) deletes that many words |
| "undo" or "restore" | puts back what "clear", "clear all" or "scratch that" deleted last in this window. Say it again for the one before. If you wrote something since, the words are added at the cursor |
| "select all" | selects all the text, like Ctrl+A. Then "copy" copies it, "clear" deletes it ("undo" brings it back), and the next phrase replaces it |
| "copy" | copies the text you selected (also "copy that"), like Ctrl+C. It also works in a terminal, and never stops the running program there |
| "paste" | types the text you copied last (also "paste that"). Copied pictures or files: nothing. "scratch that" takes it back |
| "clear all" | deletes only what voice typing typed into this window since you started it. Text you typed yourself stays, also when it comes after the dictated text (not in terminals, see below). After "enter", or a click into another window, there is nothing left to clear |
| "enter", "send" or "done" | presses the real Enter key once: sends the chat message, submits the form, runs the command in a terminal |
| "stop listening" | ends voice typing, like pressing Page Up (also "stop dictation", "stop typing"). What you say after it is not typed |

- "enter" ("send" and "done" work the same) is deliberately strict, because it can send something: the word must be clearly spoken (not a click or
  a breath that Whisper guessed as "enter"), "enter, enter" does nothing special, and the window that had the focus
  when you said it must still have the focus. After "enter", "scratch that" deletes nothing. "paste" is not strict, like "clear": it sends nothing, and "scratch that" takes it back.
- "clear" deletes before the cursor, so keep the cursor at the end of the text.
- Terminals and some apps don't tell what is written in them. There "clear two" presses the key that deletes a word (Ctrl+W in a
  terminal, else Ctrl+Backspace), and "clear all" and "scratch that" press Backspace once for each dictated character. If you
  typed something after the dictated text there, remove that first ("clear"), or "clear all" deletes it instead.
- "undo" in a terminal presses Ctrl+Y, with which the shell gives back the words it deleted last. Where an app doesn't tell its
  text, or a long text was selected, it presses Ctrl+Z, and only if nothing was dictated since. "undo" has nothing to bring back
  after "enter", after a click into another window, or after voice typing was started again.
- "select all" in a terminal works in Ptyxis and GNOME Console, and selects what the terminal shows, for "copy".
- Where "new line" **does** still send or run: terminals (Shift+Enter is the same as Enter there) and the few apps
  that send on Shift+Enter. In a search box or a one-line form field Shift+Enter may submit or do nothing.
- Prefer plain Enter for "new line"? `VOICE_NEWLINE_KEY=enter`. No commands at all: `VOICE_COMMANDS=0`.
- Known mishearing: in tests with synthetic voices, "enter" in a Scottish accent came out as "Intel." (typed as
  text, no key press) and "scratch that" from the synthesiser as "Scratch hot". Only the exact phrases trigger.

## Bengali, Hindi and other languages (Google Gemini)

**Hold** the voice typing key for half a second (or right-click the mic icon) to open a popup:

- **English**: Whisper, on this computer. Nothing leaves it.
- **Any language → English**: speak German, Hindi, Spanish ... and English is typed. Whisper translates, on this computer; nothing
  leaves it. The row is there if you have a model that can translate: `ggml-small.bin`, `ggml-medium.bin` or
  `ggml-large-v3-q5_0.bin` in `WHISPER_DIR/models`, not a *turbo*, *distil* or *.en* one.
- **Bengali, Hindi, Any language**: Google's Gemini Transcribe. Every phrase you speak is **sent to Google** over the internet.
  Google may use what free-tier keys send to improve its products (see its terms).

Two switches in the same popup:

- **Google Transcribe Live**: with the Google languages, the words appear while you speak (underlined until the phrase is
  final), and the text is ready about 0.3 s after the pause instead of about 1 s. Apps that can't show unfinished text get it
  in a bubble at the bottom of the screen. If the live connection fails, the phrase is sent the normal way.
- **Keep listening**: voice typing no longer stops by itself after 1 minute without speech. The mic then stays open until you
  press the key again.

You can open the popup while dictating: dictation goes on with the new choice when you close it.

**If Google can't be reached** (no internet, limit used up), your words are not lost: Whisper on this computer types them, if it is
installed. Google is tried again after 1 minute, and after more failures up to 10 minutes later.

Gemini needs your own API key (from [Google AI Studio](https://aistudio.google.com/apikey)). Without one the field for it is
open in the popup; later, **Change key** opens it again. A new key is checked with Google before it replaces the old one. It is
saved in `~/.config/voice-type-gemini.key`, readable only by you. Limits usually belong to the Google project, so a
second key of the same project does not raise them.

Other languages: `VOICE_GEMINI_LANGS=bn-IN,hi-IN,ta-IN` in `~/.config/voice-type.conf`. Your own words, corrections
and spoken commands (in English) work with Gemini too. Holding the key needs a recent GNOME; where it is not supported, use
the right click. It also works without whisper.cpp: right-click the mic icon, save your Gemini key, and the voice typing key is ready.

## Your own words

Whisper guesses the spelling of names and technical terms. Put yours in `~/.config/voice-type-words.txt`, one per
line (`#` starts a comment), and they are given to Whisper as a hint before every phrase, together with the phrase
you said just before (which helps with punctuation and capital letters):

```
Kubernetes
PipeWire
Quorvex
```

Keep the list short: about 400 characters are used. If Whisper only repeats the hint (it can do that on noise), the
phrase is transcribed again without the hint. `VOICE_PROMPT=0` switches hints off.

## Automatic corrections

If Whisper keeps typing the same thing wrong, put it in `~/.config/voice-type-fixes.txt` as `wrong = right`:

```
get hub = GitHub
pipe wire = PipeWire
```

Your own words are only a hint; a correction is always applied. Capitals don't matter on the left side, only whole words
are changed, and the right side is typed exactly as written. Corrections also work for the spoken commands
(`scratch hot = scratch that`). Don't put ordinary words on the left, or they change every time you say them.

Top-bar icon while dictating: **orange** = wait (getting ready, or finishing after you stop), a short **red** flash = speak now. After the flash it looks normal while it keeps listening. Clicking the icon also
stops dictation.

## Pieces

| File | What |
|---|---|
| `voice-type` | the engine (Python 3, no extra packages). It cuts the audio at pauses, runs Whisper and prints `TEXT ...`, `KEY ...`, `UNDO`, `SUBMIT` and `ERROR ...` lines (and `PART ...` while a phrase is still being spoken, with Google Transcribe Live) |
| `voice-type.conf.example` | settings, installed to `~/.config/voice-type.conf` |
| `voice-type-words.example.txt` | your own words, installed to `~/.config/voice-type-words.txt` |
| `voice-type-fixes.example.txt` | automatic corrections, installed to `~/.config/voice-type-fixes.txt` |
| `../gnome-extension/.../extension.js` | catches Page Up, runs the engine, shows its state in the top bar |
| `../gnome-extension/.../typist.js` | types the text and does the spoken commands, one after the other, also when an app is slow |
| `../gnome-extension/.../takeback.js` | works out what "scratch that", "clear" and "undo" change, and where a space belongs |
| `../gnome-extension/.../chooser.js`, `modes.js` | the popup with the languages |
| `../tests/test_voice_type.py` | tests of the engine with stand-in programs (no GPU or mic needed) |

Try the engine alone in a terminal: `voice-type` (speak, then press Ctrl+C). Test with a file:
`VOICE_INPUT_FILE=recording.wav voice-type`.

## Settings (`~/.config/voice-type.conf`)

| Key | Default | |
|---|---|---|
| `WHISPER_DIR` | found by `install.sh` | folder with `bin/whisper-cli` and `models/ggml-*.bin` |
| `WHISPER_DEVICE` | `0` (the installer picks the separate graphics card) | GPU number for whisper.cpp (Vulkan), listed by `./install.sh --check`; `cpu` = no GPU |
| `VOICE_LANG` | `en` | `hi`, `bn`, ... or `auto` |
| `VOICE_KEY` | `Page_Up` | voice typing key: `Page_Up` or `Page_Down` (the screen text key is then the other one). Log out and in after a change |
| `VOICE_GEMINI_LANGS` | `bn-IN,hi-IN` | languages in the popup that use Google Gemini |
| `VOICE_PAUSE_MS` | `700` | pause length that ends a phrase; raise it if sentences get cut |
| `VOICE_MIN_PEAK_DB` | `-45` | a phrase must reach this loudness, else it's noise. Lower it (e.g. `-48`) if quiet speech is ignored |
| `VOICE_MIN_SPEECH_MS` | `300` | minimum voiced sound in a phrase |
| `VOICE_IDLE_STOP_S` | `60` | stop by itself after this many seconds with **no words typed**; `0` = never |
| `VOICE_MIC_LINGER_S` | `0` | keep the mic open this many seconds after dictation; `0` = close at once |
| `VOICE_WORDS_FILE` | `~/.config/voice-type-words.txt` | your own words, one per line |
| `VOICE_FIXES_FILE` | `~/.config/voice-type-fixes.txt` | automatic corrections, `wrong = right` |
| `VOICE_BEAM` | `5` (`1` with `WHISPER_DEVICE=cpu`) | how many possible sentences Whisper compares (beam search, 1-8). `1` = quick mode. With large-v3 on an RTX 3050 Ti, 5 took 0.1-0.4 s longer per phrase and 240 MB more GPU memory. If the GPU memory is full, the quick mode is used by itself |
| `VOICE_PROMPT` | `1` | give Whisper your words and the previous phrase as a hint |
| `VOICE_COMMANDS` | `1` | spoken commands ("new line", "scratch that", "clear", "undo", "copy", "paste", "enter", "stop listening" and the others above) |
| `VOICE_NEWLINE_KEY` | `shift-enter` | key for "new line": `shift-enter` or `enter` |
| `VOICE_NEED_VOICE` | `1` | sound without a voice in it never reaches Whisper; `0` if you dictate in a whisper |

Debug: `VOICE_DEBUG=1 voice-type` prints why each phrase was sent to Whisper or ignored.

Changes apply the next time you press Page Up (a changed model or GPU number restarts the server then).

## Whisper on another machine

The short way: `tools/setup-whisper.sh` (in this repo's `tools` folder). It lists what it will download (the
whisper.cpp source and a model of about 550 MB), asks, builds it into `~/whisper` and tells you the next command.
`./install.sh --check` then shows whether everything is in place, including the GPU numbers.

By hand: build whisper.cpp (Vulkan works on NVIDIA, AMD and Intel GPUs) and download a model:

```bash
git clone https://github.com/ggml-org/whisper.cpp && cd whisper.cpp
cmake -B build -DGGML_VULKAN=ON -DCMAKE_BUILD_TYPE=Release && cmake --build build --target whisper-cli whisper-server -j8
mkdir -p ~/whisper/bin ~/whisper/models && cp build/bin/whisper-cli build/bin/whisper-server build/bin/*.so* ~/whisper/bin/ 2>/dev/null; cp build/src/*.so* build/ggml/src/*.so* ~/whisper/bin/ 2>/dev/null
sh ./models/download-ggml-model.sh large-v3-turbo-q5_0 && cp models/ggml-large-v3-turbo-q5_0.bin ~/whisper/models/
```

Then run `./install.sh --whisper-dir ~/whisper`. No GPU? Set `WHISPER_DEVICE=cpu` and use a smaller model
(`base.en` or `small.en`).

## Fake "Thank you." lines (fixed)

On clips with no real speech, Whisper invents text: "Thank you.", "you", "The End". Five things stop it:

1. **Switch-on pop:** the jack thumps when the mic opens, which happens at every Page Up. If the audio starts
   loud, it is skipped until it has been quiet for 300 ms.
2. **Noise gate:** a phrase is only sent to Whisper if it gets loud enough (`VOICE_MIN_PEAK_DB`) and has enough
   voiced sound. Breaths, clicks and keyboard noise don't pass.
3. **Is there a voice in it?** A voice has a pitch and overtones; hiss, a fan, breath, clicks and keyboard noise
   have no pitch, and hum or a thump has no overtones. Sound without a voice is never sent to Whisper
   (`VOICE_NEED_VOICE=0` switches this off, for example if you dictate in a whisper).
4. **Filter:** phrases nobody dictates on their own ("thanks for watching", "you", "the end", "please
   subscribe", ...) are always dropped, also when repeated.
5. **Short answers are typed when really spoken:** "yes", "no", "okay", "thanks", "bye" need at least 120 ms of
   voice in the clip (and, in fast mode, Whisper must be fairly sure of the word). A bare **"thank you"** is
   Whisper's favourite invention, so it is the strictest: 200 ms of voice and higher confidence. If your own
   "thank you" is ever ignored, say it a little slower, or inside a sentence.

Text that was dropped never resets the 1-minute auto-stop. Measurements are in
[../docs/TEST-RESULTS.md](../docs/TEST-RESULTS.md).

## Limits / ideas

- **Page Up is taken over everywhere** while the extension is on, so apps no longer see it. Set
  `VOICE_KEY=Page_Down` to use that key instead.
- Typing uses GNOME's input method where the app supports it, otherwise a virtual keyboard. What that can't type (Bengali,
  accents, long texts) is pasted with Ctrl+V, and what you had copied is put back on the clipboard 1.5 seconds later. A few apps
  (some games, remote-desktop windows) may ignore it.
- If you already have whisper-cli built, add the server with the **same whisper.cpp version** so it can share the
  libraries: `git clone --depth 1 --branch v<version> ...` then `cmake --build build --target whisper-server` and copy
  `build/bin/whisper-server` into `WHISPER_DIR/bin/`.
- The very first server start on a machine can take 10+ s while the GPU driver compiles its shaders. After that
  they are cached.
- Windows: the engine is plain Python; the Page Up hook and typing would need e.g. `keyboard` / `pynput`.
