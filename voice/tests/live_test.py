#!/usr/bin/env python3
"""Opt-in live test (real Google calls, tiny): run `voice/.venv/bin/python voice/tests/live_test.py <config.json>`.
Speaks one short line to a WAV (never out loud), measures first audio, then sends that WAV through the
STT path. Uses about 60 TTS characters and about 3 s of STT audio. Skips STT with the enable command if the
Speech-to-Text API is off (it never enables anything)."""
import json
import os
import sys
import tempfile
import threading
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from agentkit_voice import config
from agentkit_voice.main import build

cfg = config.load(sys.argv[1], {"player": "file:" + os.path.join(tempfile.mkdtemp(), "live.wav")})
ev, cv = [], threading.Condition()


def emit(e):
    print(json.dumps(e))
    with cv:
        ev.append(e)
        cv.notify_all()


def wait(kind, timeout=30):
    with cv:
        cv.wait_for(lambda: any(e["event"] in (kind, "error") for e in ev), timeout)
        e = next((e for e in ev if e["event"] in (kind, "error")), None)
        ev.clear()
        return e


h = build(cfg, emit)
h.start()
h.synth.warm()
h.handle({"op": "speak", "id": "live", "app": "crew", "text": "Testing the voice helper round trip.", "priority": 0})
e = wait("done")
assert e and e["event"] == "done", e
wav = cfg["player"][5:]
h.handle({"op": "transcribe", "id": "stt", "path": wav})
e = wait("heard")
if e["event"] == "error" and e["code"] == "stt_disabled":
    print("STT BLOCKED:", e["message"])
else:
    assert e["event"] == "heard", e
    assert "round trip" in e["text"].lower(), e
    print("STT OK:", e["text"])
h.shutdown()
