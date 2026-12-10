import threading
import time
from agentkit_voice.engine import Helper
from agentkit_voice.floor import Floor
from agentkit_voice.tts import Stream
from agentkit_voice.config import load


class FakePlayer:
    def __init__(self, log, id):
        self.log, self.id, self.data, self.closed, self.killed = log, id, b"", False, False

    def write(self, d):
        self.data += d

    def close(self, wait=True):
        self.closed = True

    def kill(self):
        self.killed = True


class FakeSynth:
    """Yields `chunks` chunks, `delay` seconds apart. Texts containing FAIL raise; HOLD blocks until released."""
    def __init__(self, chunks=3, delay=0.01):
        self.chunks, self.delay, self.calls = chunks, delay, []
        self.hold = threading.Event()

    def stream(self, text, voice, rate):
        self.calls.append((text, voice, rate))
        cancelled = threading.Event()

        def gen():
            if "FAIL" in text:
                from agentkit_voice.errors import VoiceError
                raise VoiceError("api_disabled", "nope")
            for i in range(self.chunks):
                if "HOLD" in text and i == 1:
                    while not cancelled.is_set() and not self.hold.wait(0.01):
                        pass
                if cancelled.is_set():
                    return
                time.sleep(self.delay)
                yield b"\x01\x00" * 100
        return Stream(gen(), cancelled.set)

    def voices_ok(self):
        return True, None


class FakeRecorder:
    def __init__(self, path):
        self.path, self.started, self.cleaned = path, 0, False

    def start(self):
        self.started += 1

    def stop(self):
        return self.path

    def cleanup(self):
        self.cleaned = True


class Rig:
    def __init__(self, tmp, name="crew", floor_dir=None, synth=None, recorder=None, transcriber=None, provider="google-chirp", **kw):
        self.events, self.players = [], []
        self.synth = synth or FakeSynth()
        cfg = load(None, {"provider": provider, "projectId": "p", "floorDir": floor_dir or tmp})
        self.floor = Floor(floor_dir or tmp, stale_s=kw.pop("stale_s", 6))
        self.h = Helper(cfg, self.events.append, synth=self.synth, player_factory=self._mk, floor=self.floor,
                        recorder=recorder, transcriber=transcriber, tools={"sox": True, "gcloud": True},
                        heartbeat_s=0.05, floor_poll_s=0.02, **kw)
        self.h.start()

    def _mk(self, id):
        p = FakePlayer(self.events, id)
        self.players.append(p)
        return p

    def say(self, id, text="hello", app="crew", **kw):
        self.h.handle({"op": "speak", "id": id, "app": app, "text": text, "priority": kw.pop("priority", 0), **kw})

    def names(self, kinds=None):
        return [(e["event"], e.get("id")) for e in self.events if not kinds or e["event"] in kinds]

    def wait(self, event, id=None, timeout=3):
        end = time.time() + timeout
        while time.time() < end:
            for e in list(self.events):
                if e["event"] == event and (id is None or e.get("id") == id):
                    return e
            time.sleep(0.01)
        raise AssertionError(f"timed out waiting for {event} {id}: {self.names()}")

    def stop(self):
        self.h.shutdown()
