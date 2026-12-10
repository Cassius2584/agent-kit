"""Speech-to-Text over REST.

Primary: Speech-to-Text V2 `recognizers/_:recognize` on a regional endpoint with model chirp_3 (not available on
the global endpoint). Fallbacks: chirp_2, then V1 `latest_short`. Docs:
  https://docs.cloud.google.com/speech-to-text/docs/models/chirp-3
  https://cloud.google.com/speech-to-text/v2/docs/chirp-2-model
  https://cloud.google.com/speech-to-text/docs/reference/rest/v1/speech/recognize
Synchronous recognition is for audio under about a minute, which suits push-to-talk."""
import base64
import json
import urllib.error
import urllib.request
from .errors import VoiceError

MAX_BYTES = 9_000_000


def enable_hint(project):
    return (f"Run: gcloud services enable speech.googleapis.com --project {project}   "
            f"(or https://console.cloud.google.com/apis/library/speech.googleapis.com?project={project})")


def _post(url, token, project, body, opener=urllib.request.urlopen):
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST", headers={
        "Authorization": f"Bearer {token}", "x-goog-user-project": project, "Content-Type": "application/json"})
    try:
        with opener(req, timeout=30) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        try:
            err = json.load(e).get("error", {})
        except Exception:
            err = {}
        raise _HttpFail(e.code, err.get("message", ""), json.dumps(err.get("details", "")))
    except urllib.error.URLError:
        raise VoiceError("network", "Could not reach Google Speech-to-Text. Check the connection.")


class _HttpFail(Exception):
    def __init__(self, status, message, details=""):
        self.status, self.message, self.details = status, message, details


def transcribe_file(path, auth, project, stt_cfg, opener=urllib.request.urlopen):
    with open(path, "rb") as f:
        audio = f.read()
    if len(audio) > MAX_BYTES:
        raise VoiceError("audio_too_long", "That recording is too long to transcribe in one go.")
    if len(audio) < 1000:
        raise VoiceError("no_audio", "The recording was empty.")
    b64 = base64.b64encode(audio).decode()
    lang = stt_cfg.get("languageCode", "en-GB")
    models = [stt_cfg.get("model", "chirp_3")] + list(stt_cfg.get("fallbacks", []))
    last = None
    for model in models:
        token = auth.token()
        try:
            if model == "latest_short":
                data = _post("https://speech.googleapis.com/v1/speech:recognize", token, project,
                             {"config": {"languageCode": lang, "model": "latest_short"}, "audio": {"content": b64}}, opener)
                alts = [r["alternatives"][0] for r in data.get("results", []) if r.get("alternatives")]
            else:
                loc = stt_cfg.get("location", "us") if model == "chirp_3" else stt_cfg.get("chirp2Location", "us-central1")
                url = f"https://{loc}-speech.googleapis.com/v2/projects/{project}/locations/{loc}/recognizers/_:recognize"
                data = _post(url, token, project, {"config": {"autoDecodingConfig": {}, "languageCodes": [lang], "model": model},
                                                   "content": b64}, opener)
                alts = [r["alternatives"][0] for r in data.get("results", []) if r.get("alternatives")]
        except _HttpFail as e:
            if e.status == 401:
                auth.token(force=True)
            blob = f"{e.message} {e.details}"
            if e.status == 403 and ("SERVICE_DISABLED" in blob or "has not been used" in blob):
                raise VoiceError("stt_disabled", "Speech-to-Text is not enabled on the project. " + enable_hint(project))
            if e.status in (400, 404):
                last = VoiceError("stt_model", f"Model {model} was refused ({e.message[:120]}).")
                continue
            if e.status == 403:
                raise VoiceError("permission", "Not allowed to use Speech-to-Text on this project (check billing and roles).")
            raise VoiceError("stt_failed", f"Speech-to-Text failed with HTTP {e.status}.")
        text = " ".join(a.get("transcript", "").strip() for a in alts).strip()
        return {"text": text, "model": model, "confidence": (alts[0].get("confidence") if alts else None)}
    raise last or VoiceError("stt_failed", "No speech model accepted the request.")
