# Inference Architecture & Model Routing

**Inspected Files:**
- `src/openjarvis/intelligence/model_catalog.py`
- `src/openjarvis/core/config.py` (`detect_hardware`, `recommend_engine`, `recommend_model`, `EngineConfig`, `IntelligenceConfig`)
- `src/openjarvis/engine/_stubs.py`, `_base.py`, `_discovery.py`, `ollama.py`, `openai_compat_engines.py`, `_openai_compat.py`, `cloud.py`, `multi.py`, `litellm.py`, `gemma_cpp.py`, `apple_fm.py`, `nim.py`
- `src/openjarvis/learning/routing/router.py`, `complexity.py`, `heuristic_policy.py`, `learned_router.py`
- J.A.R.V.I.S. comparison files: `src/main/services/aiProviderManager.ts`, `aiConfigService.ts`, `providers/{types,geminiProvider,groqProvider}.ts`

---

## 1. Model Registry & Catalog

- **Registry (`core/registry.py`)**: `ModelRegistry(RegistryBase[Any])` holds `ModelSpec` instances keyed by `model_id`.
- **Static Catalog (`intelligence/model_catalog.py`)**: `BUILTIN_MODELS` defines known local and cloud models (`qwen3:*`, `qwen3.5:*`, `llama3.3:70b`, `llama3.2:3b`, `glm-4.7-flash`, `gpt-*`, `claude-*`, `gemini-*`, etc.) with `parameter_count_b`, `active_parameter_count_b` (for MoE), `context_length`, `min_vram_gb`, `supported_engines`, `provider`, and `requires_api_key`.
- **Dynamic Merging**: `merge_discovered_models(engine_key, model_ids)` registers models discovered live via `engine.list_models()` so locally pulled Ollama/llama.cpp models become visible to routers.

---

## 2. Inference Engine Interface (`engine/_stubs.py`)

Every backend subclasses `InferenceEngine(ABC)` and registers with `@EngineRegistry.register("key")`:

- **Core Methods**:
  - `generate(messages, *, model, temperature=0.7, max_tokens=1024, **kwargs) -> Dict[str, Any]`
  - `async stream(...) -> AsyncIterator[str]`
  - `async stream_full(...) -> AsyncIterator[StreamChunk]` (defaults to wrapping `stream()`, overridden for native tool-call streaming & `usage`)
  - `list_models() -> List[str]`
  - `health() -> bool`
  - `can_serve(model: str) -> bool` (defaults to `True`; overridden by `CloudEngine` so cloud fallback never tries to serve an unrecognized local model like `qwen3.5:0.8b` when an OpenAI key exists)
  - `close()` / `prepare(model)`

---

## 3. Local vs. Cloud Inference & Provider Abstraction

### Local Engines
| Engine Key | Implementation | Protocol / Mechanism | Notable Details |
|---|---|---|---|
| `ollama` | `engine/ollama.py` (`OllamaEngine`) | Native HTTP `/api/chat` (`httpx`) | Defaults `num_ctx=16384` (`JARVIS_NUM_CTX`), disables extended thinking by default (`think=False`), strips degenerate Qwen3 `/think` & `/no_think` tool-call arguments, retries without `tools` on HTTP 400, reports both `prompt_tokens` and `prompt_tokens_evaluated` (KV-cache aware). |
| `vllm`, `sglang`, `llamacpp`, `mlx`, `lmstudio`, `exo`, `nexa`, `uzu`, `apple_fm`, `lemonade` | `engine/openai_compat_engines.py` + `_openai_compat.py` | OpenAI-compatible HTTP `/v1/chat/completions` | Data-driven class generation from `_ENGINES` dict (`type(...)`), plus standalone `OpenAICompatEngine` for explicit `--base-url` targets. |
| `gemma_cpp` | `engine/gemma_cpp.py` | In-process `pygemma` | Runs local GGUF/SFP weights in-process without a separate server. |
| `afm` | `engine/apple_fm.py` | In-process `apple-fm-sdk` | macOS 26+ Apple Intelligence only. |

### Cloud Engines & Multi-Provider Routing
- **`CloudEngine` (`engine/cloud.py`)**: A single backend multiplexed by model name predicates (`_is_anthropic_model`, `_is_google_model`, `_is_minimax_model`, `_is_deepseek_model`, `_is_openrouter_model`, `_is_atlascloud_model`, `_is_codex_model`, `_is_openai_model`) using SDKs/HTTP clients initialized from `os.environ` (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`/`GOOGLE_API_KEY`, `OPENROUTER_API_KEY`, `ATLASCLOUD_API_KEY`, `MINIMAX_API_KEY`, `DEEPSEEK_API_KEY`, `OPENAI_CODEX_API_KEY`).
  - Includes a hardcoded `PRICING` table for USD cost estimation (`estimate_cost()`).
  - Handles reasoning-model constraints (e.g. stripping `temperature` and retrying on HTTP 400 `unsupported_value`).
  - **Gap**: Does **not** have a native Groq provider (`GROQ_API_KEY` is absent from `cloud.py`); Groq requires `OpenAICompatEngine` or `LiteLLMEngine`.
- **`LiteLLMEngine` (`engine/litellm.py`)**: Optional unified wrapper pinned strictly to `litellm==1.109.1` in `pyproject.toml` due to upstream supply-chain advisories.
- **`MultiEngine` (`engine/multi.py`)**: Wraps `list[tuple[str, InferenceEngine]]`, builds a `_model_map` from `list_models()`, routes `generate`/`stream` by model ID, and **explicitly refuses to silently fall back from a dead local engine to cloud** for non-cloud model IDs (preventing private prompts from leaking to cloud on transient local outages).

---

## 4. Engine Discovery, Hardware Detection, and Model Selection

### Discovery & Failure Handling (`engine/_discovery.py`)
- `discover_engines(config)` probes all registered engines **concurrently** using `ThreadPoolExecutor`, avoiding serial timeout accumulation on dead localhost ports.
- `get_engine(config, engine_key, model)`:
  - If `engine_key` is explicitly requested, it is **authoritative**—never silently substituted (`SystemBuilder._resolve_engine` fails loudly if unavailable).
  - If using the default engine and it is unhealthy, `discover_engines()` finds candidates matching `can_serve(model)` and **prefers the same local/cloud class** (`is_cloud == default_is_cloud`) before crossing the local/cloud boundary.

### Hardware Detection (`core/config.py`)
- `detect_hardware()` checks:
  1. NVIDIA via `nvidia-smi`
  2. AMD via `rocm-smi`
  3. Apple Silicon via `system_profiler SPDisplaysDataType`
  4. Total RAM via `sysctl` (macOS), `GlobalMemoryStatusEx` (Windows), or `/proc/meminfo` (Linux).
- **Important Windows Limitation**: There is **no Intel Arc / Intel iGPU detection**. On an Intel Core Ultra 7 256V with Intel Arc 140V, `detect_hardware()` sets `gpu=None`, causing `recommend_engine()` to return `"llamacpp"` rather than `"ollama"` or an Intel-accelerated backend.
- `_available_memory_gb()` estimates `(ram_gb - 4) * 0.8` when `gpu is None` (e.g., `(16 - 4) * 0.8 = 9.6 GB` on 16 GB RAM), and `recommend_model()` selects from `_MODEL_TIERS`: `<=8 GB -> qwen3.5:2b`, `<=16 GB -> qwen3.5:4b`, `<=32 GB -> qwen3.5:9b`, `<=64 GB -> qwen3.5:27b`. (Tauri's `lib.rs` independently picks `n-2` from `QWEN35_MODELS`, also landing on `qwen3.5:4b` for 16 GB RAM.)

### Query Routing (`learning/routing/`)
- `build_routing_context(query)` (`router.py` + `complexity.py`) scores query length, code patterns, math, reasoning keywords, and urgency (`0.0–1.0`).
- `HeuristicRouter.select_model()` applies 6 ordered rules: high urgency (>0.8) -> smallest model; code -> `"code"`/`"coder"` tagged model or largest; low complexity (<=0.20) -> smallest model; math -> largest model; high complexity (>=0.55) or reasoning -> largest model; fallback to `default_model`.
- `LearnedRouterPolicy` (`learned_router.py`) maps `classify_query(query) -> best_model` from historical trace success/feedback once `min_samples` (`5`) is reached.

---

## 5. Comparison: OpenJarvis Inference vs. J.A.R.V.I.S. Desktop `AIProviderManager`

| Dimension | OpenJarvis (`engine/` + `learning/routing/`) | J.A.R.V.I.S. Desktop (`src/main/services/aiProviderManager.ts`) |
|---|---|---|
| **Primary Focus** | Local-first multi-engine discovery + optional cloud escalation | Cloud-first dual-uplink (`GeminiProvider` + `GroqProvider`) |
| **Provider Abstraction** | `InferenceEngine` ABC + `EngineRegistry` + `MultiEngine` + `CloudEngine` | `IAIProvider` interface (`generateResponse`, `testConnection`) + static map in `AIProviderManager` |
| **Credential Handling** | Reads plaintext `os.environ` / `~/.openjarvis/credentials.toml` | Reads encrypted `credentials.enc` via Electron `safeStorage` (Windows DPAPI) |
| **Failure & Failover** | `get_engine()` class-preserving fallback; Ollama 400 retry without tools; `CloudEngine` temperature 400 retry; `MultiEngine` blocks local->cloud leakage | 15s `AbortController` timeout, 1 retry on HTTP 503/network error, automatic `autoFailover` from primary to backup on missing key or HTTP `429`/`500`/`503`/timeout |
| **Streaming** | `stream()` + `stream_full()` (`StreamChunk`) over SSE/WS | Non-streaming `fetch()` request/response per turn (`maxOutputTokens: 1024`) |
| **Model Selection / Routing** | Complexity + query-class routing (`HeuristicRouter`, `LearnedRouterPolicy`) across models | Static user-configured `primaryProvider` + `backupProvider` + fixed model per provider |
| **Telemetry & Accounting** | `InstrumentedEngine` emits TTFT, ITL, tokens/sec, USD cost, GPU/energy metrics | Measures `executionTimeMs` via `performance.now()` and records `provider`, `modelUsed`, `failoverOccurred` |
| **Telemetry Injection** | Prompt builder + `MemoryBackend` RAG | `getSystemInstruction()` injects live Node.js `os` CPU/RAM/uptime/hostname into every system prompt |

### What J.A.R.V.I.S. Can Adopt
1. **Add an OpenAI-Compatible Local Provider (`LocalSidecarProvider` / `OllamaProvider`)** implementing `IAIProvider`, with **explicit local-vs-cloud boundary control** (never silently leak sensitive local-only queries to Gemini/Groq if the user chose `local-only` privacy mode—adopting OpenJarvis's `MultiEngine` policy).
2. **Adopt `stream_full()` Streaming**: Streaming tokens from Gemini, Groq, and local Ollama into the Electron renderer via typed IPC events dramatically improves perceived latency and enables sentence-level TTS pipelining.
3. **Lightweight Query Complexity Routing**: Use `HeuristicRouter`'s complexity/code/urgency heuristics to route simple commands/voice turns to fast models (`llama-3.3-70b-versatile` on Groq or local `qwen3.5:4b`) while reserving Gemini Pro/Flash for deep reasoning, without needing OpenJarvis's heavy ML stack.
