"""Entry points: the long-running helper (stdin/stdout JSON lines) and the small CLIs."""
import argparse
import json
import shutil
import sys
import threading
import time

from . import VERSION
from . import config as configmod
from .auth import GcloudAuth
from .engine import Helper
from .errors import VoiceError
from .floor import Floor
from .player import make_factory
from .recorder import SoxRecorder
from .stt import transcribe_file
from .tts import GoogleSynth


def build(cfg, emit):
    tools = {"sox": shutil.which("sox"), "gcloud": shutil.which("gcloud")}
    synth = auth = transcriber = None
    if cfg["provider"] == "google-chirp":
        auth = GcloudAuth(cfg["gcloudConfig"])
        synth = GoogleSynth(auth, cfg["projectId"], cfg["sampleRate"])
        transcriber = lambda path: transcribe_file(path, auth, cfg["projectId"], cfg["stt"])
        tools["stt_probe"] = lambda: _stt_probe(auth, cfg["projectId"])
    recorder = SoxRecorder(cfg["maxListenSeconds"]) if tools["sox"] else None
    floor = Floor(cfg["floorDir"])
    return Helper(cfg, emit, synth=synth, player_factory=make_factory(cfg["player"], cfg["sampleRate"]),
                  floor=floor, recorder=recorder, transcriber=transcriber, auth=auth, tools=tools)


def _stt_probe(auth, project):
    """Read-only check that speech.googleapis.com is enabled (Service Usage GET; never enables anything)."""
    import urllib.request, urllib.error
    url = f"https://serviceusage.googleapis.com/v1/projects/{project}/services/speech.googleapis.com"
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {auth.token()}", "x-goog-user-project": project})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            st = json.load(r).get("state")
        return (st == "ENABLED", "enabled" if st == "ENABLED" else f"state {st}")
    except Exception as e:
        return (None, f"could not check ({type(e).__name__})")


def stdout_emit(ev):
    sys.stdout.write(json.dumps(ev, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def helper_main(argv=None):
    ap = argparse.ArgumentParser(prog="helper", description="agent-kit voice helper (JSON lines on stdin/stdout)")
    ap.add_argument("config", nargs="?", help="path to config JSON")
    ap.add_argument("--sink", help="override player: null or file:<path> (tests)")
    a = ap.parse_args(argv)
    try:
        cfg = configmod.load(a.config, {"player": a.sink} if a.sink else None)
    except VoiceError as e:
        stdout_emit({"event": "error", "code": e.code, "message": e.message})
        return 2
    h = build(cfg, stdout_emit)
    h.start()
    if h.synth is not None:  # warm the token and gRPC channel so the first line isn't slow (costs no characters)
        def warm():
            try:
                h.synth.warm()
            except VoiceError as e:
                stdout_emit({"event": "error", "code": e.code, "message": e.message})
        threading.Thread(target=warm, daemon=True).start()
    stdout_emit({"event": "ready", "version": VERSION, "provider": cfg["provider"], "pid": __import__("os").getpid()})
    for line in sys.stdin:
        h.handle_line(line)
        if h.quit:
            break
    h.shutdown()  # stdin closed (the app died or quit): stop speaking, drop the floor, delete temp audio
    return 0


def _cli_cfg(a):
    ov = {}
    if a.sink:
        ov["player"] = a.sink
    path = a.config or (configmod.DEFAULT_CONFIG if __import__("os").path.exists(configmod.DEFAULT_CONFIG) else None)
    return configmod.load(path, ov)


def say_main(argv=None):
    ap = argparse.ArgumentParser(prog="say", description="Speak one line through the voice helper code")
    ap.add_argument("text")
    ap.add_argument("--voice", default=None)
    ap.add_argument("--app", default="crew", choices=["crew", "tutor"])
    ap.add_argument("--rate", type=float)
    ap.add_argument("--config")
    ap.add_argument("--sink")
    a = ap.parse_args(argv)
    try:
        cfg = _cli_cfg(a)
    except VoiceError as e:
        print(f"error ({e.code}): {e.message}", file=sys.stderr)
        return 2
    finished = threading.Event()
    result = {"code": 0}

    def emit(ev):
        print(json.dumps(ev), flush=True)
        if ev["event"] in ("done", "stopped"):
            finished.set()
        if ev["event"] == "error":
            result["code"] = 1
            finished.set()
    h = build(cfg, emit)
    h.start()
    req = {"op": "speak", "id": "cli", "app": a.app, "text": a.text, "priority": 0}
    if a.voice:
        req["voice"] = a.voice
    if a.rate:
        req["rate"] = a.rate
    h.handle_line(json.dumps(req))
    finished.wait(120)
    h.shutdown()
    return result["code"]


def status_main(argv=None):
    ap = argparse.ArgumentParser(prog="status")
    ap.add_argument("--sink")
    ap.add_argument("--config")
    a = ap.parse_args(argv)
    try:
        cfg = _cli_cfg(a)
    except VoiceError as e:
        print(f"error ({e.code}): {e.message}", file=sys.stderr)
        return 2
    h = build(cfg, lambda ev: print(json.dumps(ev, indent=2)))
    h.handle_line('{"op":"status"}')
    return 0
