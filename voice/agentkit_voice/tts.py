"""Streaming synthesis. Google Chirp 3 HD over gRPC StreamingSynthesize (REST has no streaming method)."""
import re
import threading
from .errors import VoiceError


def split_text(text, limit=700):
    """Sentence-aware pieces so each streamed input stays small."""
    parts, cur = [], ""
    for s in re.split(r"(?<=[.!?])\s+", text.strip()):
        if cur and len(cur) + len(s) + 1 > limit:
            parts.append(cur)
            cur = s
        else:
            cur = f"{cur} {s}".strip()
        while len(cur) > limit:
            cut = cur.rfind(" ", 0, limit)
            cut = cut if cut > 0 else limit
            parts.append(cur[:cut])
            cur = cur[cut:].strip()
    if cur:
        parts.append(cur)
    return parts


class Stream:
    """Iterable of PCM chunks with cancel()."""
    def __init__(self, it, cancel=None):
        self._it, self._cancel = it, cancel

    def __iter__(self):
        return self._it

    def cancel(self):
        if self._cancel:
            try:
                self._cancel()
            except Exception:
                pass


def map_google_error(e):
    name = type(e).__name__
    msg = str(e)
    if "SERVICE_DISABLED" in msg or "has not been used" in msg:
        return VoiceError("api_disabled", "The Text-to-Speech API is not enabled on the project. "
                          "Run: gcloud services enable texttospeech.googleapis.com")
    if name in ("Unauthenticated",) or "UNAUTHENTICATED" in msg:
        return VoiceError("auth", "Google rejected the access token. Run gcloud auth login for the voice config.")
    if name == "PermissionDenied":
        return VoiceError("permission", "The signed-in account is not allowed to use Text-to-Speech on this project (check billing and roles).")
    if name == "ResourceExhausted":
        return VoiceError("quota", "Text-to-Speech quota exceeded.")
    if name in ("ServiceUnavailable", "DeadlineExceeded", "RetryError"):
        return VoiceError("network", "Could not reach Google Text-to-Speech. Check the connection.")
    if name == "InvalidArgument":
        return VoiceError("bad_voice", f"Google rejected the request: {msg[:160]}")
    return VoiceError("synth_failed", f"Speech synthesis failed ({name}).")


class GoogleSynth:
    def __init__(self, auth, project_id, sample_rate=24000):
        self.auth, self.project, self.rate = auth, project_id, sample_rate
        self._client = None
        self._gen = -1
        self._lock = threading.Lock()

    def client(self, force=False):
        with self._lock:
            token = self.auth.token(force=force)
            if self._client is None or self._gen != self.auth.generation:
                from google.cloud import texttospeech as tts
                from google.oauth2.credentials import Credentials
                self._client = tts.TextToSpeechClient(credentials=Credentials(token, quota_project_id=self.project))
                self._gen = self.auth.generation
            return self._client

    def warm(self):
        try:
            self.client().list_voices(language_code="en-GB")
            return True
        except VoiceError:
            raise
        except Exception as e:
            raise map_google_error(e)

    def voices_ok(self):
        try:
            return len(self.client().list_voices(language_code="en-GB").voices) > 0, None
        except VoiceError as e:
            return False, e
        except Exception as e:
            return False, map_google_error(e)

    def stream(self, text, voice, rate=1.0):
        from google.cloud import texttospeech as tts
        try:
            client = self.client()
        except VoiceError:
            raise
        cfg = tts.StreamingSynthesizeConfig(
            voice=tts.VoiceSelectionParams(name=voice, language_code=voice[:5]),
            streaming_audio_config=tts.StreamingAudioConfig(
                audio_encoding=tts.AudioEncoding.PCM, sample_rate_hertz=self.rate, speaking_rate=rate))
        pieces = split_text(text)

        def reqs():
            yield tts.StreamingSynthesizeRequest(streaming_config=cfg)
            for p in pieces:
                yield tts.StreamingSynthesizeRequest(input=tts.StreamingSynthesisInput(text=p))

        call = {}

        def gen():
            try:
                resp = client.streaming_synthesize(reqs())
                call["c"] = resp
                for r in resp:
                    if r.audio_content:
                        yield r.audio_content
            except VoiceError:
                raise
            except Exception as e:
                if call.get("cancelled"):
                    return
                raise map_google_error(e)

        def cancel():
            call["cancelled"] = True
            c = call.get("c")
            if c is not None and hasattr(c, "cancel"):
                c.cancel()

        return Stream(gen(), cancel)
