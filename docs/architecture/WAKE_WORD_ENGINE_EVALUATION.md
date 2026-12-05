# Wake-Word Engine Evaluation ("Hey J.A.R.V.I.S.")

## Evaluated Options

| Engine | Local Execution | Custom `"Hey J.A.R.V.I.S."` Support | Windows 11 / Node / Python Notes | Mission 06 Status |
|---|---|---|---|---|
| **openWakeWord (ONNX)** | Yes (CPU, ~40–80 MB RAM) | Yes (comes with pre-trained `hey_jarvis` model!) | Requires Python 3.11–3.13 + ONNX Runtime or Node `onnxruntime-node` audio pipeline | **Recommended Future Engine (Not Yet Installed)** |
| **Picovoice Porcupine** | Yes (~20–40 MB RAM) | Custom `.ppn` requires Picovoice Console training + AccessKey | Native Node bindings exist (`@picovoice/porcupine-node`), requires user AccessKey | **Alternative Option** |
| **HonestLocalWakeWordAdapter (Implemented)** | N/A | Reports `supported: false` | Zero background CPU/RAM; prevents false wake-word claims or silent cloud mic streaming | **Implemented in Mission 06** |

## Decision

No background microphone streaming occurs in Mission 06. Push-to-talk is active and verified, and `HonestLocalWakeWordAdapter` exposes the `IWakeWordEngine` contract for a future `openWakeWord` (`hey_jarvis`) worker in Mission 07.
