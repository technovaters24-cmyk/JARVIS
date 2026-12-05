# OpenJarvis Learning, Traces, & Observability

**Inspected Files:**
- `src/openjarvis/traces/collector.py`, `store.py`, `analyzer.py`
- `src/openjarvis/telemetry/instrumented_engine.py`, `store.py`, `aggregator.py`, `energy_monitor.py`
- `src/openjarvis/learning/learning_orchestrator.py`, `training/data.py`, `training/lora.py`, `routing/learned_router.py`
- `src/openjarvis/learning/agents/agent_evolver.py`, `dspy_optimizer.py`, `gepa_optimizer.py`, `ace_optimizer.py`, `skill_optimizer.py`
- `src/openjarvis/learning/spec_search/orchestrator.py`, `gate/benchmark_gate.py`, `gate/regression.py`, `gate/cold_start.py`

---

## 1. Trace Collection & Storage (`src/openjarvis/traces/`)

### Trace Data Model (`core/types.py`)
- `StepType`: `ROUTE`, `RETRIEVE`, `GENERATE`, `TOOL_CALL`, `RESPOND`.
- `TraceStep`: Captures `step_type`, `timestamp`, `duration_seconds`, `input`, `output`, and `metadata`.
- `Trace`: Captures `trace_id`, `query`, `agent`, `model`, `engine`, `steps`, `result`, `outcome` (`"success" | "failure" | None`), `feedback` (`[0, 1]`), `started_at`, `ended_at`, `total_tokens`, `total_latency_seconds`, `metadata`, and `messages`.

### Trace Collection (`traces/collector.py`)
- **`TraceCollector`**: Wraps a `BaseAgent`, subscribes to `EventBus` (`INFERENCE_START/END`, `TOOL_CALL_START/END`, `MEMORY_RETRIEVE`), executes `agent.run()`, appends a final `StepType.RESPOND` step, persists the `Trace` to `TraceStore`, and publishes `EventType.TRACE_COMPLETE`.
- **`record_response_trace()`**: Streaming SSE/WebSocket server paths bypass `TraceCollector`; this helper records a minimal single-step `Trace` directly into `traces.db` so desktop UI streaming chats are not invisible to observability.

### Trace Storage & Analysis (`traces/store.py`, `traces/analyzer.py`)
- **`TraceStore`**: SQLite WAL-mode database (`~/.openjarvis/traces.db`) with `traces`, `trace_steps`, and an `traces_fts` FTS5 virtual table kept synchronized by insert/delete/update triggers (`traces_fts_ai`, `traces_fts_ad`, `traces_fts_au`), guarded by `threading.RLock`.
- **`TraceAnalyzer`**: Read-only analytics over `TraceStore` producing `TraceSummary` (latency, token, and energy distributions per step type), `RouteStats` (per `(model, agent)`), and `ToolStats` (call count, avg latency, success rate).

---

## 2. Telemetry & Hardware Observability (`src/openjarvis/telemetry/`)

- `InstrumentedEngine` (`instrumented_engine.py`) wraps `InferenceEngine` and records TTFT, inter-token latency (`mean/median/p90/p95/p99/std_itl_ms`), throughput (`tok/s`), KV-cache-aware prompt tokens (`TOKEN_COUNTING_VERSION = 2`), and optional hardware energy (`EnergyMonitor`) via `EventType.TELEMETRY_RECORD` into `telemetry.db` (`TelemetryStore`).
- **Windows caveat**: `EnergyMonitor` supports NVIDIA (`pynvml`), AMD (`amdsmi`), Apple Silicon (`IOReport`), and Linux sysfs CPU RAPL (`energy_rapl.py`). On Windows Intel Core Ultra 7 256V, hardware energy monitoring returns `None` (`allow_estimates` only provides an Apple Silicon estimate).

---

## 3. Learning Loops, Evolution, & Evaluation Gates (`src/openjarvis/learning/`)

OpenJarvis implements four distinct learning mechanisms:

1. **Training Data Extraction (`learning/training/data.py` — `TrainingDataMiner`)**:
   - Filters `TraceStore` for traces with `outcome == "success"` and `feedback >= min_quality` (`0.7`).
   - Produces:
     - `extract_sft_pairs()`: Deduplicated `(input, output)` pairs.
     - `extract_routing_pairs()`: Per-query-class `best_model` rankings.
     - `extract_agent_config_pairs()`: Per-query-class `best_agent` and `best_tools` recommendations.
2. **Trace-Driven Routing & Agent Config Evolution**:
   - `LearnedRouterPolicy` (`learning/routing/learned_router.py`): Computes `0.6 * success_rate + 0.4 * avg_feedback` per `(query_class, model)` once `min_samples >= 5`, with online `observe()` and batch `update()` methods.
   - `AgentConfigEvolver` (`learning/agents/agent_evolver.py`): Computes composite agent/tool scores and 75th-percentile `max_turns`, writing versioned TOML configs under `config_dir` with `.history` backups for rollback.
3. **Prompt, Few-Shot, & Skill Optimization (`learning/agents/`)**:
   - `DSPyOptimizer` (`dspy_optimizer.py`), `GEPAOptimizer` (`gepa_optimizer.py`), `ACEOptimizer` (`ace_optimizer.py`, evolving natural-language playbooks via Generator/Reflector/Curator), and `SkillOptimizer` (`skill_optimizer.py`, writing overlays to `~/.openjarvis/learning/skills`).
4. **Orchestrated Training & Spec Search (`learning_orchestrator.py`, `spec_search/`)**:
   - `LearningOrchestrator.run()`: Runs skill optimization -> mines traces -> runs baseline `eval_fn` -> updates routing/agent configs -> optionally runs `LoRATrainer` (`learning/training/lora.py`, `torch` + `transformers` + `peft`) -> runs post-learning `eval_fn` -> **accepts only if `improvement >= min_improvement` (`0.02`)**.
   - `SpecSearchOrchestrator` (`spec_search/orchestrator.py`): A frontier-teacher-driven (`claude-opus-4-6` default) diagnose -> plan -> execute -> `BenchmarkGate` loop with git checkpoints (`git_checkpoint_pre`), risk tiers, cold-start checks (`min_traces=20`), per-session cost caps (`$5.00`), and per-cluster regression gating (`BenchmarkGate.evaluate()`).

---

## 4. Practicality Assessment for a Personal Desktop Assistant (J.A.R.V.I.S. Desktop)

| Feature | Practical for J.A.R.V.I.S. Desktop? | Rationale |
|---|---|---|
| **Structured Interaction Traces (`traces.db`)** | **Highly Practical (Yes)** | Lightweight SQLite recording of provider, model, failover, latency, token counts, tool calls, and explicit user thumbs-up/down feedback gives immediate debugging visibility. |
| **Route & Tool Analytics (`TraceAnalyzer`)** | **Practical (Yes)** | Aggregating Gemini vs. Groq vs. Local latency/failure rates helps tune failover thresholds and model defaults empirically. |
| **Trace-Driven Routing (`LearnedRouterPolicy`)** | **Moderate / Later** | Useful once J.A.R.V.I.S. routes across 3+ models (Gemini, Groq, Local Ollama) and has >=50 rated turns per query class. |
| **Evaluation Regression Gates (`BenchmarkGate`)** | **Practical for Dev/CI (Yes)** | A small golden suite of J.A.R.V.I.S. prompts (telemetry accuracy, tone, tool JSON formatting, safety refusals) prevents regressions when changing system prompts or models. |
| **Prompt/Playbook Optimization (DSPy / ACE)** | **Low-to-Moderate** | Can tune voice/assistant prompts offline, but running autonomous prompt mutators in the background adds cloud token cost (`$5/session` in `SpecSearchLearningConfig`). |
| **Local LoRA / SFT / GRPO Fine-Tuning (`LoRATrainer`)** | **Impractical on User's Laptop (No)** | `LoRATrainer` falls back to `"cpu"` when `torch.cuda.is_available()` is false (`lora.py:65`). Fine-tuning even a 1.7B–4B model on CPU with 16 GB shared RAM is prohibitively slow and memory-starved. |
| **Autonomous Spec Search (`SpecSearchOrchestrator`)** | **Impractical / Risky (No)** | Self-modifying configs/prompts autonomously via a frontier teacher LLM introduces cost, complexity, and drift risks unsuitable for a deterministic personal desktop assistant. |
