# Windows 11 & Hardware Compatibility Analysis

**Target Hardware & Environment:**
- **Laptop**: Dell 14 Plus DB14250
- **CPU**: Intel Core Ultra 7 256V (Lunar Lake, 8 cores: 4P + 4E, integrated NPU)
- **RAM**: 16 GB unified LPDDR5X (shared between CPU, Intel Arc 140V iGPU, and OS)
- **GPU**: Intel Arc 140V integrated graphics (shared system memory, no discrete NVIDIA CUDA / AMD ROCm VRAM)
- **OS**: Windows 11
- **Installed Runtimes**: Python `3.14.7`, Node.js `24.21.0`

**Inspected Upstream Files:**
- `pyproject.toml`, `deploy/windows/install.ps1`, `deploy/windows/jarvis-service.ps1`, `docs/getting-started/windows-native.md`, `docs/getting-started/wsl2.md`
- `src/openjarvis/core/config.py`, `src/openjarvis/intelligence/model_catalog.py`, `src/openjarvis/speech/{faster_whisper,kokoro_tts,voice_io}.py`, `src/openjarvis/telemetry/{energy_monitor,energy_rapl}.py`, `src/openjarvis/tools/storage/sqlite.py`

---

## 1. Python Version Incompatibility (`Python 3.14.7` vs. `<3.14`)

- **Verified Upstream Constraint (`pyproject.toml:10-14`)**:
  ```toml
  # Upper bound: numpy 2.2.x (pinned transitively via datasets/pandas) ships no
  # cp314 Windows wheel, so under Python 3.14 uv would compile numpy from source
  # (Meson) and fail on Windows boxes without a C toolchain (#350). Cap to the
  # range that has prebuilt wheels; matches the classifiers (3.11–3.13).
  requires-python = ">=3.11,<3.14"
  ```
- **Verified Installer Check (`deploy/windows/install.ps1:207-213`)**: Explicitly rejects Python `3.14` on Windows and looks for `3.11 – 3.13`.
- **Recommendation**: **Do NOT downgrade or modify your system Python 3.14.7.** Instead, if/when you install OpenJarvis or a Python voice/memory sidecar, create an isolated **Python 3.13** environment via `uv` (`uv python install 3.13` / `uv venv --python 3.13`) inside a dedicated sidecar folder or `%LOCALAPPDATA%`.

---

## 2. Windows Installation & Native Build Requirements

Running OpenJarvis natively on Windows (`deploy/windows/install.ps1`, `docs/getting-started/windows-native.md`) requires:
1. **Python 3.11 – 3.13** (prefer **3.13** or **3.12**).
2. **`git` on PATH** and **`uv`** package manager.
3. **MSVC C++ Build Tools (`Microsoft.VisualStudio.Workload.VCTools`) + Rust (`rustc >= 1.88`)**:
   - Why? `pyproject.toml:325-327` and `install.ps1:315-322` compile the `openjarvis_rust` PyO3 extension from `rust/crates/openjarvis-python` via `maturin`. Without MSVC `link.exe`, `uv sync --group desktop-native` fails.
   - **Critical dependency**: `SQLiteMemory` (`tools/storage/sqlite.py:52-56`) **hard-requires** `openjarvis_rust` and raises `MemoryBackendUnavailable` if missing. (By contrast, Electron + `better-sqlite3` or native Node SQLite needs no Rust toolchain at runtime if packaged via prebuilds.)
4. **Ollama for Windows** (~150 MB installer) or `llama.cpp` / OpenAI-compatible runtime if running local LLM inference.
5. **Disk Space**: `windows-native.md:78` states **~5 GB free disk** in `%LOCALAPPDATA%` for the repo + venv + Rust build + a 1.5–3.4 GB starter model (`qwen3.5:2b` or `qwen3.5:4b`). Adding Faster-Whisper (`base`/`small`) and Kokoro-82M adds ~1–2 GB. Plan for **8–12 GB total** when including a 3B–4B quantized model and speech models.

---

## 3. Hardware & GPU Acceleration Realities on Dell 14 Plus DB14250

### A. GPU Detection & Acceleration Limitations
- **`detect_hardware()` (`core/config.py:249-258`)**: Probes only NVIDIA (`nvidia-smi`), AMD (`rocm-smi`), and Apple Silicon (`system_profiler`). **Intel Arc 140V is NOT detected** (`hw.gpu` evaluates to `None`).
- **OpenJarvis Recommendation Output for This Laptop**:
  - `recommend_engine()` returns `"llamacpp"` (`config.py:270`).
  - `_available_memory_gb()` calculates `(16.0 - 4.0) * 0.8 = 9.6 GB` (`config.py:294`).
  - `recommend_model()` selects `qwen3.5:4b` (tier `<= 16`, `config.py:303`).
- **Actual Inference Acceleration Paths on Core Ultra 7 256V / Arc 140V**:
  - **Standard Ollama / llama.cpp (CPU/AVX2 or Vulkan)**: Standard Ollama on Windows uses CPU unless an Intel GPU-enabled build (e.g., `ipex-llm` Ollama portable zip or Vulkan-enabled `llama.cpp`) is used. Standard CPU inference on Lunar Lake handles 1.7B–4B Q4_K_M models comfortably at interactive speeds (~10–25 tok/s depending on memory bandwidth), while 7B–9B models drop noticeably slower and consume substantial shared RAM.
  - **Vulkan / OpenVINO / DirectML**: `llama.cpp` with Vulkan backend can offload layers to Intel Arc 140V, and `onnxruntime-directml` / OpenVINO can accelerate small vision/audio/wake-word models without touching CUDA.
- **Energy Telemetry Limitation**: `RaplEnergyMonitor` (`telemetry/energy_rapl.py:108`) requires Linux `/sys/class/powercap/intel-rapl`. OpenJarvis cannot read Intel RAPL energy on native Windows 11.

### B. RAM Budget on 16 GB Shared Memory
Windows 11 + background apps + Electron/Chromium (J.A.R.V.I.S. Desktop) typically consume **6–8 GB** of RAM, leaving **~8–10 GB headroom** for local AI workloads:

| Workload Component | Estimated RAM Footprint | Fit on 16 GB Windows 11? |
|---|---|---|
| Windows 11 + Electron HUD (`J.A.R.V.I.S.`) | ~5.5 – 7.5 GB | Baseline |
| Always-on Wake-Word (`openWakeWord` / Porcupine) + Silero VAD | ~40 – 120 MB | **Excellent fit** |
| Faster-Whisper `base.en` / `small.en` (`int8` CPU) | ~300 – 800 MB | **Good fit** |
| Kokoro-82M TTS (CPU) | ~350 – 550 MB | **Good fit** |
| Ollama `qwen3.5:2b` or `qwen3.2:3b` (Q4_K_M) | ~2.0 – 2.8 GB | **Comfortable fit** (even alongside speech) |
| Ollama `qwen3.5:4b` (Q4_K_M, 16k context) | ~3.4 – 4.8 GB | **Fits**, tight if speech + browser also loaded |
| Ollama `qwen3.5:9b` or `mistral:7b` (Q4_K_M) | ~6.5 – 8.0 GB+ | **Risk of paging/swapping** alongside Electron + speech |
| PyTorch LoRA/SFT training (`LoRATrainer` on CPU) | 8 – 14 GB+ | **Not viable** |

### C. Suitable Local Models for Dell 14 Plus DB14250 (16 GB)
- **Recommended Local LLM Tier**:
  - `qwen3.5:2b` (~1.5–2.7 GB, fast everyday/voice fallback) or `llama3.2:3b` (~2.0 GB).
  - `qwen3.5:4b` (~3.4 GB, higher reasoning quality when RAM is free).
  - **Avoid** `>=9B` local models for daily interactive desktop use on 16 GB shared RAM; route complex reasoning to Gemini (`gemini-3.8-flash` or configured model) or Groq (`llama-3.3-70b-versatile`).
- **Recommended Local Speech Tier**:
  - STT: `faster-whisper` `base.en` or `small.en` with `compute_type="int8"`, `device="cpu"`.
  - TTS: `kokoro` (`Kokoro-82M`) on `device="cpu"` with `bm_george` (British J.A.R.V.I.S.) and `am_michael` / `af_heart` (conversational).

---

## 4. Audio Dependencies & Windows Caveats

- **Dependencies (`pyproject.toml:120-125, 182-191`)**: `faster-whisper>=1.0`, `av>=11,<19` (PyAV 19 removed `metadata_errors`), `sounddevice>=0.5`, `soundfile>=0.12`, `numpy>=1.24`, and for Kokoro: `kokoro>=0.9` (+ `spacy` / `misaki` + optional `espeak-ng` binary on PATH).
- **Windows Smart App Control Hazard**: Verified in `speech/kokoro_tts.py:56-62`, Windows Smart App Control can block unsigned `spacy` native extension DLLs, breaking Kokoro English voices (`a*`/`b*`). Before adopting Kokoro in production, test Kokoro + `espeak-ng` in a standalone Python 3.13 venv or evaluate **Piper TTS / Sherpa-ONNX (Kokoro ONNX)** which runs pure ONNX Runtime without `torch` or `spacy` DLLs!
- **Node.js `24.21.0`**: Compatible with Electron 35 + React 19 + Vite 6 (`package.json`). Note that `sqlite` / native Node addons like `better-sqlite3` may require `electron-rebuild` against Electron 35's ABI if used in the main process (or Node 24's built-in `node:sqlite` / WASM SQLite if targeting Electron's Node runtime).
