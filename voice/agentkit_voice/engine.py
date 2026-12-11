"""The helper's brain: per-app queues, one worker, the floor, barge-in, listening. Everything external
(synthesis, player, recorder, STT, floor) is injected so tests run with fakes."""
import itertools
import os
import shutil
import threading
import time
from collections import deque

from .config import resolve_voice
from .errors import VoiceError
from .protocol import parse_line

FOCUS_PRIO, BASE_PRIO = 10, 5


class Item:
    def __init__(self, id, app, text, voice, rate, priority, seq):
        self.id, self.app, self.text, self.voice, self.rate = id, app, text, voice, rate
        self.priority, self.seq = priority, seq
        self.cancel = threading.Event()
        self.reason = None
        self.stream = None
        self.player = None


class Helper:
    def __init__(self, cfg, emit, synth=None, player_factory=None, floor=None, recorder=None,
                 transcriber=None, auth=None, tools=None, heartbeat_s=1.5, floor_poll_s=0.1):
        self.cfg, self.emit_raw = cfg, emit
        self.synth, self.player_factory, self.floor = synth, player_factory, floor
        self.recorder, self.transcriber, self.auth = recorder, transcriber, auth
        self.tools = tools or {}
        self.heartbeat_s, self.floor_poll_s = heartbeat_s, floor_poll_s
        self.cv = threading.Condition()
        self.queues = {"crew": deque(), "tutor": deque()}
        self.current = None
        self.listening = False
        self.focus = None
        self.quit = False
        self._seq = itertools.count(1)
        self._elock = threading.Lock()
        self._voices_cache = (0, None)
        self._stt_cache = (0, None)
        self.worker = threading.Thread(target=self._run, daemon=True, name="voice-worker")

    # ---- plumbing
    def emit(self, event, **kw):
        with self._elock:
            self.emit_raw({"event": event, **{k: v for k, v in kw.items() if v is not None}})

    def start(self):
        self.worker.start()

    def handle_line(self, line):
        try:
            req = parse_line(line)
        except VoiceError as e:
            self.emit("error", code=e.code, message=e.message)
            return
        if req is not None:
            self.handle(req)

    def handle(self, req):
        op, rid = req["op"], req.get("id")
        try:
            getattr(self, "op_" + op.replace(".", "_"))(req)
        except VoiceError as e:
            self.emit("error", id=rid, app=req.get("app"), code=e.code, message=e.message)
        except Exception as e:  # never let one request kill the helper
            self.emit("error", id=rid, code="internal", message=f"Unexpected error ({type(e).__name__}).")

    def _floor_prio(self, app):
        return FOCUS_PRIO if (app == "tutor" and self.focus == "tutor") else BASE_PRIO

    # ---- ops
    def op_speak(self, req):
        if self.cfg["provider"] == "none" or self.synth is None:
            raise VoiceError("no_provider", "Voice is not set up, so the apps stay text-only. See voice/README.md.")
        voice = resolve_voice(self.cfg, req.get("voice"))
        rid = str(req["id"]) if req.get("id") is not None else f"s{next(self._seq)}"
        rate = req.get("rate", self.cfg["rate"])
        item = Item(rid, req["app"], req["text"], voice, rate, req["priority"], next(self._seq))
        with self.cv:
            q = self.queues[item.app]
            idx = len(q)
            for i, o in enumerate(q):
                if o.priority < item.priority:
                    idx = i
                    break
            q.insert(idx, item)
            self.cv.notify_all()
        self.emit("queued", id=rid, app=item.app, position=idx)

    def op_stop(self, req):
        app = req.get("app")
        cur = self.current
        if cur is not None and (app is None or cur.app == app):
            self._cancel(cur, "stopped")

    def op_clear(self, req):
        app = req.get("app")
        dropped = []
        with self.cv:
            for a, q in self.queues.items():
                if app is None or a == app:
                    dropped += list(q)
                    q.clear()
        for it in dropped:
            self.emit("stopped", id=it.id, app=it.app, reason="cleared")
        self.emit("cleared", app=app, count=len(dropped))

    def op_focus(self, req):
        self.focus = req["app"]
        self.emit("focus", app=self.focus)

    def op_quit(self, req):
        self.shutdown()

    def _cancel(self, item, reason):
        item.reason = item.reason or reason
        item.cancel.set()
        if item.stream is not None:
            item.stream.cancel()
        if item.player is not None:
            item.player.kill()

    def op_listen_start(self, req):
        if self.recorder is None:
            raise VoiceError("no_sox", "sox was not found, so listening is unavailable (brew install sox).")
        if not self.cfg["stt"].get("enabled", True) or self.cfg["provider"] == "none" or self.transcriber is None:
            raise VoiceError("stt_off", "Listening is not set up (provider none or speech-to-text disabled).")
        with self.cv:
            if self.listening:
                raise VoiceError("already_listening", "Already listening.")
            self.listening = True
            cur = self.current
        if cur is not None:
            self._cancel(cur, "barge_in")  # speech stops at once; the queue is held until listen.stop
        try:
            self.recorder.start()
        except Exception:
            with self.cv:
                self.listening = False
                self.cv.notify_all()
            raise
        self.emit("listening")

    def op_listen_stop(self, req):
        with self.cv:
            if not self.listening:
                raise VoiceError("not_listening", "Not listening.")
        try:
            path = self.recorder.stop()
        finally:
            with self.cv:
                self.listening = False
                self.cv.notify_all()
        threading.Thread(target=self._transcribe, args=(req.get("id"), path, True), daemon=True).start()

    def op_transcribe(self, req):
        """Debug and test path: send an existing audio file through the same STT code (the file is kept)."""
        if self.transcriber is None:
            raise VoiceError("stt_off", "Speech-to-text is not set up.")
        threading.Thread(target=self._transcribe, args=(req.get("id"), req["path"], False), daemon=True).start()

    def _transcribe(self, rid, path, delete):
        t0 = time.perf_counter()
        try:
            r = self.transcriber(path)
            self.emit("heard", id=rid, text=r["text"], model=r.get("model"), ms=round((time.perf_counter() - t0) * 1000))
        except VoiceError as e:
            self.emit("error", id=rid, code=e.code, message=e.message)
        except Exception as e:
            self.emit("error", id=rid, code="stt_failed", message=f"Speech-to-text failed ({type(e).__name__}).")
        finally:
            if delete:
                try:
                    os.remove(path)
                except OSError:
                    pass

    def op_status(self, req):
        c = self.cfg
        st = {"provider": c["provider"], "gcloudConfig": c["gcloudConfig"], "projectId": c.get("projectId"),
              "sox": bool(self.tools.get("sox")), "gcloud": bool(self.tools.get("gcloud")),
              "player": c["player"], "focus": self.focus, "listening": self.listening,
              "speaking": self.current.id if self.current else None,
              "queued": {a: len(q) for a, q in self.queues.items()}}
        if c["provider"] == "google-chirp" and self.synth is not None:
            now = time.time()
            if now - self._voices_cache[0] > 300 or self._voices_cache[1] is None:
                ok, err = self.synth.voices_ok()
                self._voices_cache = (now, (ok, err))
            ok, err = self._voices_cache[1]
            st["voices_ok"] = ok
            if err:
                st["voices_error"] = {"code": err.code, "message": err.message}
            st["stt_enabled"], st["stt_note"] = self._stt_status()
        else:
            st["voices_ok"] = False
            st["stt_enabled"] = False
            st["note"] = "provider none: the apps stay text-only"
        self.emit("status", id=req.get("id"), **st)

    def _stt_status(self):
        if not self.cfg["stt"].get("enabled", True):
            return False, "disabled in config"
        if self.recorder is None:
            return False, "sox not found"
        if self.tools.get("stt_probe") is None:
            return None, "unknown"
        now = time.time()
        if now - self._stt_cache[0] > 300 or self._stt_cache[1] is None:
            self._stt_cache = (now, self.tools["stt_probe"]())
        return self._stt_cache[1]

    # ---- worker
    def _pick(self):
        best = None
        for app, q in self.queues.items():
            if q:
                it = q[0]
                key = (self._floor_prio(app), it.priority, -it.seq)
                if best is None or key > best[0]:
                    best = (key, app)
        return best[1] if best else None

    def _run(self):
        while True:
            with self.cv:
                while not self.quit and (self.listening or self._pick() is None):
                    self.cv.wait(0.5)
                if self.quit:
                    return
                item = self.queues[self._pick()].popleft()
                self.current = item
            try:
                self._speak(item)
            except Exception as e:
                self.emit("error", id=item.id, app=item.app, code="internal", message=f"Unexpected error ({type(e).__name__}).")
            finally:
                with self.cv:
                    self.current = None
                    self.cv.notify_all()

    def _speak(self, item):
        announced = False
        while not item.cancel.is_set():
            if self.floor is None or self.floor.acquire(item.app, self._floor_prio(item.app)):
                break
            if not announced:
                self.emit("waiting", id=item.id, app=item.app)
                announced = True
            time.sleep(self.floor_poll_s)
        if item.cancel.is_set():
            self.emit("stopped", id=item.id, app=item.app, reason=item.reason or "stopped")
            return
        done = threading.Event()
        lost = {"v": False}

        def beat():
            while not done.wait(self.heartbeat_s):
                if self.floor is not None and not self.floor.refresh():
                    lost["v"] = True
                    self._cancel(item, "preempted")
                    return
        hb = threading.Thread(target=beat, daemon=True)
        hb.start()
        t0 = time.perf_counter()
        first = False
        err = None
        try:
            self.emit("started", id=item.id, app=item.app, voice=item.voice)
            item.player = self.player_factory(item.id)
            item.stream = self.synth.stream(item.text, item.voice, item.rate)
            # hold back prebufferMs of audio before the player starts, so late chunks on a slow connection don't cut gaps into the speech
            need = int(self.cfg.get("sampleRate", 24000) * 2 * self.cfg.get("prebufferMs", 0) / 1000)
            held, held_n = [], 0
            for chunk in item.stream:
                if item.cancel.is_set():
                    break
                if not first:
                    first = True
                    self.emit("first_audio", id=item.id, app=item.app, ms=round((time.perf_counter() - t0) * 1000))
                if held_n < need:
                    held.append(chunk)
                    held_n += len(chunk)
                    if held_n >= need:
                        item.player.write(b"".join(held))
                        held = []
                else:
                    item.player.write(chunk)
            if held and not item.cancel.is_set():
                item.player.write(b"".join(held))
        except VoiceError as e:
            err = e
        except Exception as e:
            err = VoiceError("internal", f"Playback failed ({type(e).__name__}).")
        finally:
            done.set()
            if item.player is not None:
                item.player.close(wait=not item.cancel.is_set())
            if self.floor is not None:
                self.floor.release()
        if item.cancel.is_set() and err is None:
            if item.reason == "preempted":
                item.cancel.clear()
                item.reason = None
                item.stream = item.player = None
                with self.cv:
                    self.queues[item.app].appendleft(item)
                    self.cv.notify_all()
                self.emit("preempted", id=item.id, app=item.app)
            else:
                self.emit("stopped", id=item.id, app=item.app, reason=item.reason or "stopped")
        elif err is not None and not item.cancel.is_set():
            self.emit("error", id=item.id, app=item.app, code=err.code, message=err.message)
        elif not first:
            self.emit("error", id=item.id, app=item.app, code="no_audio", message="Google returned no audio.")
        else:
            self.emit("done", id=item.id, app=item.app, ms=round((time.perf_counter() - t0) * 1000))

    def shutdown(self):
        with self.cv:
            self.quit = True
            cur = self.current
            self.cv.notify_all()
        if cur is not None:
            self._cancel(cur, "shutdown")
        if self.listening and self.recorder is not None:
            try:
                p = self.recorder.stop()
                os.remove(p)
            except Exception:
                pass
        if self.floor is not None:
            self.floor.release()
        if self.recorder is not None:
            self.recorder.cleanup()
