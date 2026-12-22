#!/usr/bin/env python3
"""Tests for voice-type. They need no GPU, no microphone, no whisper.cpp and no sound system:
every outside program (whisper-cli, whisper-server, pw-record, systemctl, aux-mic-toggle ...) is
replaced by a small stand-in that writes what it was asked to do into a log file.

    python3 -m unittest discover -s tests -v
"""
import array, base64, hashlib, http.server, importlib.machinery, importlib.util, json, math, os, random, shutil, signal, stat
import socket, struct, subprocess, sys, tempfile, textwrap, threading, time, unittest, wave

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENGINE = os.path.join(REPO, "voice-type", "voice-type")

loader = importlib.machinery.SourceFileLoader("voice_type", ENGINE)
spec = importlib.util.spec_from_loader("voice_type", loader)
vt = importlib.util.module_from_spec(spec)
sys.dont_write_bytecode = True
loader.exec_module(vt)

RATE = 16000


# ---- sounds ---------------------------------------------------------------------------------
def pcm(samples):
    return array.array("h", [max(-32768, min(32767, int(v))) for v in samples]).tobytes()


def voice(ms, pitch=140, level=6000):
    """Something voice-like: a pitch with overtones up to 3 kHz (like a vowel)."""
    n = RATE * ms // 1000
    out = []
    for i in range(n):
        t = i / RATE
        f = pitch * (1 + 0.03 * math.sin(2 * math.pi * 3 * t))          # the pitch moves a little, as in speech
        v = sum(math.sin(2 * math.pi * k * f * t) / k * (2.0 if 500 < k * pitch < 1400 else 1.0)
                for k in range(1, int(3000 / pitch)))
        out.append(level * v / 3)
    return pcm(out)


def silence(ms):
    return b"\0\0" * (RATE * ms // 1000)


def hiss(ms, level=6000, seed=1):
    rnd = random.Random(seed)
    return pcm(rnd.uniform(-level, level) for _ in range(RATE * ms // 1000))


def hum(ms, level=8000):
    return pcm(level * math.sin(2 * math.pi * 100 * i / RATE) for i in range(RATE * ms // 1000))


def clicks(ms, seed=2):
    rnd = random.Random(seed)
    s = [0.0] * (RATE * ms // 1000)
    for _ in range(ms // 150):
        p = rnd.randrange(0, len(s) - 300)
        for i in range(300):
            s[p + i] += 20000 * math.exp(-i / 40) * rnd.uniform(-1, 1)
    return pcm(s)


def frames(data):
    return [data[i:i + vt.BYTES_PER_FRAME] for i in range(0, len(data) - vt.BYTES_PER_FRAME + 1, vt.BYTES_PER_FRAME)]


# ---- pure functions -------------------------------------------------------------------------
class FakeText(unittest.TestCase):
    def test_groups(self):
        for t in ("Thanks for watching!", "you", "The End", "Blank audio", ".", "Please subscribe.", "So",
                  "Sous-titrage Soci\u00e9t\u00e9 Radio-Canada"):
            self.assertEqual(vt.fake_group(t), "never", t)
        for t in ("Thank you.", "Thank you very much.", "Thank you. Thank you. Thank you."):
            self.assertEqual(vt.fake_group(t), "strict", t)
        for t in ("Yes.", "No", "Okay.", "OK", "Thanks.", "Bye.", "Yeah", "No. No."):
            self.assertEqual(vt.fake_group(t), "soft", t)
        for t in ("Yes, I think so.", "Thank you for the report.", "No problem", "Enter.", "New line."):
            self.assertIsNone(vt.fake_group(t), t)

    def test_voice_evidence(self):
        total, longest = vt.voice_evidence(silence(200) + voice(400) + silence(200))
        self.assertGreaterEqual(total, 300)
        self.assertGreaterEqual(longest, 200)
        for name, sound in (("hiss", hiss(1500)), ("hum", hum(1500)), ("clicks", clicks(1500)), ("silence", silence(1500))):
            self.assertLess(vt.voice_evidence(sound)[0], vt.ANY_VOICE_MS, name)
        self.assertGreaterEqual(vt.voice_evidence(voice(2000), 60)[0], 60)      # early exit still says yes

    def test_short_words_need_a_real_voice(self):
        spoken = silence(300) + voice(350) + silence(300)
        for word in ("Yes.", "No.", "Okay.", "Thanks.", "Thank you."):
            self.assertTrue(vt.keep_phrase(word, spoken)[0], word)
            self.assertTrue(vt.keep_phrase(word, spoken, word_p=0.8)[0], word)
        for name, noise in (("hiss", hiss(1200)), ("hum", hum(1200)), ("clicks", clicks(1200)), ("silence", silence(1200))):
            for word in ("Yes.", "Okay.", "Thank you.", "Thank you. Thank you."):
                self.assertFalse(vt.keep_phrase(word, noise)[0], f"{word} on {name}")

    def test_thank_you_is_strictest(self):
        short = silence(300) + voice(150) + silence(300)             # enough for "yes", not for "thank you"
        self.assertTrue(vt.keep_phrase("Yes.", short)[0])
        self.assertFalse(vt.keep_phrase("Thank you.", short)[0])
        spoken = silence(300) + voice(400) + silence(300)
        self.assertTrue(vt.keep_phrase("Yes.", spoken, word_p=0.45)[0])
        self.assertFalse(vt.keep_phrase("Thank you.", spoken, word_p=0.45)[0])   # Whisper was guessing
        self.assertFalse(vt.keep_phrase("Yes.", spoken, word_p=0.2)[0])

    def test_never_group_is_dropped_even_with_a_voice(self):
        spoken = voice(600)
        for t in ("Thanks for watching!", "you", "The end."):
            self.assertFalse(vt.keep_phrase(t, spoken, word_p=0.99)[0], t)
        self.assertTrue(vt.keep_phrase("Send the report today.", hiss(500))[0])   # normal text is not judged here


class Commands(unittest.TestCase):
    def test_whole_phrase_only(self):
        self.assertEqual(vt.command_for("New line."), "line")
        self.assertEqual(vt.command_for("new paragraph"), "paragraph")
        self.assertEqual(vt.command_for("Scratch that!"), "undo")
        self.assertEqual(vt.command_for("Enter."), "submit")
        self.assertEqual(vt.command_for(" ENTER "), "submit")
        for t in ("Send.", "send", "Done!", "done"):
            self.assertEqual(vt.command_for(t), "submit", t)
        for t in ("Enter your name", "Press the enter key", "Enter. Enter.", "enter enter", "Start a new line here",
                  "scratch that idea", "center", "Intel.",
                  "Send it to them", "I am done", "Well done.", "Done, done"):
            self.assertIsNone(vt.command_for(t), t)

    def test_copy(self):
        for t in ("Copy.", "copy", "Copy that.", "Copy it.", "Copy this."):
            self.assertEqual(vt.command_for(t), "copy", t)
        for t in ("Copy the link.", "a hard copy", "Copy and paste."):
            self.assertIsNone(vt.command_for(t), t)

    def test_undo_and_select_all(self):
        for t in ("Undo.", "undo", "Undo that.", "Restore.", "Restore it."):
            self.assertEqual(vt.command_for(t), "restore", t)
        for t in ("Select all.", "select all", "Select everything."):
            self.assertEqual(vt.command_for(t), "select", t)
        for t in ("Undo the last change.", "Restore the backup.", "Select all the files.", "Select."):
            self.assertIsNone(vt.command_for(t), t)

    def test_paste(self):
        for t in ("Paste.", "paste", "Paste that.", "Paste it.", "Paste here."):
            self.assertEqual(vt.command_for(t), "paste", t)
        for t in ("Paste the link here.", "tomato paste", "Copy and paste."):
            self.assertIsNone(vt.command_for(t), t)

    def test_stop_listening(self):
        for t in ("Stop listening.", "stop listening", "Stop dictation.", "Stop voice typing.", "Stop typing."):
            self.assertEqual(vt.command_for(t), "stop", t)
        for t in ("Stop.", "Stop it.", "Please stop listening to him.", "Stop listening to music.", "Don't stop typing."):
            self.assertIsNone(vt.command_for(t), t)

    def test_clear(self):
        for t, want in (("Clear.", "1"), ("clear one", "1"), ("Clear two.", "2"), ("Clear 2", "2"), ("Clear to.", "2"),
                        ("Clear, too.", "2"), ("Clear three", "3"), ("Clear 3 words.", "3"), ("clear four", "4"),
                        ("Clear for.", "4"), ("Clear the last two words.", "2"), ("clear last word", "1"),
                        ("Clear, clear.", "2"), ("Clear 10.", "10"),
                        ("Clear all.", "all"), ("clear everything", "all"), ("Clear all the text.", "all")):
            self.assertEqual(vt.command_for(t), "clear " + want, t)
        for t in ("Clear the table", "It is clear.", "Clear all the data", "all clear", "Clear 0", "Clear 999",
                  "Nuclear", "clear skies", "Clear two of them"):
            self.assertIsNone(vt.command_for(t), t)

    def test_history_after_clear(self):
        self.assertEqual(vt.clear_history(["Hello there.", "How are you?"], "1"), ["Hello there.", "How are"])
        self.assertEqual(vt.clear_history(["Hello there.", "How are you?"], "4"), ["Hello"])
        self.assertEqual(vt.clear_history(["Hello there."], "9"), [])
        self.assertEqual(vt.clear_history(["Hello there.", "a"], "all"), [])


@unittest.skipUnless(shutil.which("gjs") or shutil.which("node"), "needs gjs or node")
class TakeBack(unittest.TestCase):
    """takeback.js: which characters the extension deletes for "clear"."""
    def take(self, entries, what, before=None, win="w"):
        """(characters deleted, what stays of the dictated text, space before the next phrase?, words, typed again)"""
        with open(os.path.join(REPO, "gnome-extension", "aux-mic-enhance@local", "takeback.js")) as f:
            js = f.read().replace("export function", "function")
        show = "console.log" if shutil.which("node") else "print"
        js += f"\n{show}(JSON.stringify(takeBack({json.dumps(entries)}, {json.dumps(win)}, {json.dumps(what)}, {json.dumps(before)})));"
        cmd = ["node", "-e", js] if shutil.which("node") else ["gjs", "-c", js]
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=20)
        self.assertEqual(p.returncode, 0, p.stderr)
        r = json.loads(p.stdout)
        return r["chars"], "".join(e["text"] for e in r["rest"]), r["needSpace"], r["words"], r["retype"]

    @staticmethod
    def e(text, space=True, win="w", **more):
        return {"win": win, "text": text, "needSpace": space, **more}

    def test_words_dictated_or_typed_by_hand(self):
        two = [self.e("Hello there.", False), self.e(" How are you?")]
        full = "Hello there. How are you?"
        self.assertEqual(self.take(two, 1, full), (5, "Hello there. How are", True, 0, ""))
        self.assertEqual(self.take(two, 3, full), (13, "Hello there.", True, 0, ""))
        self.assertEqual(self.take(two, 99, full), (25, "", False, 0, ""))
        self.assertEqual(self.take(two, 1, full + " by hand"), (5, full, True, 0, ""))
        self.assertEqual(self.take(two, 3, full + " by hand"), (13, "Hello there. How are", True, 0, ""))
        self.assertEqual(self.take([], 2, "only typed by hand"), (8, "", True, 0, ""))
        self.assertEqual(self.take([], 1, "one\ntwo"), (3, "", False, 0, ""))
        self.assertEqual(self.take([], 1, ""), (0, "", False, 0, ""))
        self.assertEqual(self.take([], 1, "hi \U0001F600")[0], 2)

    def test_clear_all_takes_only_dictated_text(self):
        two = [self.e("Hello there.", False), self.e(" How are you?")]
        full = "Hello there. How are you?"
        self.assertEqual(self.take(two, "all", full), (25, "", False, 0, ""))
        self.assertEqual(self.take(two, "all", "Dear all, " + full), (25, "", False, 0, ""))
        self.assertEqual(self.take(two, "all", "Dear " + full + " by hand"), (33, "", True, 0, "by hand"))
        self.assertEqual(self.take(two, "all", "Hello there. and How are you?!"), (30, "", True, 0, "and!"))
        self.assertEqual(self.take(two, "all", "everything was changed"), (0, "", None, 0, ""))
        self.assertEqual(self.take([], "all", "typed by hand"), (0, "", None, 0, ""))

    def test_same_words_typed_by_hand_stay(self):
        yes = [self.e("Yes", False, at=0)]
        self.assertEqual(self.take(yes, "all", "Yes and Yes"), (11, "", True, 0, "and Yes"))

    def test_scratch_that(self):
        two = [self.e("One.", False), self.e(" Two.")]
        self.assertEqual(self.take(two, "last", "One. Two."), (5, "One.", True, 0, ""))
        self.assertEqual(self.take(two, "last", "One. Two. hand"), (10, "One.", True, 0, " hand"))
        self.assertEqual(self.take(two, "last"), (5, "One.", True, 0, ""))

    def test_text_longer_than_apps_tell(self):
        long = [self.e("a" * 3000, False), self.e(" " + "b" * 3000)]
        self.assertEqual(self.take(long, "all", "a" * 999 + " " + "b" * 3000), (6001, "", False, 0, ""))
        self.assertEqual(self.take(long, "last", "b" * 2500), (3001, "a" * 3000, True, 0, ""))
        self.assertEqual(self.take(long, "last", "a" * 999 + " " + "b" * 3000 + " hand"), (3006, "a" * 3000, True, 0, " hand"))

    def test_app_does_not_tell_its_text(self):
        two = [self.e("Hello there.", False), self.e(" How are you?")]
        self.assertEqual(self.take(two, 2), (0, "Hello there. How ", False, 2, ""))
        self.assertEqual(self.take([], 2), (0, "", False, 2, ""))
        self.assertEqual(self.take(two, "all"), (25, "", False, 0, ""))

    def put_back(self, before, after, removed, now, same=True, space=True):
        with open(os.path.join(REPO, "gnome-extension", "aux-mic-enhance@local", "takeback.js")) as f:
            js = f.read().replace("export function", "function")
        show = "console.log" if shutil.which("node") else "print"
        step = {"before": before, "after": after, "removed": removed}
        js += f"\n{show}(JSON.stringify(putBack({', '.join(json.dumps(x) for x in (step, same, now, space))})));"
        cmd = ["node", "-e", js] if shutil.which("node") else ["gjs", "-c", js]
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=20)
        self.assertEqual(p.returncode, 0, p.stderr)
        r = json.loads(p.stdout)
        return r["chars"], r["text"], r["exact"]

    def test_put_back(self):
        self.assertEqual(self.put_back("one two three", "one", " two three", "one"), (0, " two three", True))
        # the hand-typed words between the dictated ones go back to their place
        self.assertEqual(self.put_back("Dear how are you thanks", "Dear thanks", "how are you", "Dear thanks"),
                         (6, "how are you thanks", True))
        # something was written since: the words are added at the cursor
        self.assertEqual(self.put_back("one two", "one", " two", "one more"), (0, " two", False))
        self.assertEqual(self.put_back("one two", "one", " two", "one more "), (0, "two", False))
        self.assertEqual(self.put_back("one two", "", "one two", "new"), (0, " one two", False))
        # an emoji is never cut in half
        self.assertEqual(self.put_back("\U0001F600", "\U0001F601", "", "\U0001F601"), (1, "\U0001F600", True))
        # an app that does not tell its text
        self.assertEqual(self.put_back(None, None, " two", None), (0, " two", True))
        self.assertEqual(self.put_back(None, None, " two", None, same=False, space=False), (0, "two", False))

    def test_only_this_window(self):
        t = [self.e("secret", False, "other"), self.e("mine", False)]
        self.assertEqual(self.take(t, "all")[:2], (4, "secret"))
        self.assertEqual(self.take(t, "all", None, "third")[:2], (0, "secretmine"))
        self.assertEqual(self.take(t, 5, "mine")[:2], (4, "secret"))
        self.assertEqual(self.take(t, 1, None, None)[3], 0)


class Fixes(unittest.TestCase):
    def fixes(self, text):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "f.txt")
            with open(p, "w") as f:
                f.write(text)
            return vt.load_fixes(p)

    def test_whole_words_any_capitals(self):
        f = self.fixes("# mine\nget hub = GitHub\npipe wire=PipeWire   # sound\n")
        for heard, typed in (("Push it to get hub.", "Push it to GitHub."), ("Get Hub is down", "GitHub is down"),
                             ("the get-hub page, pipe  wire", "the GitHub page, PipeWire"),
                             ("I get hubs and widget hub", "I get hubs and widget hub")):
            self.assertEqual(vt.apply_fixes(heard, f), typed)

    def test_longest_first_and_only_once(self):
        f = self.fixes("cloud = Claude\ncloud code = Claude Code\nclaude = X\n")
        self.assertEqual(vt.apply_fixes("Cloud code in the cloud", f), "Claude Code in the Claude")

    def test_special_characters(self):
        f = self.fixes("c sharp = C#\nc++ = C \\1 plus\ndon't no = don't know\n")
        self.assertEqual(vt.apply_fixes("C sharp and c++, I don\u2019t no", f), "C# and C \\1 plus, I don't know")

    def test_vowel_signs_are_part_of_the_word(self):
        f = self.fixes("\u0995\u09b0 = X\n\u0917\u093f\u091f \u0939\u092c = GitHub\n")
        self.assertEqual(vt.apply_fixes("\u0995\u09b0\u09bf \u0995\u09b0\u0964", f), "\u0995\u09b0\u09bf X\u0964")
        self.assertEqual(vt.apply_fixes("\u0917\u093f\u091f \u0939\u092c \u092a\u0930", f), "GitHub \u092a\u0930")

    def test_bad_lines_and_no_file(self):
        self.assertEqual(vt.apply_fixes("a b", self.fixes("just words\n= x\na =\n... = y\n")), "a b")
        self.assertEqual(vt.load_fixes("/nonexistent/f.txt"), {})
        self.assertEqual(vt.apply_fixes("same", {}), "same")


class Hint(unittest.TestCase):
    def test_words_file(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "w.txt")
            with open(p, "w") as f:
                f.write("# my words\nPipeWire\n\nKubernetes  # cluster\nPipeWire\n" + "\n".join(f"word{i:03d}xxxxxxxx" for i in range(100)))
            words = vt.load_words(p)
            self.assertTrue(words.startswith("PipeWire, Kubernetes, word000"))
            self.assertLessEqual(len(words), vt.WORDS_MAX + 1)
            self.assertEqual(vt.load_words(os.path.join(d, "missing.txt")), "")

    def test_prompt_is_capped(self):
        p = vt.build_prompt("A, B.", "word " * 200)
        self.assertLessEqual(len(p), 6 + vt.PREVIOUS_MAX)
        self.assertTrue(p.startswith("A, B. word"))
        self.assertEqual(vt.build_prompt("", ""), "")

    def test_echo_of_the_prompt(self):
        prompt = "PipeWire, Kubernetes. I asked him to send the report yesterday."
        self.assertTrue(vt.echoes_prompt("I asked him to send the report.", prompt))
        self.assertTrue(vt.echoes_prompt("Kubernetes", prompt))
        self.assertFalse(vt.echoes_prompt("He sent the report this morning.", prompt))
        self.assertFalse(vt.echoes_prompt("", prompt))

    def test_clean_text(self):
        self.assertEqual(vt.clean_text(" [BLANK_AUDIO]  Hello \n (music) there "), "Hello there")
        self.assertEqual(vt.clean_text("It’s “fine” — really…"), "It's \"fine\" - really...")

    def test_only_descriptions_of_sounds_are_removed(self):
        for t in ("Call print(x) twice.", "The array a[0] is empty.", "It costs 50 (fifty) rupees.", "Use [square] brackets.",
                  "Sound(1) and noise[2] are names.", "He left (speaking of which, call him)."):
            self.assertEqual(vt.clean_text(t), t)
        for t in (" [BLANK_AUDIO]", "(upbeat music)", "[Music] (applause)", "(speaking in foreign language).", "[inaudible]", "[ Silence ]"):
            self.assertEqual(vt.clean_text(t), "", t)
        self.assertEqual(vt.clean_text("Hello. [Music]"), "Hello.")
        self.assertEqual(vt.clean_text("Hello (laughs) there."), "Hello there.")


class Diagnostics(unittest.TestCase):
    LIST = ("ggml_vulkan: Found 2 Vulkan devices:\n"
            "ggml_vulkan: 0 = AMD Radeon Graphics (RADV RENOIR) (radv) | uma: 1 | fp16: 1\n"
            "ggml_vulkan: 1 = NVIDIA GeForce RTX 3050 Ti Laptop GPU (NVIDIA) | uma: 0 | fp16: 1\n")

    def tr(self, dev):
        cfg = {"WHISPER_DIR": "/nonexistent", "WHISPER_DEVICE": dev, "VOICE_SERVER": "0", "VOICE_SERVER_PORT": "8178",
               "VOICE_WORDS_FILE": "/nonexistent", "VOICE_PROMPT": "0", "VOICE_COMMANDS": "1", "VOICE_NEED_VOICE": "1",
               "VOICE_NEWLINE_KEY": "shift-enter", "VOICE_LANG": "en", "WHISPER_MODEL": ""}
        return vt.Transcriber(cfg)

    def test_gpu_names(self):
        self.assertEqual(vt.gpu_names(self.LIST), [("0", "AMD Radeon Graphics"), ("1", "NVIDIA GeForce RTX 3050 Ti Laptop GPU")])

    def test_wrong_gpu_number(self):
        gpus = vt.gpu_names(self.LIST)
        self.assertIsNone(self.tr("1").gpu_problem(gpus))
        self.assertIsNone(self.tr("cpu").gpu_problem(gpus))
        self.assertIsNone(self.tr("3").gpu_problem(None))                      # can't tell: say nothing
        msg = self.tr("3").gpu_problem(gpus)
        self.assertIn("WHISPER_DEVICE=3 is not a GPU of this computer", msg)
        self.assertIn("1 = NVIDIA GeForce RTX 3050 Ti Laptop GPU", msg)
        self.assertIn("WHISPER_DEVICE=cpu", self.tr("0").gpu_problem([]))

    def test_changed_model_restarts_the_server(self):
        # a stand-in "server" process whose command line shows the model and GPU it was started with
        child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(20)", "-m", "/models/old.bin", "-dev", "1"])
        real_run = vt.subprocess.run
        vt.subprocess.run = lambda *a, **k: subprocess.CompletedProcess(a, 0, stdout=f"{child.pid}\n", stderr="")
        try:
            same, other_model, other_gpu = self.tr("1"), self.tr("1"), self.tr("0")
            same.cfg["WHISPER_MODEL"] = "/models/old.bin"
            other_model.cfg["WHISPER_MODEL"] = "/models/new.bin"
            other_gpu.cfg["WHISPER_MODEL"] = "/models/old.bin"
            self.assertTrue(same.server_matches())
            self.assertFalse(other_model.server_matches())
            self.assertFalse(other_gpu.server_matches())
        finally:
            vt.subprocess.run = real_run
            child.kill(); child.wait()

    def test_server_answer(self):
        body = json.dumps({"text": " Yes.\n", "segments": [{"words": [
            {"word": " Yes", "probability": 0.65}, {"word": ".", "probability": 0.5}]}]})
        self.assertEqual(vt.Transcriber.read_server(body), (" Yes.\n", 0.65))
        self.assertEqual(vt.Transcriber.read_server(" plain text\n"), (" plain text\n", None))
        with self.assertRaises(vt.WhisperError):
            vt.Transcriber.read_server('{"error": "no audio"}')


class Settings(unittest.TestCase):
    def test_defaults_and_mistakes(self):
        with tempfile.TemporaryDirectory() as home:
            os.makedirs(os.path.join(home, ".config"))
            with open(os.path.join(home, ".config", "voice-type.conf"), "w") as f:
                f.write('# comment\nWHISPER_DIR="$HOME/w"\nVOICE_PAUSE_MS = abc\nVOICE_LANG=en\n')
            old = dict(os.environ)
            try:
                for k in list(os.environ):
                    if k.startswith(("VOICE_", "WHISPER_")):
                        del os.environ[k]
                os.environ["HOME"] = home
                cfg = vt.load_settings()
            finally:
                os.environ.clear()
                os.environ.update(old)
            self.assertEqual(cfg["WHISPER_DIR"], home + "/w")
            self.assertEqual(cfg["VOICE_MIC_LINGER_S"], "0")
            self.assertEqual(cfg["VOICE_NEWLINE_KEY"], "shift-enter")
            self.assertEqual(vt.number(cfg, "VOICE_PAUSE_MS", 700), 700.0)      # "abc" does not crash it
            self.assertEqual(vt.number(cfg, "VOICE_IDLE_STOP_S", 60), 60.0)

    def test_an_odd_character_does_not_make_a_file_unreadable(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "list.txt")
            with open(path, "wb") as f:
                f.write(b"\xef\xbb\xbfPipeWire\ncaf\xe9\nget hub = GitHub\n")          # a Windows editor: BOM, Latin-1
            self.assertEqual(vt.read_lines(path)[0], "PipeWire")
            self.assertEqual(vt.list_words(path, 1000)[0], "PipeWire")
            self.assertEqual(vt.load_fixes(path), {"get hub": "GitHub"})


class Cutting(unittest.TestCase):
    def run_seg(self, data, **kw):
        seg, events = vt.Segmenter(**kw), []
        for f in frames(data):
            events += seg.feed(f)
        return seg, events + seg.flush()

    def test_one_phrase(self):
        seg, ev = self.run_seg(silence(600) + voice(900) + silence(1200))
        self.assertEqual([e[0] for e in ev], ["ready", "phrase"])
        self.assertGreater(ev[1][2], 0.9)                       # the phrase with some silence around it
        self.assertLess(ev[1][2], 2.2)

    def test_two_phrases_and_a_click(self):
        click = pcm([20000] * 200) + silence(20)
        seg, ev = self.run_seg(silence(600) + voice(700) + silence(1000) + click + silence(1000) + voice(700) + silence(1000))
        self.assertEqual([e[0] for e in ev], ["ready", "phrase", "phrase"])

    def test_quiet_sound_is_ignored(self):
        seg, ev = self.run_seg(silence(600) + voice(900, level=120) + silence(1200))
        self.assertEqual([e[0] for e in ev], ["ready"])

    def test_quiet_speech_is_kept(self):
        # the enhanced mic can give speech at only -38 to -43 dB; it must not be thrown away as noise
        seg, events = self.run_seg(silence(600) + voice(1500, level=600) + silence(1300))
        self.assertEqual([e[0] for e in events].count("phrase"), 1)

    def test_switch_on_pop(self):
        seg, ev = self.run_seg(hum(400, level=20000) + silence(500) + voice(800) + silence(1000))
        self.assertEqual([e[0] for e in ev], ["ready", "phrase"])        # the pop itself is not a phrase
        loud_forever = self.run_seg(hiss(4000, level=20000))[0]
        self.assertTrue(loud_forever.ready)                              # gives up waiting after 3 s

    @staticmethod
    def places(data, phrases):
        """Where each phrase is in the recording: [(first byte, last byte)]."""
        out, at = [], 0
        for p in phrases:
            at = data.index(p, max(0, at - len(p)))
            out.append((at, at + len(p)))
        return out

    def test_long_speech_is_cut_between_two_words(self):
        # 40 s of speech with short gaps between the words, and a slightly longer one (240 ms) now and then
        word, rnd = [], random.Random(5)
        for i in range(90):
            word.append(hiss(390, level=5000 + rnd.randrange(3000), seed=i) + silence(240 if i % 9 == 8 else 30))
        data = silence(600) + b"".join(word) + silence(1000)
        phrases = [e[1] for e in self.run_seg(data)[1] if e[0] == "phrase"]
        self.assertGreaterEqual(len(phrases), 2)
        places = self.places(data, phrases)
        for (_, end), (start, _) in zip(places, places[1:]):
            self.assertEqual(start, end, "nothing is lost and nothing is in two phrases")
            self.assertLess(vt.db(array.array("h", data[end - 1920:end])), -60, "the cut is in a gap, not in a word")
        self.assertLessEqual(max(len(p) for p in phrases), 25 * RATE * 2)

    def test_speech_without_any_pause_is_cut_at_the_quietest_spot(self):
        # 40 s without a gap that counts as a pause: only 60 ms, all 700 ms
        data = silence(600) + b"".join(hiss(640, seed=i) + silence(60) for i in range(58)) + silence(1000)
        phrases = [e[1] for e in self.run_seg(data)[1] if e[0] == "phrase"]
        self.assertEqual(len(phrases), 2)
        (_, end), (start, _) = self.places(data, phrases)
        self.assertEqual(start, end, "nothing is lost and nothing is in two phrases")
        self.assertLess(vt.db(array.array("h", data[end - 640:end + 640])), -20, "the cut is next to a gap")
        self.assertIn(hiss(640, seed=57)[-3200:], phrases[1], "and the last word is there")
        # Google's live connection has heard the sound already: no carrying over, but longer phrases
        phrases = [e[1] for e in self.run_seg(data, max_s=60, split=False)[1] if e[0] == "phrase"]
        self.assertEqual(len(phrases), 1)

    def test_no_sound_is_in_two_phrases(self):
        # with a short pause setting the 300 ms before a phrase used to reach back into the one before it
        data = silence(600) + b"".join(hiss(600, seed=i) + silence(180) for i in range(4)) + silence(600)
        phrases = [e[1] for e in self.run_seg(data, pause_ms=150)[1] if e[0] == "phrase"]
        self.assertEqual(len(phrases), 4)
        places = self.places(data, phrases)
        for (_, end), (start, _) in zip(places, places[1:]):
            self.assertGreaterEqual(start, end)

    def test_a_click_does_not_cost_the_start_of_the_next_phrase(self):
        click = pcm([20000] * 200) + silence(20)
        spoken = hiss(700, seed=9)
        data = silence(600) + click + silence(690) + spoken + silence(1000)
        phrase = [e[1] for e in self.run_seg(data)[1] if e[0] == "phrase"][-1]
        self.assertGreaterEqual(phrase.index(spoken[:3200]), 2 * RATE // 5, "at least 200 ms before the first word")

    def test_phrase_being_spoken_at_stop(self):
        seg, ev = self.run_seg(silence(600) + voice(900))
        self.assertEqual([e[0] for e in ev], ["ready", "phrase"])


# ---- the whole engine with stand-in programs ------------------------------------------------------
STUBS = {
    "systemctl": r'''
        #!/bin/sh
        echo "systemctl $*" >> "$STUB_LOG"
        case "$*" in
          *"is-active --quiet aux-mic-enhanced"*) [ -e "$STUB_STATE/enhance-on" ] ;;
          *"is-active --quiet voice-type-mic-linger"*) [ -e "$STUB_STATE/linger-on" ] ;;
          *"stop voice-type-mic-linger"*) rm -f "$STUB_STATE/linger-on" ;;
          *"is-active voice-type-server"*) echo inactive; exit 3 ;;
          *"show -p MainPID"*) echo 0 ;;
        esac
    ''',
    "systemd-run": r'''
        #!/bin/sh
        echo "systemd-run $*" >> "$STUB_LOG"
        case "$*" in *"--unit=voice-type-mic-linger"*) : > "$STUB_STATE/linger-on" ;; esac
        exit 0
    ''',
    "aux-mic-toggle": r'''
        #!/bin/sh
        echo "aux-mic-toggle $* from_voice_type=${AUX_MIC_FROM_VOICE_TYPE:-} quiet=${AUX_MIC_QUIET:-}" >> "$STUB_LOG"
        sleep "${STUB_TOGGLE_SLEEP:-0.3}"
        if [ "$1" = on ]; then : > "$STUB_STATE/enhance-on"; else rm -f "$STUB_STATE/enhance-on"; fi
    ''',
    "pw-dump": r'''
        #!/bin/sh
        [ -e "$STUB_STATE/enhance-on" ] && echo '[{"info": {"props": {"node.name": "aux_mic_enhanced"}}}]' || echo '[]'
    ''',
    "pw-link": r'''
        #!/bin/sh
        [ -e "$STUB_STATE/meeting" ] && printf 'aux_mic_enhanced:capture_MONO\n  |-> Google Meet:input_MONO\n'
        exit 0
    ''',
    "pw-record": r'''
        #!/usr/bin/env python3
        # stands in for the microphone: plays $STUB_AUDIO (if any) at real speed, then silence for ever
        import os, signal, sys, time, wave
        def log(line):
            with open(os.environ["STUB_LOG"], "a") as f:
                f.write(line + "\n")
        def end(*_):
            log(f"recorder ended after {pos / 32000:.2f} s of sound at {time.time():.3f}")
            os._exit(0)
        pos = 0
        signal.signal(signal.SIGTERM, end)
        log("pw-record " + " ".join(sys.argv[1:]))
        data = b""
        if os.environ.get("STUB_AUDIO"):
            w = wave.open(os.environ["STUB_AUDIO"]); data = w.readframes(w.getnframes())
        out = sys.stdout.buffer
        while True:
            chunk = data[pos:pos + 960] or b"\0" * 960
            pos += 960
            out.write(chunk.ljust(960, b"\0")); out.flush()
            time.sleep(0.03 / float(os.environ.get("STUB_SPEED", "1")))
    ''',
    "ss": "#!/bin/sh\nexit 0\n",
    "journalctl": "#!/bin/sh\necho 'whisper-server: failed to start'\n",
    "notify-send": '#!/bin/sh\necho "notify-send $*" >> "$STUB_LOG"\n',
}
WHISPER_CLI = r'''
    #!/bin/sh
    # stands in for whisper-cli: "hears" whatever $STUB_HEARS says; a "|" separates what it hears in the 1st, 2nd, ... phrase
    for wav; do :; done
    echo "whisper-cli $*" >> "$STUB_LOG"
    echo "heard $(( ($(wc -c < "$wav") - 44) / 32 )) ms" >> "$STUB_LOG"
    [ -n "${STUB_CLI_FAIL:-}" ] && { echo "error: failed to initialize whisper context" >&2; exit 3; }
    sleep "${STUB_CLI_SLEEP:-0}"
    n=$(grep -c '^whisper-cli' "$STUB_LOG")
    text=$(printf '%s' "${STUB_HEARS:-Hello world.}" | cut -d'|' -f"$n")
    printf '%s\n' "$text"
'''


def write_exe(path, text):
    with open(path, "w") as f:
        f.write(textwrap.dedent(text).lstrip())
    os.chmod(path, os.stat(path).st_mode | stat.S_IXUSR)


def write_wav(path, data):
    with wave.open(path, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(RATE); w.writeframes(data)


class FakeServer:
    """A stand-in whisper-server: answers like the real one and remembers what it was sent."""

    def __init__(self, hears="Hello from the server.", word_p=0.9, fails=None):
        self.requests, self.hears, self.word_p = [], hears, word_p
        owner = self

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                self.send_response(200); self.end_headers(); self.wfile.write(b"<html>Whisper.cpp Server</html>")

            def do_POST(self):
                body = self.rfile.read(int(self.headers["Content-Length"])).split(b"RIFF")[0].decode("utf-8", "replace")
                owner.requests.append(body)
                if fails and fails(body):                # as the real one when the GPU is full
                    self.send_response(500); self.end_headers(); self.wfile.write(b'{"error":"failed to process audio"}')
                    return
                heard = owner.hears(body) if callable(owner.hears) else owner.hears
                answer = json.dumps({"text": " " + heard, "segments": [{"words": [
                    {"word": " " + heard.split()[0], "probability": owner.word_p}]}]}) if heard else json.dumps({"text": "", "segments": []})
                self.send_response(200); self.end_headers(); self.wfile.write(answer.encode())

        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown(); self.httpd.server_close()


class FakeGemini:
    """A stand-in for Google: remembers (path, key, body) and answers like the real one."""

    def __init__(self, text="\u0986\u09ae\u09bf GitHub \u098f\u0964", codes=()):
        self.requests, codes, owner = [], list(codes), self

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def answer(self, body):
                owner.requests.append((self.path, self.headers["x-goog-api-key"], body))
                code = codes.pop(0) if codes else 200
                if code == "cut off":                    # the connection breaks in the middle of the answer
                    self.send_response(200); self.send_header("Content-Length", "500"); self.end_headers()
                    self.wfile.write(b'{"steps": ['); return
                reply = {"steps": [{"type": "model_output", "content": [{"type": "text", "text": text}]}]} if text else {"steps": []}
                if code != 200:
                    reply = {"error": {"code": code, "message": "no"}}
                self.send_response(code); self.end_headers(); self.wfile.write(json.dumps(reply).encode())

            def do_GET(self):
                self.answer(None)

            def do_POST(self):
                self.answer(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))

        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown(); self.httpd.server_close()


class FakeLive:
    """A stand-in for Gemini Transcribe Live over a real (unencrypted) WebSocket."""

    def __init__(self, text="New line.", fail=None):
        self.text, self.fail, self.setups, self.turns, self.keys = text, fail, [], [], []
        self.sock = socket.create_server(("127.0.0.1", 0))
        self.url = f"ws://127.0.0.1:{self.sock.getsockname()[1]}/live"
        threading.Thread(target=self.accept, daemon=True).start()

    def accept(self):
        while True:
            try:
                c, _ = self.sock.accept()
            except OSError:
                return
            threading.Thread(target=self.talk, args=(c,), daemon=True).start()

    def talk(self, c):
        f = c.makefile("rb")
        head = {}
        for line in iter(f.readline, b"\r\n"):
            k, _, v = line.decode().partition(":")
            head[k.lower()] = v.strip()
        self.keys.append(head["x-goog-api-key"])
        if self.fail == "refuse":
            c.sendall(b"HTTP/1.1 403 Forbidden\r\n\r\n"); c.close(); return
        accept = base64.b64encode(hashlib.sha1((head["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest())
        c.sendall(b"HTTP/1.1 101 Switching Protocols\r\nSec-WebSocket-Accept: " + accept + b"\r\n\r\n")

        def send(o):
            d = json.dumps(o).encode()
            c.sendall(b"\x81" + (bytes([len(d)]) if len(d) < 126 else b"\x7e" + struct.pack(">H", len(d))) + d)

        audio = finished = 0
        while True:
            h = f.read(2)
            if len(h) < 2:
                f.close(); c.close(); return
            n = h[1] & 127
            n = struct.unpack(">H", f.read(2))[0] if n == 126 else struct.unpack(">Q", f.read(8))[0] if n == 127 else n
            mask = f.read(4)
            m = json.loads(bytes(b ^ mask[i % 4] for i, b in enumerate(f.read(n))))
            if "setup" in m:
                self.setups.append(m["setup"]); send({"setupComplete": {}})
                continue
            m = m["realtimeInput"]
            if "activityStart" in m:
                audio = 0
            elif "audio" in m:
                first = not audio
                audio += len(base64.b64decode(m["audio"]["data"]))
                if first:
                    send({"serverContent": {"interimInputTranscription": {"text": self.text.split()[0]}}})
                if self.fail == "hang up":
                    c.shutdown(socket.SHUT_RDWR); c.close(); return
            elif "activityEnd" in m:
                self.turns.append(audio)
                if self.fail == "silent":
                    continue
                if self.fail == "no final text":
                    send({"serverContent": {"generationComplete": True}})
                    continue
                finished += 1
                if finished == 1:                        # like the real one: no text for later phrases of a connection
                    send({"serverContent": {"inputTranscription": {"text": self.text}}})
                    send({"serverContent": {"generationComplete": True}})
                send({"serverContent": {}, "voiceActivity": {"type": "ACTIVITY_END"}})

    def close(self):
        self.sock.close()


class Engine(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="voice-type-test-")
        self.home = os.path.join(self.dir, "home")
        self.bin = os.path.join(self.dir, "bin")
        self.state = os.path.join(self.dir, "state")
        self.whisper = os.path.join(self.dir, "whisper")
        self.log = os.path.join(self.dir, "log")
        for d in (self.home + "/.config", self.home + "/.local/bin", self.bin, self.state,
                  self.whisper + "/bin", self.whisper + "/models", self.dir + "/run"):
            os.makedirs(d)
        for name, text in STUBS.items():
            write_exe(os.path.join(self.bin, name), text)
        write_exe(self.whisper + "/bin/whisper-cli", WHISPER_CLI)
        open(self.whisper + "/models/ggml-test.bin", "w").close()
        open(self.log, "w").close()
        self.env = {
            "PATH": self.bin + ":/usr/bin:/bin", "HOME": self.home, "XDG_RUNTIME_DIR": self.dir + "/run",
            "STUB_LOG": self.log, "STUB_STATE": self.state, "WHISPER_DIR": self.whisper, "VOICE_SERVER": "0",
            "VOICE_IDLE_STOP_S": "0", "VOICE_WORDS_FILE": self.dir + "/words.txt", "LANG": "C.UTF-8",
        }
        # the stand-ins must be the ones that get run, never the real programs
        for name in STUBS:
            self.assertEqual(shutil.which(name, path=self.env["PATH"]), os.path.join(self.bin, name))
        self.procs = []

    def tearDown(self):
        for p in self.procs:
            if p.poll() is None:
                p.kill()
            p.wait()
            if p.stdout:
                p.stdout.close()
        subprocess.run(["pkill", "-f", os.path.join(self.bin, "pw-record")], check=False)
        shutil.rmtree(self.dir, ignore_errors=True)

    def start(self, *args, **env):
        p = subprocess.Popen([sys.executable, ENGINE, *args], env={**self.env, **env}, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, text=True)
        self.procs.append(p)
        return p

    def run_file(self, data, **env):
        path = os.path.join(self.dir, "in.wav")
        write_wav(path, data)
        p = self.start(VOICE_SOURCE="none", VOICE_INPUT_FILE=path, **env)
        out, _ = p.communicate(timeout=60)
        return p.returncode, out.splitlines()

    def logged(self):
        with open(self.log) as f:
            return f.read().splitlines()

    def wait_line(self, p, wanted, timeout=20):
        seen, end = [], time.time() + timeout
        while time.time() < end:
            line = p.stdout.readline()
            if not line:
                break
            seen.append(line.rstrip("\n"))
            if seen[-1] == wanted:
                return seen
        self.fail(f"never saw {wanted!r}; got {seen}")

    SPOKEN = silence(600) + voice(900) + silence(1300)
    NOISE = silence(600) + hiss(900) + silence(1300)

    # -- what is typed
    def test_a_phrase_is_typed(self):
        code, out = self.run_file(self.SPOKEN)
        self.assertEqual(code, 0)
        self.assertEqual(out[0], "STATUS starting")
        self.assertIn("TEXT Hello world.", out)
        self.assertEqual(out[-1], "STATUS stopped")
        self.assertFalse(os.listdir(self.dir + "/run"), "temporary sound files are removed")

    def test_noise_types_nothing_and_whisper_is_not_even_asked(self):
        code, out = self.run_file(self.NOISE, STUB_HEARS="Thank you.")
        self.assertEqual([l for l in out if not l.startswith("STATUS")], [])
        self.assertFalse([l for l in self.logged() if l.startswith("whisper-cli")])

    def test_made_up_text_on_noise_is_dropped(self):
        for hears in ("Thank you.", "Yes.", "Thanks for watching!", "Thank you. Thank you. Thank you."):
            code, out = self.run_file(self.NOISE, STUB_HEARS=hears, VOICE_NEED_VOICE="0")
            self.assertEqual([l for l in out if not l.startswith("STATUS")], [], hears)

    def test_short_words_really_spoken_are_typed(self):
        for hears in ("Yes.", "No.", "Okay.", "Thanks.", "Thank you."):
            code, out = self.run_file(self.SPOKEN, STUB_HEARS=hears)
            self.assertIn("TEXT " + hears, out)
        code, out = self.run_file(self.SPOKEN, STUB_HEARS="Thanks for watching!")
        self.assertEqual([l for l in out if l.startswith("TEXT")], [])

    def test_spoken_commands(self):
        for hears, line in (("New line.", "KEY shift-enter 1"), ("New paragraph.", "KEY shift-enter 2"),
                            ("Scratch that.", "UNDO"), ("Enter.", "SUBMIT"),
                            ("Clear.", "CLEAR 1"), ("Clear two.", "CLEAR 2"), ("Clear all.", "CLEAR all"),
                            ("Send.", "SUBMIT"), ("Done.", "SUBMIT"), ("Paste.", "PASTE"), ("Paste that.", "PASTE"),
                            ("Copy.", "COPY"), ("Copy that.", "COPY"),
                            ("Undo.", "RESTORE"), ("Restore.", "RESTORE"), ("Select all.", "SELECT")):
            code, out = self.run_file(self.SPOKEN, STUB_HEARS=hears)
            self.assertEqual([l for l in out if not l.startswith("STATUS")], [line], hears)
        code, out = self.run_file(self.SPOKEN, STUB_HEARS="New line.", VOICE_NEWLINE_KEY="enter")
        self.assertIn("KEY enter 1", out)

    def test_short_paste_is_obeyed(self):
        # "paste" is short and mostly hiss: a real one with little voice (100 ms, as measured) still pastes
        short = silence(600) + voice(100) + hiss(250, level=3000) + silence(1300)
        code, out = self.run_file(short, STUB_HEARS="Paste.", VOICE_MIN_SPEECH_MS="90")
        self.assertEqual([l for l in out if not l.startswith("STATUS")], ["PASTE"])
        # noise without voice never reaches Whisper: nothing
        code, out = self.run_file(self.NOISE, STUB_HEARS="Paste.")
        self.assertEqual([l for l in out if not l.startswith("STATUS")], [])

    def test_commands_can_be_switched_off(self):
        for hears in ("New line.", "Scratch that.", "Enter."):
            code, out = self.run_file(self.SPOKEN, STUB_HEARS=hears, VOICE_COMMANDS="0")
            self.assertEqual([l for l in out if not l.startswith("STATUS")], ["TEXT " + hears])

    def test_enter_only_as_the_whole_clearly_spoken_phrase(self):
        for hears in ("Enter your name.", "Press the enter key.", "Enter. Enter.", "Paste the link."):
            code, out = self.run_file(self.SPOKEN, STUB_HEARS=hears)
            self.assertEqual([l for l in out if not l.startswith("STATUS")], ["TEXT " + hears])
        # a blip that is too short to be a clearly spoken word: nothing at all happens
        blip = silence(600) + voice(150) + hiss(300, level=3000) + silence(1300)
        code, out = self.run_file(blip, STUB_HEARS="Enter.", VOICE_MIN_SPEECH_MS="90")
        self.assertEqual([l for l in out if not l.startswith("STATUS")], [])
        code, out = self.run_file(self.NOISE, STUB_HEARS="Enter.", VOICE_NEED_VOICE="0")
        self.assertEqual([l for l in out if not l.startswith("STATUS")], [])

    # -- failures are said, once, in one line
    def test_whisper_failure_is_reported(self):
        code, out = self.run_file(self.SPOKEN + self.SPOKEN, STUB_CLI_FAIL="1")
        errors = [l for l in out if l.startswith("ERROR")]
        self.assertEqual(len(errors), 1, out)
        self.assertIn("whisper-cli failed: error: failed to initialize whisper context", errors[0])
        self.assertIn("voice-type.conf", errors[0])
        self.assertEqual(out[-1], "STATUS stopped")

    def test_a_recorder_that_can_not_start_is_explained(self):
        os.remove(self.bin + "/pw-record")
        for tool in ("python3", "sleep", "rm", "sh", "env"):
            os.symlink(shutil.which(tool), f"{self.bin}/{tool}")
        p = self.start(PATH=self.bin)
        out = p.communicate(timeout=30)[0].splitlines()
        self.assertTrue([l for l in out if l.startswith("ERROR") and "pw-record" in l], out)
        self.assertFalse(os.path.exists(self.state + "/enhance-on"), "the mic is given back")

    def test_a_microphone_that_goes_away_is_explained(self):
        write_exe(self.bin + "/pw-record", "#!/bin/sh\nhead -c 32000 /dev/zero\necho 'error: connection lost' >&2\nexit 1\n")
        out = self.start().communicate(timeout=30)[0].splitlines()
        errors = [l for l in out if l.startswith("ERROR")]
        self.assertEqual(len(errors), 1, out)
        self.assertIn("connection lost", errors[0])
        self.assertEqual(out[-1], "STATUS stopped")

    def test_nothing_ends_it_without_a_word(self):
        p = self.start(XDG_RUNTIME_DIR=self.dir + "/nowhere")
        out = p.communicate(timeout=30)[0].splitlines()
        self.assertTrue(out[-1].startswith("ERROR "), out)

    def test_odd_characters_in_the_settings(self):
        with open(self.home + "/.config/voice-type.conf", "wb") as f:
            f.write(b"# caf\xe9\nVOICE_LANG=de\n")
        self.assertIn("TEXT Hello world.", self.run_file(self.SPOKEN)[1])
        self.assertTrue([l for l in self.logged() if l.startswith("whisper-cli") and " -l de " in l])

    def test_the_end_of_each_phrase_is_announced_at_once(self):
        # Whisper still works on the first phrase when the second one ends. The extension must know now, not later,
        # in which window it was said ("send" and "enter" only work there)
        path = os.path.join(self.dir, "mic.wav")
        write_wav(path, silence(600) + voice(700) + silence(900) + voice(700) + silence(900))
        p = self.start(STUB_AUDIO=path, STUB_CLI_SLEEP="2.5")
        self.wait_line(p, "TEXT Hello world.")
        lines = self.wait_line(p, "TEXT Hello world.")
        self.assertNotIn("STATUS spoken", lines, "the second phrase was announced before the first one was typed")
        code, out = self.run_file(self.SPOKEN * 3)
        self.assertEqual(out.count("STATUS spoken"), 3)
        for i, line in enumerate(out):                   # always before the work on it starts
            if line == "STATUS transcribing" and i > 1:
                self.assertGreaterEqual(out[:i].count("STATUS spoken"), out[2:i + 1].count("STATUS transcribing"))

    def test_help_and_wrong_options_never_open_the_microphone(self):
        for option, code in (("--help", 0), ("-h", 0), ("--version", 2), ("on", 2)):
            p = subprocess.run([sys.executable, ENGINE, option], env=self.env, capture_output=True, text=True, timeout=5)
            self.assertEqual(p.returncode, code, option)
            self.assertIn("voice-type", p.stdout + p.stderr)
        self.assertEqual(self.logged(), [])

    def test_stop_listening(self):
        path = os.path.join(self.dir, "mic.wav")
        write_wav(path, self.SPOKEN * 3)
        hears = "Hello world.|Stop listening.|Not for you."
        for env in ({"STUB_AUDIO": path, "STUB_SPEED": "4"}, {"VOICE_SOURCE": "none", "VOICE_INPUT_FILE": path}):
            open(self.log, "w").close()
            out = self.start(STUB_HEARS=hears, **env).communicate(timeout=30)[0].splitlines()
            self.assertEqual([l for l in out if not l.startswith("STATUS")], ["TEXT Hello world."], out)
            self.assertEqual(out[-1], "STATUS stopped")
            self.assertNotIn("STATUS timeout", out)
        code, out = self.run_file(self.SPOKEN, STUB_HEARS="Stop listening.", VOICE_COMMANDS="0")
        self.assertIn("TEXT Stop listening.", out)

    def test_missing_whisper(self):
        code, out = self.run_file(self.SPOKEN, WHISPER_DIR=self.dir + "/nowhere")
        self.assertEqual(code, 1)
        self.assertTrue(out[-1].startswith("ERROR whisper-cli not found"))

    def test_dead_server_is_noticed_at_once(self):
        write_exe(self.whisper + "/bin/whisper-server", "#!/bin/sh\nexit 1\n")
        t0 = time.time()
        code, out = self.run_file(self.SPOKEN, VOICE_SERVER="1", VOICE_SERVER_PORT="18999")
        self.assertLess(time.time() - t0, 15)                      # not the 60 s it used to wait
        self.assertTrue([l for l in out if l.startswith("ERROR whisper-server could not start")], out)
        self.assertIn("TEXT Hello world.", out)                    # and whisper-cli took over

    def test_wrong_gpu_number_is_explained(self):
        write_exe(self.whisper + "/bin/whisper-server", "#!/bin/sh\n"
                  "echo 'ggml_vulkan: 0 = Test GPU (TEST) | uma: 0 |'\n")
        code, out = self.run_file(self.SPOKEN, VOICE_SERVER="0", WHISPER_DEVICE="4")
        self.assertTrue([l for l in out if l.startswith("ERROR WHISPER_DEVICE=4 is not a GPU of this computer (0 = Test GPU)")], out)

    # -- the server: your words, the previous phrase, and no echo of them
    def with_server(self, server, data, **env):
        write_exe(self.whisper + "/bin/whisper-server", "#!/bin/sh\nexit 0\n")
        try:
            return self.run_file(data, VOICE_SERVER="1", VOICE_SERVER_PORT=str(server.port), **env)
        finally:
            server.close()

    def test_server_gets_words_and_previous_phrase(self):
        with open(self.dir + "/words.txt", "w") as f:
            f.write("Quorvex\n# comment\nZylphar\n")
        heard = iter(["First phrase here.", "Second phrase."])
        server = FakeServer(hears=lambda body: next(heard) if "warm" not in body and 'name="temperature"' in body else "")
        code, out = self.with_server(server, self.SPOKEN + self.SPOKEN)
        self.assertEqual([l for l in out if l.startswith("TEXT")], ["TEXT First phrase here.", "TEXT Second phrase."])
        real = [r for r in server.requests if 'name="temperature"' in r]
        self.assertIn("Quorvex, Zylphar.", real[0])
        self.assertIn('name="max_context"', real[0])
        self.assertIn("Quorvex, Zylphar. First phrase here.", real[1])
        log = self.logged()
        self.assertTrue([l for l in log if "systemd-run" in l and "--unit=voice-type-server-idle" in l and "--on-active=10m" in l], log)

    def test_echo_of_the_hint_is_asked_again_without_it(self):
        with open(self.dir + "/words.txt", "w") as f:
            f.write("Kubernetes\n")
        server = FakeServer(hears=lambda body: "" if 'name="temperature"' not in body
                            else ("Kubernetes." if 'name="prompt"' in body else "Thank you."), word_p=0.3)
        code, out = self.with_server(server, self.SPOKEN)
        self.assertEqual([l for l in out if l.startswith("TEXT")], [])      # neither the echo nor the fake thanks
        real = [r for r in server.requests if 'name="temperature"' in r]
        self.assertEqual(len(real), 2)
        self.assertNotIn('name="prompt"', real[1])

    def beams(self, server):
        return ["beam_size" in r and r.split('name="beam_size"')[1].split()[0] for r in server.requests if 'name="temperature"' in r]

    def test_beam_search_is_used(self):
        server = FakeServer()
        self.with_server(server, self.SPOKEN)
        self.assertEqual(self.beams(server), ["5"])
        for value, sent in (("1", "1"), ("99", "8"), ("oops", "5")):
            server = FakeServer()
            self.with_server(server, self.SPOKEN, VOICE_BEAM=value)
            self.assertEqual(self.beams(server), [sent])

    def test_beam_search_out_of_gpu_memory_uses_the_quick_mode(self):
        server = FakeServer(fails=lambda body: 'name="beam_size"' in body and "\r\n\r\n5\r\n" in body)
        code, out = self.with_server(server, self.SPOKEN + self.SPOKEN, VOICE_PROMPT="0")
        self.assertEqual(len([l for l in out if l == "TEXT Hello from the server."]), 2, out)
        self.assertEqual(self.beams(server), ["5", "1", "1"])               # it is not tried again every time
        self.assertFalse([l for l in self.logged() if l.startswith("whisper-cli")])

    def test_fixes_are_typed_and_reach_commands(self):
        with open(self.home + "/.config/voice-type-fixes.txt", "w") as f:
            f.write("hello world = Hello PipeWire\nscratch hot = scratch that\n")
        self.assertIn("TEXT Hello PipeWire.", self.run_file(self.SPOKEN)[1])
        self.assertIn("UNDO", self.run_file(self.SPOKEN, STUB_HEARS="Scratch hot.")[1])

    # -- any language in, English out
    def test_which_models_can_translate(self):
        for name, can in (("ggml-large-v3-q5_0.bin", True), ("ggml-small.bin", True), ("ggml-large-v3-turbo-q5_0.bin", False),
                          ("ggml-base.en.bin", False), ("ggml-small.en-q5_1.bin", False), ("ggml-distil-large-v3.bin", False)):
            self.assertEqual(vt.can_translate("/x.en/turbo/" + name), can, name)

    def translate(self, model="", **env):
        with open(self.home + "/.config/voice-type-mode", "w") as f:
            f.write("whisper translate\n")
        code, out = self.run_file(self.SPOKEN, WHISPER_MODEL=model and f"{self.whisper}/models/{model}", VOICE_LANG="bn", **env)
        return code, out, [l for l in self.logged() if l.startswith("whisper-cli")]

    def test_translation(self):
        code, out, asked = self.translate()
        self.assertIn("TEXT Hello world.", out)
        self.assertIn(" -l auto ", asked[0])
        self.assertIn(" -tr ", asked[0])
        code, out = self.run_file(self.SPOKEN, VOICE_MODE="whisper")
        self.assertNotIn(" -tr ", self.logged()[-2])

    def test_translation_by_the_server(self):
        server = FakeServer()
        with open(self.home + "/.config/voice-type-mode", "w") as f:
            f.write("whisper translate\n")
        self.with_server(server, self.SPOKEN)
        real = [r for r in server.requests if 'name="temperature"' in r]
        self.assertRegex(real[0], r'name="translate"\s+true')
        self.assertRegex(real[0], r'name="language"\s+auto')

    def test_translation_needs_a_model_that_can(self):
        for name in ("ggml-large-v3-turbo.bin", "ggml-base.en.bin"):
            open(f"{self.whisper}/models/{name}", "w").close()
        os.remove(self.whisper + "/models/ggml-test.bin")
        code, out, asked = self.translate("ggml-large-v3-turbo.bin")
        self.assertEqual((code, asked), (1, []))
        self.assertIn("can't translate", out[-1])
        for name, size in (("ggml-small.bin", 10), ("ggml-large-v3.bin", 20)):
            with open(f"{self.whisper}/models/{name}", "w") as f:
                f.write("x" * size)
        code, out, asked = self.translate("ggml-large-v3-turbo.bin")
        self.assertIn("/models/ggml-large-v3.bin", asked[0], "the best one in the folder that can")
        code, out, asked = self.translate("ggml-small.bin")
        self.assertIn("/models/ggml-small.bin", asked[-1], "the chosen model, if it can")

    # -- Gemini
    KEY = "test-key-" + "x" * 30

    def gemini(self, server, mode="gemini bn-IN", key=KEY, data=None, **env):
        with open(self.home + "/.config/voice-type-mode", "w") as f:
            f.write(mode + "\n")
        if key:
            with open(self.home + "/.config/voice-type-gemini.key", "w") as f:
                f.write(key + "\n")
        try:
            return self.run_file(data or self.SPOKEN, VOICE_GEMINI_URL=server.url, **env)
        finally:
            server.close()

    def test_gemini_types_the_phrase_and_whisper_is_not_used(self):
        with open(self.dir + "/words.txt", "w") as f:
            f.write("GitHub\nPipeWire\n")
        server = FakeGemini()
        code, out = self.gemini(server)
        self.assertIn("TEXT \u0986\u09ae\u09bf GitHub \u098f\u0964", out)
        path, key, body = server.requests[0]
        self.assertEqual((path, key, body["model"], body["store"]), ("/interactions", self.KEY, "gemini-transcribe-1", False))
        self.assertEqual(body["generation_config"]["transcription_config"],
                         {"language_codes": ["bn-IN"], "custom_vocabulary": ["GitHub", "PipeWire"]})
        self.assertFalse([l for l in self.logged() if "whisper" in l or "voice-type-server" in l])

    def test_gemini_auto_language_commands_and_silence(self):
        server = FakeGemini(text="New line.")
        self.assertIn("KEY shift-enter 1", self.gemini(server, "gemini auto")[1])
        self.assertEqual(server.requests[0][2]["generation_config"]["transcription_config"], {"language_codes": []})
        self.assertFalse([l for l in self.gemini(FakeGemini(text=""))[1] if not l.startswith("STATUS")])
        server = FakeGemini()
        self.gemini(server, data=self.NOISE)
        self.assertEqual(server.requests, [], "noise is never sent to Google")

    def test_whisper_mode_sends_nothing_to_google(self):
        for mode in ("whisper", "", "nonsense", "gemini ../x"):
            server = FakeGemini()
            self.assertIn("TEXT Hello world.", self.gemini(server, mode)[1], mode)
            self.assertEqual(server.requests, [])

    def test_gemini_problems_are_explained_and_the_key_is_never_shown(self):
        for codes, words in (([429], "limit"), ([400], "could not"), ([403], "does not accept"), ([503, 503], "not available")):
            code, out = self.gemini(FakeGemini(codes=codes), WHISPER_DIR="/nowhere")
            errors = [l for l in out if l.startswith("ERROR")]
            self.assertEqual(len(errors), 1, out)
            self.assertIn(words, errors[0])
            self.assertNotIn(self.KEY, "\n".join(out))
            self.assertFalse([l for l in out if l.startswith("TEXT")])
        self.assertTrue([l for l in self.gemini(FakeGemini(codes=[503]))[1] if l.startswith("TEXT")], "tried again once")
        gone = FakeGemini(); gone.close()
        self.assertTrue([l for l in self.run_file(self.SPOKEN, VOICE_GEMINI_URL=gone.url, WHISPER_DIR="/nowhere")[1]
                         if "Can't reach Google" in l])

    def test_whisper_takes_over_when_google_can_not(self):
        for codes, words in (([429], "limit"), ([403], "does not accept"), ([503, 503], "not available"), ([400], "could not")):
            open(self.log, "w").close()
            code, out = self.gemini(FakeGemini(codes=codes))
            self.assertIn("TEXT Hello world.", out, "the phrase is not lost")
            errors = [l for l in out if l.startswith("ERROR")]
            self.assertEqual(len(errors), 1, out)
            self.assertIn(words, errors[0])
            self.assertIn("Whisper on this computer", errors[0])
            self.assertIn(" -l bn ", [l for l in self.logged() if l.startswith("whisper-cli")][0])
        self.gemini(FakeGemini(codes=[429]), "gemini auto")
        self.assertIn(" -l auto ", [l for l in self.logged() if l.startswith("whisper-cli")][-1])
        self.gemini(FakeGemini(codes=[429]), "gemini kok-IN")          # a language Whisper does not know
        self.assertIn(" -l auto ", [l for l in self.logged() if l.startswith("whisper-cli")][-1])

    def test_google_is_left_alone_for_a_while_after_a_failure(self):
        for codes, requests in (([503] * 9, 2), ([403] * 9, 1), ([429] * 9, 1), ([400], 3)):
            server = FakeGemini(text="From Google.", codes=codes)
            code, out = self.gemini(server, data=self.SPOKEN * 3)
            self.assertEqual(len([l for l in out if l.startswith("TEXT")]), 3, out)
            self.assertEqual(len(server.requests), requests, codes)
            self.assertEqual(out.count("TEXT From Google."), 2 if codes == [400] else 0)

    def test_an_answer_that_breaks_off_is_asked_for_again(self):
        code, out = self.gemini(FakeGemini(text="From Google.", codes=["cut off"]))
        self.assertIn("TEXT From Google.", out)
        self.assertFalse([l for l in out if l.startswith("ERROR")], out)

    def test_a_silent_network_is_not_asked_twice(self):
        # connections that are never answered, and connections that are never even accepted
        for full in (False, True):
            hole = socket.create_server(("127.0.0.1", 0), backlog=0)
            others = [socket.socket() for _ in range(3 if full else 0)]
            for s in others:
                s.setblocking(False); s.connect_ex(hole.getsockname())
            cfg = {"VOICE_GEMINI_URL": "http://127.0.0.1:%d" % hole.getsockname()[1], "VOICE_GEMINI_MODEL": "m", "VOICE_PROMPT": "0",
                   "VOICE_WORDS_FILE": "", "VOICE_MODE": "gemini"}
            t0 = time.time()
            with self.assertRaisesRegex(vt.WhisperError, "Can't reach Google"):
                vt.Gemini(cfg, "key").request("/x", {}, timeout=0.6)
            self.assertLess(time.time() - t0, 1.1)
            for s in (*others, hole):
                s.close()

    def test_gemini_without_a_key(self):
        code, out = self.gemini(FakeGemini(), key=None)
        self.assertEqual(code, 1)
        self.assertTrue(out[-1].startswith("ERROR No Gemini API key yet"), out)

    def run_live(self, live, data=None, **env):
        server = FakeGemini(text="From the recording.")
        try:
            return self.gemini(server, "gemini bn-IN\nlive", data=data, VOICE_GEMINI_LIVE_URL=live.url, **env)[1], server.requests
        finally:
            live.close()

    def test_live_shows_the_words_and_then_types_the_phrase(self):
        with open(self.dir + "/words.txt", "w") as f:
            f.write("GitHub\n")
        live = FakeLive("Hello there friend.")
        out, recordings = self.run_live(live, self.SPOKEN + self.SPOKEN)
        self.assertEqual([l for l in out if l.split()[0] in ("PART", "TEXT")].count("TEXT Hello there friend."), 2, out)
        self.assertIn("PART Hello", out)
        self.assertLess(out.index("PART Hello"), out.index("TEXT Hello there friend."))
        self.assertEqual(recordings, [], "nothing is sent twice")
        self.assertGreaterEqual(live.keys.count(self.KEY), 2, "a connection for each phrase")
        self.assertEqual(live.setups[0]["inputAudioTranscription"], {"languageCodes": ["bn-IN"], "customVocabulary": ["GitHub"]})
        for size in live.turns:                          # 900 ms of voice + the pause + 300 ms before it
            self.assertGreater(size, 2 * RATE * 1.5)

    def test_live_command_takes_the_words_away(self):
        out, _ = self.run_live(FakeLive("New line."))
        self.assertLess(out.index("PART New"), out.index("PART"))
        self.assertLess(out.index("PART"), out.index("KEY shift-enter 1"))

    def test_live_gets_no_noise(self):
        live = FakeLive()
        out, recordings = self.run_live(live, self.NOISE)
        self.assertEqual((live.turns, recordings), ([], []))

    def test_live_problems_fall_back_to_the_recording(self):
        for fail in ("refuse", "hang up", "silent", "no final text"):
            out, recordings = self.run_live(FakeLive(fail=fail), VOICE_GEMINI_LIVE_WAIT_S="1")
            self.assertIn("TEXT From the recording.", out, fail)
            self.assertEqual(len(recordings), 1)
            self.assertFalse([l for l in out if l.startswith("ERROR")], out)

    def test_a_dead_live_connection_costs_time_only_once(self):
        live = FakeLive(fail="silent")
        t0 = time.time()
        out, recordings = self.run_live(live, self.SPOKEN * 4, VOICE_GEMINI_LIVE_WAIT_S="1.5")
        self.assertEqual(out.count("TEXT From the recording."), 4, out)
        self.assertLess(time.time() - t0, 4.5)

    def test_a_long_noise_is_looked_at_only_once(self):
        # the live connection wants to know early if a phrase has a voice in it; that must stay cheap
        looked, real = [], vt.voice_evidence
        cfg = {"VOICE_GEMINI_LIVE_URL": "ws://127.0.0.1:9/x", "VOICE_GEMINI_LIVE_MODEL": "m"}
        live = vt.Live(cfg, type("G", (), {"key": "k", "language": "auto", "words": []})(), lambda w: None)
        seg = vt.Segmenter()
        try:
            vt.voice_evidence = lambda pcm, enough=None: (looked.append(len(pcm)), real(pcm, enough))[1]
            data = silence(600) + (hiss(500, level=9000) + silence(210)) * 14          # 10 s
            for f in frames(data):
                seg.feed(f); live.follow(seg)
        finally:
            vt.voice_evidence = real
        self.assertTrue(seg.phrase and looked)
        self.assertLess(sum(looked), 1.5 * len(data))
        self.assertIsNone(live.turn, "noise is not sent")

    def test_switches_in_the_mode_file(self):
        path = self.home + "/.config/voice-type-mode"
        show = "import importlib.machinery as m; v = m.SourceFileLoader('v', %r).load_module(); s = v.load_settings(); " \
               "print(s['VOICE_MODE'], s['VOICE_GEMINI_LIVE'], s.get('VOICE_IDLE_STOP_S'))" % ENGINE
        env = {k: v for k, v in self.env.items() if k != "VOICE_IDLE_STOP_S"}
        for text, want in (("gemini hi-IN\nlive\nkeep-on\n", "gemini hi-IN 1 0"), ("whisper\nkeep-on\n", "whisper 0 0"),
                           ("gemini auto\n", "gemini auto 0 None")):
            with open(path, "w") as f:
                f.write(text)
            p = subprocess.run([sys.executable, "-B", "-W", "ignore", "-c", show], env=env, capture_output=True, text=True)
            self.assertEqual(p.stdout.strip(), want, p.stderr)

    def save_key(self, server, key):
        p = subprocess.run([sys.executable, ENGINE, "--save-key"], env={**self.env, "VOICE_GEMINI_URL": server.url},
                           input=key + "\n", capture_output=True, text=True, timeout=30)
        server.close()
        self.assertNotIn(key, p.stdout + p.stderr)
        return p.returncode, p.stdout.strip()

    def test_save_key(self):
        path = self.home + "/.config/voice-type-gemini.key"
        self.assertEqual(self.save_key(FakeGemini(), self.KEY), (0, "OK Key saved"))
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        code, out = self.save_key(FakeGemini(codes=[403]), "another-key-" + "y" * 30)
        self.assertEqual((code, out.split()[0]), (1, "ERROR"))
        server = FakeGemini()
        self.assertEqual(self.save_key(server, "not a key")[0], 1)
        self.assertEqual(server.requests, [])
        with open(path) as f:
            self.assertEqual(f.read().strip(), self.KEY, "a bad key never replaces the good one")

    def test_low_confidence_short_word_from_server(self):
        code, out = self.with_server(FakeServer(hears="Yes.", word_p=0.2), self.SPOKEN, VOICE_PROMPT="0")
        self.assertEqual([l for l in out if l.startswith("TEXT")], [])
        code, out = self.with_server(FakeServer(hears="Yes.", word_p=0.8), self.SPOKEN, VOICE_PROMPT="0")
        self.assertIn("TEXT Yes.", out)

    # -- the microphone: stop at any moment, and the mic is always given back
    def stop_after(self, delay, wait_for="STATUS starting", **env):
        p = self.start(**env)
        self.wait_line(p, wait_for)
        time.sleep(delay)
        p.send_signal(signal.SIGTERM)
        out, _ = p.communicate(timeout=30)
        self.assertEqual(p.returncode, 0)
        self.assertEqual(out.splitlines()[-1], "STATUS stopped")
        time.sleep(0.2)
        return self.logged()

    def test_stop_at_any_moment_gives_the_mic_back(self):
        for delay in (0, 0.05, 0.15, 0.4, 0.8):                  # before, during and after "aux-mic-toggle on"
            open(self.log, "w").close()
            for f in os.listdir(self.state):
                os.remove(os.path.join(self.state, f))
            log = self.stop_after(delay, STUB_TOGGLE_SLEEP="0.5")
            on = [l for l in log if l.startswith("aux-mic-toggle on")]
            off = [l for l in log if l.startswith("aux-mic-toggle off")]
            lingering = [l for l in log if "systemd-run" in l and "voice-type-mic-linger" in l]
            if on:
                self.assertTrue(off or lingering, f"stop after {delay} s left the mic on: {log}")
                self.assertIn("from_voice_type=1 quiet=1", on[0])
            else:
                self.assertFalse(off or lingering, log)
            self.assertFalse(subprocess.run(["pgrep", "-f", os.path.join(self.bin, "pw-record")],
                                            capture_output=True).stdout, "the recorder is still running")

    def test_the_end_of_the_last_word_is_not_cut_off(self):
        # the last moment of sound is still on its way from the microphone when the key is pressed
        path = os.path.join(self.dir, "mic.wav")
        write_wav(path, silence(600) + voice(8000))
        for env, least, most in (({"STUB_AUDIO": path}, 0.2, 0.6), ({}, 0, 0.18)):
            p = self.start(**env)
            self.wait_line(p, "STATUS listening")
            time.sleep(1.2)
            t = time.time()
            p.send_signal(signal.SIGTERM)
            p.communicate(timeout=30)
            ended = float([l for l in self.logged() if l.startswith("recorder ended")][-1].split()[-1])
            self.assertTrue(least - 0.01 <= ended - t <= most, f"{'speaking' if env else 'silent'}: {ended - t:.2f} s")

    def test_with_linger_early_stop_switches_off_at_once_and_normal_stop_lingers(self):
        log = self.stop_after(0.1, STUB_TOGGLE_SLEEP="0.5", VOICE_MIC_LINGER_S="45")       # never got as far as listening
        self.assertTrue([l for l in log if l.startswith("aux-mic-toggle off")], log)
        self.assertFalse([l for l in log if "voice-type-mic-linger" in l and "systemd-run" in l], log)
        open(self.log, "w").close()
        log = self.stop_after(0.3, wait_for="STATUS listening", VOICE_MIC_LINGER_S="45")
        linger = [l for l in log if "systemd-run" in l and "--unit=voice-type-mic-linger" in l]
        self.assertTrue(linger and linger[0].endswith("--linger 45"), log)
        self.assertFalse([l for l in log if l.startswith("aux-mic-toggle off")], log)

    def test_mic_goes_off_at_once_by_default_and_respects_a_meeting(self):
        log = self.stop_after(0.3, wait_for="STATUS listening")
        self.assertTrue([l for l in log if l.startswith("aux-mic-toggle off")], log)
        self.assertFalse([l for l in log if "systemd-run" in l], log)
        open(self.log, "w").close(); os.remove(self.state + "/enhance-on") if os.path.exists(self.state + "/enhance-on") else None
        open(self.state + "/meeting", "w").close()               # a meeting app records from the enhanced mic
        log = self.stop_after(0.3, wait_for="STATUS listening")
        self.assertFalse([l for l in log if l.startswith("aux-mic-toggle off")], log)

    def test_mic_that_was_already_on_is_left_alone(self):
        open(self.state + "/enhance-on", "w").close()            # you switched it on for a call
        log = self.stop_after(0.3, wait_for="STATUS listening")
        self.assertFalse([l for l in log if l.startswith("aux-mic-toggle") or "voice-type-mic-linger" in l and "systemd-run" in l], log)

    def test_new_dictation_cancels_the_pending_switch_off(self):
        open(self.state + "/enhance-on", "w").close()
        open(self.state + "/linger-on", "w").close()             # a dictation ended a moment ago
        log = self.stop_after(0.3, wait_for="STATUS listening", VOICE_MIC_LINGER_S="45")
        self.assertIn("systemctl --user stop voice-type-mic-linger.service", log)
        self.assertFalse([l for l in log if l.startswith("aux-mic-toggle")], log)   # no pop: the mic stayed open
        self.assertTrue([l for l in log if "systemd-run" in l and "--unit=voice-type-mic-linger" in l], log)   # ours again

    def test_idle_timer_is_set_even_on_an_early_stop(self):
        write_exe(self.whisper + "/bin/whisper-server", "#!/bin/sh\nexit 0\n")
        server = FakeServer()
        try:
            for delay in (0, 0.2):
                open(self.log, "w").close()
                log = self.stop_after(delay, VOICE_SERVER="1", VOICE_SERVER_PORT=str(server.port))
                timers = [i for i, l in enumerate(log) if "systemd-run" in l and "--unit=voice-type-server-idle" in l]
                cancels = [i for i, l in enumerate(log) if l == "systemctl --user stop voice-type-server-idle.timer"]
                self.assertTrue(timers, log)
                self.assertTrue(all(c < timers[-1] for c in cancels), f"the timer was cancelled after it was set: {log}")
        finally:
            server.close()

    def test_auto_stop_after_silence(self):
        p = self.start(VOICE_IDLE_STOP_S="1", STUB_SPEED="4")
        out, _ = p.communicate(timeout=30)
        self.assertEqual(out.splitlines()[-2:], ["STATUS timeout", "STATUS stopped"])
        self.assertTrue([l for l in self.logged() if l.startswith("notify-send")])

    def auto_stop(self, sound, seconds, speed, **env):
        """Runs until it stops by itself: (its lines, how many seconds of sound it listened to)."""
        path = os.path.join(self.dir, "mic.wav")
        write_wav(path, sound)
        p = self.start(VOICE_IDLE_STOP_S=str(seconds), STUB_SPEED=str(speed), STUB_AUDIO=path, **env)
        out = p.communicate(timeout=40)[0].splitlines()
        self.assertIn("STATUS timeout", out)
        return out, float([l for l in self.logged() if l.startswith("recorder ended")][-1].split()[3])

    def test_fake_text_does_not_reset_the_auto_stop(self):
        # noise bursts that Whisper "hears" as "Thank you." must not keep dictation running
        out, heard = self.auto_stop((silence(500) + hiss(600) + silence(900)) * 15, 5, 4, STUB_HEARS="Thank you.", VOICE_NEED_VOICE="0")
        self.assertFalse([l for l in out if l.startswith("TEXT")])
        self.assertLess(heard, 12)

    def test_noise_does_not_reset_the_auto_stop(self):
        for sound in ((silence(500) + hiss(600) + silence(900)) * 15, (hiss(500, level=9000) + silence(210)) * 42):
            out, heard = self.auto_stop(sound, 5, 6)                 # bursts; and noise without any pause
            self.assertFalse([l for l in out if l.startswith("TEXT")])
            self.assertLess(heard, 12)

    def test_auto_stop_waits_for_the_end_of_a_sentence(self):
        # the time is up at 4 s, in the middle of a sentence
        out, heard = self.auto_stop(silence(2800) + voice(4000) + silence(1000), 4, 3)
        self.assertEqual(out.count("TEXT Hello world."), 1)
        self.assertGreaterEqual(int([l for l in self.logged() if l.startswith("heard")][0].split()[1]), 4000, "it was heard to its end")
        self.assertGreater(heard, 10, "and the time starts again after it")

    # -- keeping the mic open between dictations
    def test_linger_switches_off_afterwards(self):
        open(self.state + "/enhance-on", "w").close()
        p = self.start("--linger", "1.2")
        p.wait(timeout=15)
        log = self.logged()
        self.assertTrue([l for l in log if l.startswith("pw-record --target aux_mic_enhanced")], log)
        self.assertTrue([l for l in log if l.startswith("aux-mic-toggle off from_voice_type=1")], log)
        self.assertFalse(subprocess.run(["pgrep", "-f", os.path.join(self.bin, "pw-record")], capture_output=True).stdout)

    def test_linger_never_switches_off_under_a_meeting(self):
        open(self.state + "/enhance-on", "w").close()
        open(self.state + "/meeting", "w").close()
        self.start("--linger", "1.2").wait(timeout=15)
        self.assertFalse([l for l in self.logged() if l.startswith("aux-mic-toggle")])

    def test_linger_cancelled_leaves_the_mic_alone(self):
        open(self.state + "/enhance-on", "w").close()
        p = self.start("--linger", "30")
        time.sleep(1.0)
        p.send_signal(signal.SIGTERM)                            # a new dictation, or a click on the icon
        self.assertEqual(p.wait(timeout=10), 0)
        self.assertFalse([l for l in self.logged() if l.startswith("aux-mic-toggle")])
        self.assertFalse(subprocess.run(["pgrep", "-f", os.path.join(self.bin, "pw-record")], capture_output=True).stdout)

    def test_linger_ends_if_the_mic_was_switched_off_by_hand(self):
        open(self.state + "/enhance-on", "w").close()
        p = self.start("--linger", "30")
        time.sleep(0.8)
        os.remove(self.state + "/enhance-on")
        self.assertEqual(p.wait(timeout=10), 0)
        self.assertFalse([l for l in self.logged() if l.startswith("aux-mic-toggle")])


@unittest.skipUnless(os.environ.get("TEST_REAL_TOGGLE") == "1",
                     "runs the real bin/aux-mic-toggle against stand-in programs; set TEST_REAL_TOGGLE=1 (CI does)")
class Toggle(unittest.TestCase):
    """A click or command by the user cancels voice typing's pending switch-off; voice typing's own calls don't."""

    def run_toggle(self, arg, mic="aux_mic_enhanced", code=0, **env):
        d = tempfile.mkdtemp(prefix="toggle-test-")
        try:
            log = os.path.join(d, "log")
            for name in ("systemctl", "wpctl", "notify-send"):
                write_exe(os.path.join(d, name), f'#!/bin/sh\necho "{name} $*" >> "{log}"\n'
                          + ('[ "$1 $2" = "--user is-active" ] && exit 3\n' if name == "systemctl" else "")
                          + (f'echo " 77. {mic}"\n' if name == "wpctl" else ""))
            e = {"PATH": d + ":/usr/bin:/bin", "HOME": d, **env}
            for name in ("systemctl", "wpctl", "notify-send"):
                self.assertEqual(shutil.which(name, path=e["PATH"]), os.path.join(d, name))
            r = subprocess.run([os.path.join(REPO, "bin", "aux-mic-toggle"), arg], env=e, capture_output=True, text=True, timeout=30)
            self.assertEqual(r.returncode, code, r.stdout + r.stderr)
            self.out = r.stdout
            with open(log) as f:
                return f.read().splitlines()
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_user_click_cancels_the_pending_switch_off(self):
        for arg in ("on", "off"):
            self.assertIn("systemctl --user stop voice-type-mic-linger.service", self.run_toggle(arg), arg)

    def test_voice_typing_itself_does_not(self):
        for arg in ("on", "off"):
            log = self.run_toggle(arg, AUX_MIC_FROM_VOICE_TYPE="1", AUX_MIC_QUIET="1")
            self.assertNotIn("systemctl --user stop voice-type-mic-linger.service", log)
            self.assertFalse([l for l in log if l.startswith("notify-send")])

    def test_on_says_so_when_the_mic_does_not_come(self):
        t0 = time.time()
        log = self.run_toggle("on", mic="another_mic", code=1)
        self.assertIn("FAILED", self.out)
        self.assertIn("journalctl --user -u aux-mic-enhanced", self.out)
        self.assertTrue([line for line in log if line.startswith("notify-send") and "FAILED" in line], log)
        self.assertLess(time.time() - t0, 4)             # the service has ended: no 5 s of waiting for nothing

    def test_status_changes_nothing(self):
        self.assertEqual(self.run_toggle("status"), ["systemctl --user is-active --quiet aux-mic-enhanced"])


class Install(unittest.TestCase):
    """install.sh and tools/check.sh in an empty home folder, with stand-ins for all that would touch the system."""
    UUID = "aux-mic-enhance@local"

    def setUp(self):
        self.home = tempfile.mkdtemp(prefix="install-test-")
        self.addCleanup(shutil.rmtree, self.home, ignore_errors=True)
        self.bin = os.path.join(self.home, "stand-ins")
        os.mkdir(self.bin)
        mic = json.dumps([{"info": {"props": {"media.class": "Audio/Source", "node.name": "alsa_input.test"}}}])
        for name, body in {
                "systemctl": '[ "$2" = is-active ] && exit 3; exit 0', "gsettings": "[ $1 = get ] && echo '@as []'; exit 0",
                "gnome-extensions": "exit 0", "gnome-shell": 'echo "GNOME Shell 50.1"', "wpctl": "exit 0", "nvidia-smi": "exit 1",
                "pipewire": 'echo "Linked with libpipewire 1.6.2"', "pw-dump": f"echo '{mic}'",
                "find": 'case "$*" in *spa-0.2*) echo /usr/lib/spa-0.2/aec/libspa-aec-webrtc.so ;; *) exec /usr/bin/find "$@" ;; esac',
        }.items():
            write_exe(os.path.join(self.bin, name), f"#!/bin/bash\n{body}\n")
        for f in ("bin/whisper-cli", "models/ggml-small.bin"):
            os.makedirs(os.path.dirname(os.path.join(self.home, "my whisper", f)), exist_ok=True)
            write_exe(os.path.join(self.home, "my whisper", f), "#!/bin/sh\n")
        os.mkdir(os.path.join(self.home, ".config"))
        self.conf = os.path.join(self.home, ".config", "voice-type.conf")

    def run_script(self, *cmd):
        env = {"PATH": self.bin + ":/usr/bin:/bin", "HOME": self.home, "XDG_CURRENT_DESKTOP": "GNOME"}
        r = subprocess.run(cmd, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60)
        return r.returncode, r.stdout + r.stderr

    def install(self):
        code, out = self.run_script(os.path.join(REPO, "install.sh"), "--mic", "alsa_input.test")
        self.assertEqual(code, 0, out)
        return out

    def test_whisper_folder_of_the_settings_file(self):
        for line in ('WHISPER_DIR="$HOME/my whisper"', "WHISPER_DIR = ~/my whisper", 'WHISPER_DIR="${HOME}/my whisper"'):
            with open(self.conf, "w") as f:
                f.write(f"VOICE_LANG=en\n{line}\n")
            self.assertIn(f"Whisper found in {self.home}/my whisper", self.install(), line)
            with open(self.conf) as f:
                self.assertEqual(f.read(), f'VOICE_LANG=en\nWHISPER_DIR="{self.home}/my whisper"\n')

    def test_check_sees_every_outdated_file_of_the_extension(self):
        self.install()
        ext = os.path.join(self.home, ".local/share/gnome-shell/extensions", self.UUID)
        self.assertEqual(sorted(os.listdir(ext)), sorted(os.listdir(os.path.join(REPO, "gnome-extension", self.UUID))))
        check = os.path.join(REPO, "tools", "check.sh")
        self.assertNotIn("differs", self.run_script(check)[1])
        for name in os.listdir(ext):
            with open(os.path.join(ext, name), "a") as f:
                f.write("\n")
            out = self.run_script(check)[1]
            self.assertIn(f"{name}  (run ./install.sh to update)", out)
            self.assertIn("log out and back in once", out)
            shutil.copy(os.path.join(REPO, "gnome-extension", self.UUID, name), ext)

    @unittest.skipUnless(shutil.which("dpkg-deb"), "needs dpkg-deb")
    def test_deb_package_has_everything(self):
        repo = os.path.join(self.home, "repo")
        shutil.copytree(REPO, repo, ignore=shutil.ignore_patterns(".git", "dist", "__pycache__"))
        code, out = self.run_script(os.path.join(repo, "packaging", "build-deb.sh"))
        self.assertEqual(code, 0, out)
        files = self.run_script("dpkg-deb", "-c", os.path.join(repo, "dist", "Aux-Mic-Enhancer.deb"))[1]
        for name in os.listdir(os.path.join(REPO, "gnome-extension", self.UUID)):
            self.assertIn(f"/extensions/{self.UUID}/{name}\n", files)
        self.assertIn("/usr/share/aux-mic-enhance/tools/check.sh", files)


if __name__ == "__main__":
    unittest.main()
