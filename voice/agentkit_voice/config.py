"""Config loading. A JSON file whose path is the helper's argument."""
import json
import os
from .errors import VoiceError

DEFAULT_DIR = os.path.expanduser("~/Library/Application Support/agent-kit/voice")
DEFAULT_CONFIG = os.path.join(DEFAULT_DIR, "config.json")
PROVIDERS = ("none", "google-chirp")
DEFAULTS = {
    "provider": "none",
    "gcloudConfig": "tts",
    "projectId": None,
    "cast": {},            # role or name -> voice, e.g. {"atlas": "en-IN-Chirp3-HD-Iapetus"}
    "defaultVoice": "en-GB-Chirp3-HD-Puck",
    "rate": 1.0,
    "player": "sox",       # sox | ffplay | null | file:<path> (a directory path ending in / gets <id>.wav)
    "sampleRate": 24000,
    "floorDir": DEFAULT_DIR,
    "stt": {"enabled": True, "model": "chirp_3", "location": "us", "languageCode": "en-GB", "fallbacks": ["chirp_2", "latest_short"]},
    "maxListenSeconds": 55,
    "prebufferMs": 400,    # audio held back before playback starts, so a slow connection stalls before speech, not mid-sentence
}


def load(path=None, overrides=None):
    cfg = json.loads(json.dumps(DEFAULTS))
    if path:
        try:
            with open(path, encoding="utf8") as f:
                data = json.load(f)
        except FileNotFoundError:
            raise VoiceError("config_missing", f"Config file not found: {path}")
        except ValueError as e:
            raise VoiceError("config_invalid", f"Config file is not valid JSON ({e}).")
        if not isinstance(data, dict):
            raise VoiceError("config_invalid", "Config file must contain a JSON object.")
        _merge(cfg, data)
    if overrides:
        _merge(cfg, overrides)
    return validate(cfg)


def _merge(base, extra):
    for k, v in extra.items():
        if isinstance(v, dict) and isinstance(base.get(k), dict) and k != "cast":
            _merge(base[k], v)
        else:
            base[k] = v


def validate(cfg):
    if cfg["provider"] not in PROVIDERS:
        raise VoiceError("config_invalid", f'provider must be one of {", ".join(PROVIDERS)} (got "{cfg["provider"]}").')
    if cfg["provider"] == "google-chirp" and not cfg.get("projectId"):
        raise VoiceError("config_invalid", 'provider "google-chirp" needs "projectId" (your Google Cloud project id).')
    if not isinstance(cfg["cast"], dict) or not all(isinstance(v, str) for v in cfg["cast"].values()):
        raise VoiceError("config_invalid", '"cast" must map names to voice strings.')
    r = cfg["rate"]
    if isinstance(r, bool) or not isinstance(r, (int, float)) or not 0.25 <= r <= 2.0:
        raise VoiceError("config_invalid", '"rate" must be a number from 0.25 to 2.0.')
    p = cfg["player"]
    if not (p in ("sox", "ffplay", "null") or (isinstance(p, str) and p.startswith("file:") and len(p) > 5)):
        raise VoiceError("config_invalid", '"player" must be sox, ffplay, null or file:<path>.')
    b = cfg["prebufferMs"]
    if isinstance(b, bool) or not isinstance(b, (int, float)) or not 0 <= b <= 5000:
        raise VoiceError("config_invalid", '"prebufferMs" must be a number from 0 to 5000.')
    return cfg


def resolve_voice(cfg, name):
    """A role from the cast, a full voice name, or the default."""
    v = cfg["cast"].get(name, name) if name else cfg["defaultVoice"]
    parts = v.split("-Chirp3-HD-")
    if len(parts) != 2 or len(parts[0]) < 4 or not parts[1]:
        raise VoiceError("bad_voice", f'"{v}" is not a Chirp 3 HD voice name like en-GB-Chirp3-HD-Puck.')
    return v
