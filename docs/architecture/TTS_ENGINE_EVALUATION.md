# TTS Engine Evaluation (Dual Voice Personalities)

## Host Probe Result (Windows 11)

PowerShell `System.Speech.Synthesis.SpeechSynthesizer` inspection on this host found **only `en-US` voices installed**:
- `Microsoft David Desktop` (`en-US`, Male)
- `Microsoft Zira Desktop` (`en-US`, Female)

No `en-GB` British voice is pre-installed on this Windows 11 image.

## Implementation & Honest Fallback

| Mode | Preferred Voice | Actual Runtime Behavior on This Host | Optional Upgrade Path |
|---|---|---|---|
| **`CINEMATIC`** | `en-GB` British Male (e.g. Kokoro `bm_george` or Windows `en-GB` pack) | Selects `en-GB` if present; otherwise falls back to `Microsoft David` (`en-US`) with `pitch=0.90, rate=0.96*speed` and explicitly reports `NOT INSTALLED (en-US fallback)` in Settings. | Install Windows `English (United Kingdom)` voice pack or enable OpenJarvis Kokoro sidecar. |
| **`NATURAL`** | Conversational `en-US` voice | Uses natural `en-US` voice (`pitch=1.0, rate=1.02*speed`). | Optional Kokoro `am_michael`/`af_heart` in Python 3.13 sidecar. |
