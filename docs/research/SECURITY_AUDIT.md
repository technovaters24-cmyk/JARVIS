# Security Audit: OpenJarvis vs. J.A.R.V.I.S. Desktop

**Inspected Files:**
- OpenJarvis: `src/openjarvis/security/{__init__,capabilities,guardrails,scanner,injection_scanner,taint,file_policy,ssrf,rate_limiter,audit,boundary,runtime}.py`, `core/{config,credentials,paths}.py`, `tools/{_stubs,_paths,shell_exec,code_interpreter,repl,file_read,file_write,approval_store}.py`, `agents/{rlm,rlm_repl,orchestrator,native_openhands,proactive_agent}.py`, `sandbox/{runner,mount_security,wasm_runner}.py`, `server/{app,auth_middleware,approval_routes}.py`, `memory/{service,store}.py`
- J.A.R.V.I.S. Desktop: `src/main/{index.ts,ipc/handlers.ts,services/credentialStorageService.ts,services/envService.ts,services/aiProviderManager.ts}`, `src/preload/index.ts`, `index.html`

---

## 1. Threat-by-Threat Evaluation of OpenJarvis

| Risk Surface | OpenJarvis Implementation & Controls | Verified Vulnerabilities / Gaps | Verdict for J.A.R.V.I.S. |
|---|---|---|---|
| **1. Tool Execution (`ToolExecutor`)** | `tools/_stubs.py`: 6-stage pipeline (`RateLimiter` -> `BoundaryGuard` -> `CapabilityPolicy` + `DEFAULT_TOOL_CAPABILITIES` floor -> `TaintSet` -> `requires_confirmation` -> `_BoundedToolRunner` 8 workers -> `auto_detect_taint` -> `InjectionScanner`). | `capabilities.enabled = False` and `default_deny = False` by default (`core/config.py:1426-1428`). Without explicit `shared`/`server` profile, RBAC is off. Confirmation also fails closed (`_interactive=False` denies `requires_confirmation` tools). | Adopt the pipeline pattern, **default-deny**, and enforce confirmation in Electron main. |
| **2. Shell Execution (`ShellExecTool`)** | `tools/shell_exec.py`: `requires_confirmation=True`, `code:execute` capability floor, minimal env allowlist (`_BASE_ENV_KEYS`), 100 KB output cap, process-group/tree kill (`psutil`). | Uses `subprocess.Popen(command, shell=True)`—any command string permitted once confirmed/allowed. `env_passthrough` parameter can re-expose arbitrary `os.environ` keys (including injected API keys!). | **Violates J.A.R.V.I.S. "no unrestricted shell access" rule.** Never expose raw `shell_exec` to LLM. |
| **3. File Access (`FileReadTool`, `FileWriteTool`, `ApplyPatchTool`)** | `security/file_policy.py` (`is_sensitive_file`) blocks `.env`, `*.pem`, `*.key`, `credentials.*`, `id_rsa`, NTFS ADS aliases (`partition(":")`), and symlink chains. | `security.allowed_dirs` defaults to **`[]` (empty = unrestricted)** (`core/config.py:1455`, `tools/_paths.py:34`). Also `MemoryManageTool` / `UserProfileManageTool` bypass `allowed_dirs` and `file_policy`. | **Violates J.A.R.V.I.S. "no unrestricted filesystem access" rule** unless strict allowlisted directories are enforced. |
| **4. Code Execution (`CodeInterpreterTool`)** | `tools/code_interpreter.py`: AST allowlist (`json`, `math`, `time`; blocks `_` attrs, `eval`, `exec`, `open`, `getattr`) + `python -I -B -S` subprocess with sanitized env. | `_child_limits()` (`RLIMIT_CPU`, `RLIMIT_AS`, `RLIMIT_FSIZE`) runs **only on POSIX** (`os.name == "posix"`). On Windows, infinite memory/CPU loops inside allowed AST have no OS rlimit! | Unsafe on Windows without Job Objects / Docker containerization. |
| **5. Persistent REPL (`ReplTool`, `RLMRepl`)** | `tools/repl.py`: substring `_BLOCKED_PATTERNS` + restricted `__builtins__` + `sys.settrace` timeout. `agents/rlm_repl.py`: substring `_BLOCKED_PATTERNS` only. | **Critical flaw**: Both run `exec()` **in-process** in the host Python interpreter. `RLMRepl` does not restrict `__builtins__` at all; `ReplTool` allows attribute/object-graph traversal (`().__class__.__mro__...`) since it lacks AST validation. | **Reject completely.** Never run in-process `exec()` REPLs on user data/prompts. |
| **6. Agent Permissions (`CapabilityPolicy`, `ProactiveAgent`)** | `CapabilityPolicy` supports glob grants/denials and `DEFAULT_TOOL_CAPABILITIES` floor. `OrchestratorAgent` supports fail-closed `before_tool_call`. `ApprovalStore` implements `trivial/low/medium/high` queues. | `ProactiveAgent` relies on the LLM itself to propose the `tier` (`trivial`, `low`, `medium`, `high`) in JSON (`proactive_agent.py:92`). A prompt-injected email could try to label an action `trivial` or spoof `permission_key`. | Assign risk tiers **deterministically in Electron main process** by tool/action type, never by LLM output. |
| **7. API Credentials (`core/credentials.py`)** | Stores keys in `~/.openjarvis/credentials.toml` (`mode=0o600`), validates key names against `TOOL_CREDENTIALS`, exports into `os.environ` via `inject_credentials()`. | **Plaintext on disk!** `0o600` POSIX chmod does not encrypt secrets on Windows NTFS. Exporting keys into `os.environ` exposes them to any in-process code or `shell_exec(env_passthrough=...)`. | **Inferior to J.A.R.V.I.S.** Keep all keys in Electron `safeStorage` (Windows DPAPI) and never write `credentials.toml`. |
| **8. Local API Server (`server/app.py`, `auth_middleware.py`)** | Binds `127.0.0.1:8000` by default; `check_bind_safety()` aborts if non-loopback without `OPENJARVIS_API_KEY`; `AuthMiddleware` uses `secrets.compare_digest` for Bearer tokens and WebSocket subprotocols. | When `OPENJARVIS_API_KEY` is empty (default for `127.0.0.1`), **`AuthMiddleware` disables auth completely** (`auth_middleware.py:49,176`). Any local process or misconfigured CORS client can call `/v1/chat/completions`, `/v1/approvals/*`, `/v1/agents/*`! Also `cors_origins` trusts `localhost:3000/5173/5174` and `tauri://localhost`. | **Must enforce an ephemeral per-launch Bearer token** (`oj_sk_...` via Electron `safeStorage`/IPC) even on `127.0.0.1`, and restrict CORS to `[]` (main-process client only). |
| **9. Network Exposure (`ssrf.py`, `SandboxConfig`)** | `security/ssrf.py` (`check_ssrf`, `is_private_ip`) guards outbound HTTP tools; `ContainerRunner` runs Docker with `--network none`. | `ContainerRunner` is opt-in (`sandbox.enabled = False`); `NativeOpenHandsAgent._expand_urls()` auto-fetches URLs found in user messages via `WebSearchTool` before the agent loop. | Validate/disable auto-URL expansion; keep cloud calls in Electron main process. |
| **10. Memory Poisoning (`MemoryService`, `LocalFactStore`)** | `MemoryService` pre-scans exchanges, per-fact scans extracted facts with `InjectionScanner`, and quarantines flagged facts as `TRUST_UNTRUSTED` (`context.py` excludes them). | `InjectionScanner` is regex-based (`injection_scanner.py`) and explicitly **fails open** on scanner errors (`memory/service.py:170`). `MemoryManageTool` / `UserProfileManageTool` write `MEMORY.md`/`USER.md` without scanning or quarantine. | Adopt provenance tiers + quarantine, **fail closed** or require user approval on memory mutations, and keep `SOUL.md`/`MEMORY.md` read-only to untrusted web/tool inputs. |
| **11. Untrusted Model Output (`ToolExecutor`, `NativeReActAgent`)** | Non-local tool outputs (`is_local=False`) are scanned by `InjectionScanner` and fenced on HIGH/CRITICAL hits; `NativeReActAgent` rejects malformed/duplicate-key JSON; `GuardrailsEngine` scans/redacts outputs. | `GuardrailsEngine.stream()`/`stream_full()` only scan output **post-hoc** after tokens are already yielded to the caller (`guardrails.py:249-315`). | Never execute actions directly from unvalidated model text; validate tool schemas and arguments strictly in Electron main before dispatch. |

---

## 2. Security Comparison: OpenJarvis vs. J.A.R.V.I.S. Desktop

| Security Control | J.A.R.V.I.S. Desktop (Current) | OpenJarvis (Default Config) | Integration Requirement |
|---|---|---|---|
| **Renderer Isolation** | `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, strict CSP (`index.html`) | Tauri 2 webview calling localhost HTTP + Tauri commands | **Preserve Electron settings untouched** |
| **IPC Surface** | 16 fixed channels via `contextBridge` (`preload/index.ts`, `shared/constants.ts`) | Arbitrary REST/WS endpoints on `:8000` | Keep renderer talking **only** to typed `window.jarvisAPI` IPC; never let renderer call sidecar directly |
| **Credential Storage** | Electron `safeStorage` (Windows DPAPI) -> `credentials.enc` (`credentialStorageService.ts`) | Plaintext `credentials.toml` + `os.environ` | **Never pass Gemini/Groq keys to OpenJarvis sidecar**; keep cloud calls inside Electron main |
| **Shell & Filesystem** | None exposed to AI (`chatService.ts` has no shell/FS tools) | `shell_exec`, unrestricted `allowed_dirs=[]`, in-process REPLs | Disable `shell_exec`, `repl`, `rlm`, `code_interpreter`, `file_write`, `apply_patch` in sidecar |
| **Action Governance** | Trusted allowlist plan (upcoming) | `CapabilityPolicy` off by default; `ApprovalStore` exists for proactive agent | All desktop actions validated in Electron `main/ipc` with deterministic tiering & approval UI |

---

## 3. Hardening Recommendations (Preserving All 9 J.A.R.V.I.S. Guarantees)

1. **Zero-Trust Localhost Sidecar Contract**:
   - Spawn OpenJarvis (if enabled) bound strictly to `127.0.0.1` on an ephemeral port with a freshly generated CSPRNG `OPENJARVIS_API_KEY` passed via stdin/pipe or child-only environment—never on a predictable unauthenticated `:8000` port.
   - Electron's sandboxed renderer **never** connects to `http://127.0.0.1:<port>` directly (preserving strict CSP and keeping all sidecar calls behind validated `ipcMain` handlers).
2. **Sidecar Tool & Agent Strip-Down**:
   - Configure sidecar with `capabilities.enabled = true`, `capabilities.default_deny = true`, `agent.default_agent = "simple"` (or tool-restricted `orchestrator`), and **disable** `shell_exec`, `code_interpreter`, `repl`, `rlm`, `file_write`, `apply_patch`, and external channel bridges unless explicitly sandboxed.
3. **Credential Isolation**:
   - Keep Gemini and Groq API keys exclusively inside `CredentialStorageService` (`safeStorage` DPAPI). Sidecar runs **local-only** inference/memory/voice with zero cloud API keys in its environment.
4. **Main-Process Action Policy Engine**:
   - Proposed desktop automation tools should live in a dedicated Electron main-process module (e.g. a future `ActionPolicyService`), strictly separated from AI reasoning. Every tool invocation passes:
     1. JSON Schema argument validation in main process.
     2. Deterministic tier lookup (`SAFE_ALLOWLIST` vs `SENSITIVE_REQUIRES_APPROVAL` vs `FORBIDDEN`).
     3. Path allowlist check (if file read is enabled) + `is_sensitive_file` pattern block.
     4. Explicit modal/HUD confirmation for any sensitive or state-mutating action—no silent destructive actions.
5. **Memory Poisoning Defense**:
   - Tag memory entries with `provenance` (`user_explicit`, `auto_extracted`, `quarantined`) and never allow external/web content to write directly into `SOUL.md` or trusted system instructions.
