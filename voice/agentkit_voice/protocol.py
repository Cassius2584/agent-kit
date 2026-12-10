"""Newline-delimited JSON protocol: parse one request line into a validated dict."""
import json
from .errors import VoiceError

APPS = ("crew", "tutor")
OPS = {"speak", "stop", "clear", "focus", "listen.start", "listen.stop", "transcribe", "status", "quit"}
PRIORITIES = {"high": 1, "normal": 0, "low": -1}
MAX_TEXT = 5000


def parse_line(line):
    line = line.strip()
    if not line:
        return None
    try:
        req = json.loads(line)
    except ValueError:
        raise VoiceError("bad_json", "That line is not valid JSON.")
    if not isinstance(req, dict) or not isinstance(req.get("op"), str):
        raise VoiceError("bad_request", 'Each request must be a JSON object with an "op" string.')
    op = req["op"]
    if op not in OPS:
        raise VoiceError("unknown_op", f'Unknown op "{op}".')
    if "id" in req and not isinstance(req["id"], (str, int)):
        raise VoiceError("bad_request", '"id" must be a string or number.')
    app = req.get("app")
    if app is not None and app not in APPS:
        raise VoiceError("bad_request", '"app" must be "crew" or "tutor".')
    if op in ("speak", "focus") and app is None:
        raise VoiceError("bad_request", f'"{op}" needs "app" ("crew" or "tutor").')
    if op == "speak":
        text = req.get("text")
        if not isinstance(text, str) or not text.strip():
            raise VoiceError("bad_request", '"speak" needs non-empty "text".')
        if len(text) > MAX_TEXT:
            raise VoiceError("too_long", f"Text is {len(text)} characters; the limit is {MAX_TEXT}.")
        rate = req.get("rate")
        if rate is not None and (isinstance(rate, bool) or not isinstance(rate, (int, float)) or not 0.25 <= rate <= 2.0):
            raise VoiceError("bad_request", '"rate" must be a number from 0.25 to 2.0.')
        pr = req.get("priority", 0)
        if isinstance(pr, str):
            if pr not in PRIORITIES:
                raise VoiceError("bad_request", '"priority" must be a number or high/normal/low.')
            pr = PRIORITIES[pr]
        if isinstance(pr, bool) or not isinstance(pr, (int, float)):
            raise VoiceError("bad_request", '"priority" must be a number or high/normal/low.')
        req["priority"] = pr
        if "voice" in req and not isinstance(req["voice"], str):
            raise VoiceError("bad_request", '"voice" must be a string.')
    if op == "transcribe" and not isinstance(req.get("path"), str):
        raise VoiceError("bad_request", '"transcribe" needs a "path".')
    return req
