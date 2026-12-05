# Voice Intelligence Architecture

**Implemented Modules:**
- Main process: `src/main/services/voice/{types.ts,sttService.ts,wakeWordService.ts,voiceManager.ts,index.ts}`
- Renderer: `src/renderer/services/voiceRuntime.ts` (`startPushToTalkCapture`, `speakWithPersonality`, `inspectBrowserTtsVoices`, `stopSpeaking`)
- UI Integration: `src/renderer/App.tsx`, `BottomCommandBar.tsx`, `SettingsView.tsx`

---

## 1. Pipeline

See [voice-pipeline](../diagrams/voice-intelligence-pipeline.mmd).

1. **Push-to-Talk Capture**: `startPushToTalkCapture()` requests mic access via `navigator.mediaDevices.getUserMedia`, computes real RMS energy levels (`AnalyserNode`) for `BottomCommandBar`'s waveform bars, enforces a 30s duration cap, and sends `Uint8Array` audio bytes over `jarvis:voice:transcribe`.
2. **STT (`VoiceSttService`)**: Validates payload bounds (`64 B .. 10 MB`, `<= 60s`) and calls either Groq Whisper (`whisper-large-v3-turbo`, API key kept in Electron main) or optional local loopback sidecar (`/v1/audio/transcriptions`).
3. **Dual TTS (`voiceRuntime.ts`)**: `CINEMATIC` vs. `NATURAL` profiles via Web Speech `speechSynthesis`, with mute, volume, speed (`0.75x–1.5x`), auto-speak toggle, and immediate `MUTE TTS` interruption.
4. **Wake-Word (`"Hey J.A.R.V.I.S."`)**: Managed via `HonestLocalWakeWordAdapter` reporting unavailability truthfully until a local keyword spotter (`openWakeWord` / Porcupine) is installed.
