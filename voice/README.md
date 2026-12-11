# agent-kit voice helper

A long-running background process that gives Crew Room and Tutor a voice. Claude desktop artifacts can spawn child processes but can't reliably play audio while hidden, use the mic, or call other hosts, so the page starts this helper and talks to it over newline-delimited JSON on stdin/stdout.

Voice is an **optional add-on**. With `provider: "none"` (the default) the helper starts, answers `status`, and refuses `speak` with a clear `no_provider` error, so the apps stay text-only.

## Why Python

The low-latency path is Google's `StreamingSynthesize`, which exists only as **gRPC** (the REST API has `text:synthesize` only, about 1 s to first audio). The official Python client is the simplest gRPC route and its `google-cloud-texttospeech` package is the only dependency. Speech-to-Text uses plain REST from the standard library. Result: about 0.18 to 0.2 s from request to first audio through the helper. Python 3.12 in its own uv venv: `voice/setup.sh`.

## Setup

1. Install tools: `brew install sox` and the [Google Cloud CLI](https://cloud.google.com/sdk/docs/install). Run `voice/setup.sh` once.
2. Use a separate gcloud configuration so your normal one is untouched:
   `gcloud config configurations create tts && gcloud auth login && gcloud config set project YOUR_PROJECT`
3. Link billing to the project and enable the APIs:
   `gcloud services enable texttospeech.googleapis.com speech.googleapis.com --project YOUR_PROJECT`
   Billing: https://console.cloud.google.com/billing . The helper itself never enables anything.
4. Write the config (default path `~/Library/Application Support/agent-kit/voice/config.json`):

```json
{
  "provider": "google-chirp",
  "gcloudConfig": "tts",
  "projectId": "YOUR_PROJECT",
  "cast": { "atlas": "en-IN-Chirp3-HD-Iapetus", "tutor": "en-IN-Chirp3-HD-Iapetus" },
  "defaultVoice": "en-GB-Chirp3-HD-Puck",
  "rate": 1.0,
  "player": "sox",
  "stt": { "enabled": true, "model": "chirp_3", "location": "us", "languageCode": "en-GB" }
}
```

`player` is `sox`, `ffplay`, `null`, or `file:<path>` (a path ending in `/` gets `<id>.wav` per line; used for tests). `floorDir` overrides the shared floor directory. `prebufferMs` (default 400, 0 to 5000) is how much audio is held back before playback starts: on a slow or patchy connection (a phone hotspot) raise it to 800 to 1500 so a stall delays the start of a line rather than cutting a gap into the middle of it; 0 plays the first chunk at once.

5. Check it: `voice/status`, then `voice/say "Hello" --voice en-GB-Chirp3-HD-Puck`.

Free tiers (check current pricing): Chirp 3 HD gets 1M characters a month free, [Text-to-Speech pricing](https://cloud.google.com/text-to-speech/pricing); Speech-to-Text gets 60 minutes a month free, [Speech-to-Text pricing](https://cloud.google.com/speech-to-text/pricing). Billing must be enabled for both.

## Protocol

One JSON object per line. Requests (`id` is echoed back; one is made up for `speak` if missing):

| op | fields | effect |
|---|---|---|
| `speak` | `id`, `text`, `app` (`crew` or `tutor`), `voice` (full name or a `cast` key), `rate` 0.25 to 2, `priority` (number or high/normal/low) | queue a line for that app; streams synthesis and plays once `prebufferMs` of audio has arrived |
| `stop` | `app`? | stop the current line now |
| `clear` | `app`? | drop that app's queue (the current line keeps going) |
| `focus` | `app` | `tutor` = the Tutor window is in use: its speech gets floor priority over the crew |
| `listen.start` | | barge-in: stops speech at once, holds the queue, starts `sox -d` (16 kHz mono) to a private temp WAV |
| `listen.stop` | `id`? | stops recording, transcribes, deletes the audio, resumes the queue |
| `transcribe` | `id`, `path` | debug and test: send an existing WAV through the same STT code (file is kept) |
| `status` | | report state |
| `quit` | | stop and exit |

Events: `ready` (first line), `queued`, `started`, `first_audio` (`ms` from request start to the first audio chunk), `done`, `stopped` (`reason`: stopped, cleared, barge_in, shutdown), `waiting` (another app holds the floor), `preempted` (Tutor took the floor; the line is re-queued at the front and restarts), `listening`, `heard` (`text`, `model`), `focus`, `cleared`, `status`, `error` (`code`, plain `message`, optional `id`).

`status` returns `provider`, `voices_ok` (a real voice-list call), `stt_enabled` (read-only Service Usage check; `null` if it can't tell), `sox`, `gcloud`, plus queue and focus state.

Error codes: `bad_json`, `bad_request`, `unknown_op`, `too_long`, `no_provider`, `no_gcloud`, `auth`, `api_disabled`, `permission`, `quota`, `network`, `bad_voice`, `no_sox`, `no_player`, `stt_off`, `stt_disabled`, `stt_model`, `no_audio`, `mic_denied`, `config_missing`, `config_invalid`.

## The floor

Both helpers share `~/Library/Application Support/agent-kit/voice/floor.json` guarded by `floor.lock` (flock). The speaker refreshes it every 1.5 s. A claim older than 6 s or owned by a dead process counts as free, so a crash never blocks the other app. A higher-priority claim (Tutor with `focus` set to tutor) pre-empts the crew mid-line. The other helper waits (`waiting`) otherwise. Music ducking is not in the helper; the app still does it.

## Auth

The token comes from `gcloud auth print-access-token` under `CLOUDSDK_ACTIVE_CONFIG_NAME=<gcloudConfig>`, cached in memory, refreshed after 55 minutes or on a 401. Tokens and keys are never written to disk or logs, and events never contain them.

## Starting and restarting it (for the app)

Spawn `voice/helper <config.json>` with `desktop.childProcess`, read stdout lines, and wait for `ready`. If the process exits unexpectedly, restart with back-off (1 s, 2 s, 4 s, cap 30 s, reset after 60 s alive) and re-send `focus`; queued lines are lost, so re-issue what still matters. A helper whose stdin closes stops speaking, releases the floor, deletes temp audio and exits, so it never outlives the app. If `ready` never arrives or the first line is an `error` (`no_venv`, `config_*`), stay text-only and show the message. Send `status` at start and show `voices_ok` and `stt_enabled`.

## Privacy

- Text you send is processed by Google Cloud under your own project's billing; nothing goes anywhere else.
- Listening records only between `listen.start` and `listen.stop` (capped at 55 s), to a 0700 temp directory, and deletes the file after transcription (or on exit). No audio is kept. The first recording triggers a macOS microphone prompt for the app that launched the helper.
- No tokens, keys, text or transcripts are logged by the helper. Do not put a `GOOGLE_APPLICATION_CREDENTIALS` key in the config.
- Speech-to-Text defaults to V2 `chirp_3` on the regional `us` endpoint ([docs](https://docs.cloud.google.com/speech-to-text/docs/models/chirp-3); not available on the global endpoint), falling back to `chirp_2` (`us-central1`) and then V1 `latest_short`. `en-GB` support for `chirp_3` is not confirmed in the docs; the fallback covers a refusal.

## Tests

`voice/.venv/bin/python -m unittest discover -s voice/tests -t voice` (no network, fakes for synthesis, player, recorder and STT; two-helper floor tests included). Live, opt-in: `voice/.venv/bin/python voice/tests/live_test.py <config.json>` (about 60 characters, writes a WAV, no sound).
