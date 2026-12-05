# OpenJarvis Voice System & "Hey J.A.R.V.I.S." Design Blueprint

**Inspected Files:**
- `src/openjarvis/speech/_stubs.py`, `__init__.py`, `_discovery.py`, `_tts_discovery.py`
- `src/openjarvis/speech/faster_whisper.py`, `openai_whisper.py`, `deepgram.py`
- `src/openjarvis/speech/tts.py`, `kokoro_tts.py`, `openai_tts.py`, `cartesia_tts.py`, `elevenlabs_tts.py`
- `src/openjarvis/speech/voice_io.py`
- `src/openjarvis/cli/_voice_chat.py`
- `src/openjarvis/server/api_routes.py` (`speech_router` `/v1/speech/*`)
- `src/openjarvis/tools/audio_tool.py`, `text_to_speech.py`
- `frontend/src/hooks/useSpeech.ts`, `frontend/src/hooks/useTts.ts`

---

## 1. Critical Distinction Across the 5 Voice Capabilities

OpenJarvis's source code proves that these five capabilities have **very different implementation statuses**:

| Capability | OpenJarvis Implementation | Actual Mechanism Verified in Source | Complete for Always-On Desktop Voice? |
|---|---|---|---|
| **1. Speech Recognition (STT)** | `SpeechBackend` + `SpeechRegistry` (`faster_whisper.py`, `openai_whisper.py`, `deepgram.py`) | Local `FasterWhisperBackend` (CTranslate2) + cloud OpenAI `whisper-1` + Deepgram `nova-2`; `hotwords` vocabulary bias on Faster-Whisper & OpenAI | **Yes** (turn-based utterance transcription) |
| **2. Speech Synthesis (TTS)** | `TTSBackend` + `TTSRegistry` (`kokoro_tts.py`, `openai_tts.py`, `cartesia_tts.py`, `elevenlabs_tts.py`) | Local `KokoroTTSBackend` (`hexgrad/Kokoro-82M`, 24 kHz, British male `bm_george`) + cloud Cartesia (`British Butler`), OpenAI (`onyx`), ElevenLabs | **Yes** (with sentence-chunked pipelining in `cli/_voice_chat.py`) |
| **3. Voice Activity Detection (VAD)** | `voice_io.py:record_until_silence()` + optional `vad_filter=True` in `FasterWhisperBackend` | `record_until_silence()` uses **energy RMS thresholding** (`_SILENCE_THRESHOLD = 500`, 1.5s trailing silence, 5.0s startup timeout, 30s ceiling). `faster-whisper`'s internal `vad_filter=True` runs only *after* recording when `hotwords` is set. | **Partial** (RMS threshold misfires in noisy rooms; no streaming neural VAD loop) |
| **4. Wake-Word Detection** | **NOT IMPLEMENTED** | Only a docstring mention in `speech/_stubs.py:48-49` describing Whisper's `hotwords` text bias parameter. No acoustic wake-word spotting library (`openWakeWord`, Porcupine, etc.) exists anywhere in `pyproject.toml` or `src/`. | **No** |
| **5. Continuous Listening** | **NOT IMPLEMENTED** | CLI (`cli/_voice_chat.py:204`) waits for `input("You> [type, or press Enter to speak] ")` (push-to-talk). Web/Tauri (`useSpeech.ts`) starts/stops `MediaRecorder` on mic button click. | **No** |

---

## 2. Deep Dive: OpenJarvis Implemented Speech Components

### A. Speech-to-Text (`SpeechBackend` & `SpeechRegistry`)
- **Interface (`speech/_stubs.py`)**: `SpeechBackend(ABC)` defines `transcribe(audio: bytes, *, format="wav", language=None, hotwords=None) -> TranscriptionResult`, `health() -> bool`, and `supported_formats() -> List[str]`.
- **Discovery (`speech/_discovery.py`)**: `DISCOVERY_ORDER = ["faster-whisper", "openai", "deepgram"]`.
- **Local `FasterWhisperBackend` (`speech/faster_whisper.py`)**:
  - Uses `faster_whisper.WhisperModel` (CTranslate2).
  - `_resolve_compute_type()` probes `ctranslate2.get_supported_compute_types(device)` and automatically falls back from `float16` to `int8`/`float32` on CPU-only Windows hosts.
  - **Windows-specific fix**: Writes audio with `NamedTemporaryFile(..., delete=False)` and closes the handle before calling `model.transcribe(tmp.name)`, because PyAV fails with `EACCES` on Windows when reopening an open temp file.
  - When `hotwords` is passed, sets `kwargs["hotwords"] = hotwords` and `kwargs["vad_filter"] = True` (preventing Whisper from hallucinating the hotword in silence/noise).
- **Note on `AudioTranscribeTool` (`tools/audio_tool.py:110`)**: The agent-callable tool returns `"Local transcription provider is not yet implemented."` for `provider="local"`—local Faster-Whisper is wired via `speech_backend` / `/v1/speech/transcribe` and `cli/_voice_chat.py`, not via `AudioTranscribeTool`.

### B. Text-to-Speech (`TTSBackend` & `TTSRegistry`)
- **Interface (`speech/tts.py`)**: `TTSBackend(ABC)` defines `synthesize(text, *, voice_id="", speed=1.0, output_format="mp3") -> TTSResult`, `available_voices()`, `health()`.
- **Discovery (`speech/_tts_discovery.py`)**: `TTS_BACKEND_ORDER = ("kokoro", "openai_tts", "cartesia", "elevenlabs")`.
  - Backend-specific default voices: `kokoro -> "bm_george"` (British male!), `openai_tts -> "onyx"`, `cartesia -> ""` (internally defaults in `cartesia_tts.py:92` to `"a0e99841-438c-4a64-b679-ae501e7d6091"`, described as `"British Butler"`).
- **Local `KokoroTTSBackend` (`speech/kokoro_tts.py`)**:
  - Uses `hexgrad/Kokoro-82M` (24 kHz WAV via `soundfile` + `numpy`) and caches an `OrderedDict` LRU of up to `max_cached_pipelines=4` `KPipeline` instances sharing one `KModel` on `cuda`/`mps`/`cpu`.
  - **Windows Smart App Control mitigation (`_import_kokoro()`)**: Temporarily stubs `spacy` on the importing thread if Windows Smart App Control blocks spaCy's unsigned extension DLLs (so non-English espeak voices survive even if English spaCy G2P fails; note that `espeak-ng` on `PATH` is still recommended for OOV English words).
- **Pipelined Sentence Playback (`cli/_voice_chat.py`)**:
  - Splits replies at sentence boundaries (`_SENTENCE_BREAK`, merging chunks `< 20` chars via `_MIN_SPEECH_CHUNK_CHARS`), synthesizes chunk 0 immediately, and runs a 1-slot bounded prefetch thread (`_play_pipelined`) so playback starts after the first sentence instead of waiting for the entire reply.

### C. Audio Input / Output & HTTP Endpoints
- **Audio I/O (`speech/voice_io.py`)**: Uses `sounddevice` (PortAudio wrapper) + `soundfile` at 16 kHz mono 16-bit PCM for capture and 24 kHz float32 for playback. Does **not** expose audio device enumeration/selection UI (always opens the OS default input/output device).
- **HTTP API (`server/api_routes.py`)**: Exposes `POST /v1/speech/transcribe` (multipart form with `hotwords` capped at 200 chars), `GET /v1/speech/health`, `POST /v1/speech/synthesize` (capped at `_MAX_TTS_CHARS = 5000`, returns `audio/wav`), and `GET /v1/speech/tts/health`.

---

## 3. Designing "Hey J.A.R.V.I.S." Safely and Efficiently for Windows

To deliver J.A.R.V.I.S. Desktop's Voice Intelligence requirements—wake phrase **"Hey J.A.R.V.I.S."**, **cinematic British J.A.R.V.I.S. voice** + **natural conversational voice**, and **trusted automation**—without burning CPU/battery on Dell 14 Plus (Intel Core Ultra 7 256V, 16 GB RAM):

See [voice-pipeline.mmd](../diagrams/voice-pipeline.mmd).

```mermaid
flowchart TD
    Mic["Microphone Stream\n(16 kHz Mono PCM, Ring Buffer)"] --> WakeWord["Stage 1: Always-On Wake-Word Spotter\n(openWakeWord / Porcupine, Lightweight Local)"]
    WakeWord -->|"Idle / No Match"| Mic
    WakeWord -->|"Detected: 'Hey J.A.R.V.I.S.'"| Chime["HUD Chime & Core State -> LISTENING\n(AudioSynthesizer + ArcReactorCore)"]
    Chime --> VAD["Stage 2: Neural Voice Activity Detection\n(Silero VAD / WebRTC VAD + Hangover Timer)"]
    VAD -->|"End-of-Speech Silence"| STT["Stage 3: Speech-to-Text\n(Faster-Whisper / Groq Whisper API)"]
    STT -->|"Transcript + Hotword Bias ('JARVIS')"| Intent["Stage 4: Electron Main Control Plane\n(ChatService / AIProviderManager)"]
    Intent -->|"Sensitive Action?"| Approval{"Approval Gate\n(Trusted Allowlist vs Prompt)"}
    Approval -->|"Requires Approval"| PromptUI["HUD Confirmation Modal\n(User Approve / Deny)"]
    Approval -->|"Allowlisted / Chat"| LLM["Reasoning Response\n(Gemini / Groq / Local Ollama)"]
    PromptUI -->|"Approved"| LLM
    LLM --> ModeSelect{"Voice Mode Selection"}
    ModeSelect -->|"Mode A: Cinematic British J.A.R.V.I.S."| BritishTTS["Kokoro TTS ('bm_george') or\nCartesia/ElevenLabs British Voice"]
    ModeSelect -->|"Mode B: Natural Conversational"| NaturalTTS["Kokoro TTS ('am_michael' / 'af_heart') or\nCloud Conversational Voice"]
    BritishTTS --> SentencePipe["Sentence-Chunked Pipelined Playback\n(Core State -> SPEAKING + Barge-In Support)"]
    NaturalTTS --> SentencePipe
    SentencePipe -->|"Barge-In / Playback Complete"| Mic
```

### Recommended 4-Stage Windows Pipeline
1. **Stage 1 — Dedicated Lightweight Wake-Word Spotter (Always-On, <2% CPU)**:
   - **Never run Whisper continuously** for wake-word detection—continuous Whisper transcription wastes CPU/battery and triggers false activations.
   - Use **Picovoice Porcupine** (native Node/Electron or Python SDK with custom `"Hey Jarvis"` `.ppn` model, ~1–2% CPU, commercial free tier for personal use) or **openWakeWord** (ONNX Runtime CPU/DirectML, open-source, custom `"hey jarvis"` model, ~2–4% CPU).
   - Maintain a **1.5-second circular pre-roll ring buffer** of 16 kHz mono PCM so audio immediately following `"Hey J.A.R.V.I.S."` is never clipped.
   - **Privacy & Mute Controls**: Require an explicit UI toggle (`Wake Word Armed`), show a persistent Arc Reactor indicator (`IDLE` vs `LISTENING`), and support a global push-to-talk hotkey alongside `Ctrl+Shift+J` (`src/main/index.ts:76`).
2. **Stage 2 — Neural VAD + Endpointing (Silero VAD ONNX)**:
   - Replace OpenJarvis's naive RMS `500` threshold (`voice_io.py`) with **Silero VAD** (tiny ~2 MB ONNX model, <1 ms per 30 ms frame) + echo-cancellation / playback gating so J.A.R.V.I.S. does not trigger itself while speaking (`SPEAKING` state).
   - Add **barge-in support**: if the user speaks or triggers wake-word during TTS playback, immediately stop audio playback and transition `CoreVisualState` from `speaking` to `listening`.
3. **Stage 3 — Modular STT (`FasterWhisperBackend` or Groq Whisper API)**:
   - **Offline / Private**: OpenJarvis's `FasterWhisperBackend` (`small.en` or `base.en` with `compute_type="int8"`, `hotwords="JARVIS"`, `vad_filter=True`).
   - **Ultra-low-latency Cloud**: Existing Groq API key already supports Groq's `whisper-large-v3-turbo` via OpenAI-compatible `/openai/v1/audio/transcriptions` in ~200–400 ms.
4. **Stage 4 — Dual-Mode TTS (`KokoroTTSBackend` + Cloud Option) with Sentence Pipelining**:
   - **Mode A — Cinematic British J.A.R.V.I.S. Voice**: `KokoroTTSBackend` with `bm_george` or `bm_lewis` locally (or Cartesia `British Butler` / ElevenLabs when cloud TTS is enabled), paired with J.A.R.V.I.S.'s crisp system-prompt persona.
   - **Mode B — Natural Conversational Voice**: `KokoroTTSBackend` with `am_michael` / `af_heart` (or natural conversational system prompt tuning—less formal, no `"Sir"` every turn).
   - Reuse OpenJarvis's `_split_for_speech()` + 1-slot prefetch pipeline (`cli/_voice_chat.py`) so the first sentence speaks within ~300–600 ms while subsequent sentences synthesize in parallel.
   - Expose **Windows audio device selection** (`navigator.mediaDevices.enumerateDevices()` in Electron renderer or `sounddevice.query_devices()` in sidecar) since OpenJarvis lacks device selection.
