# J.A.R.V.I.S. Lightweight Windows Background Agent (`WINDOWS_AGENT.md`)

> **Mission 07 — P2, P3, P4, P5 & P6**  
> **Status:** Implemented & verified locally (unit, real Windows Named Pipe IPC, and temp-filesystem integration tests)

---

## 1. Architectural Purpose

In the Mission 07 Cloud Brain & Lightweight Windows Agent architecture, the heavy AI reasoning, multi-agent planning, and permanent memory live in the cloud, while the Windows machine runs a **lightweight, unprivileged local execution client**.

The local client is split cleanly into:

1. **Electron Main + Preload + Renderer HUD** (`src/main/`, `src/preload/`, `src/renderer/`) — User interface, Arc Reactor HUD, microphone/speaker pipeline, DPAPI `safeStorage` credential vault, and desktop configuration.
2. **Background Agent Supervisor** (`src/main/services/backgroundAgent/backgroundAgentSupervisor.ts`) — Spawns, supervises, and communicates with the separate unprivileged background agent worker over an authenticated Windows Named Pipe.
3. **Background Agent Worker Runtime** (`src/main/services/backgroundAgent/agentWorker.ts`) — Runs independently of the UI (`BackgroundAgentRuntime`), hosts the `AuthenticatedNamedPipeServer`, `CloudConnectionManager`, `LocalToolRegistry`, `AutonomyPolicyEngine`, and `TaskExecutionEngine`.

Closing the Electron window does **not** terminate the background agent automatically unless the application itself is quitting (`will-quit` stops the child worker cleanly).

---

## 2. Configuration & Startup Defaults

Configuration is typed in `BackgroundAgentConfig` (`src/main/services/backgroundAgent/types.ts`) and `BackgroundAgentConfigDTO` (`src/shared/types.ts`):

| Field | Default | Purpose |
| --- | --- | --- |
| `independentBackgroundExecution` | `true` | Allows background agent worker execution decoupled from UI window focus. |
| `startWithWindows` | `true` | Application-level config preference for Windows startup behavior. **Note:** Does *not* modify actual Windows Registry Run keys or Task Scheduler during development/testing. |
| `autoConnectCloud` | `true` | Automatically connects when a valid `cloudEndpointUrl` (`https://` / `wss://` or loopback `ws://`/`http://` for dev) is configured. |
| `shutdownPolicy` | `'finish_approved_tasks'` | Controls whether cloud shutdown finishes in-flight approved tasks (`'finish_approved_tasks'`) or cancels immediately (`'cancel_immediately'`). |
| `reconnectBaseDelayMs` | `1000` | Base delay (validated `200..60000` ms) for exponential backoff + jitter reconnect. |
| `cloudEndpointUrl` | `''` | Optional remote cloud orchestrator URL (`''` when unconfigured). |

---

## 3. Authenticated Windows Named Pipe IPC

Implemented in [`namedPipeServer.ts`](../src/main/services/backgroundAgent/namedPipeServer.ts):

- **Pipe Name:** `\\.\pipe\jarvis-bg-agent-<pid>-<suffix>` (on Windows `win32`).
- **Framing:** Newline-delimited JSON (`PipeRpcRequest` / `PipeRpcResponse`), with a `512 KiB` line-buffer cap.
- **Per-Session Authentication:** The supervisor generates a CSPRNG `authToken`, passes it to the worker via environment variable (`JARVIS_AGENT_PIPE_TOKEN`), and `AuthenticatedNamedPipeServer` validates every incoming request with `crypto.timingSafeEqual`. Unauthenticated frames receive `ERR_PIPE_UNAUTHENTICATED` and the socket closes.
- **Supported Pipe RPC Methods:**
  - `agent.status`
  - `tools.list`
  - `tools.execute`
  - `task.run`
  - `task.cancel`
  - `task.list`
  - `cloud.connect`
  - `cloud.disconnect`
  - `shutdown.graceful`

---

## 4. Local Tool Registry (`LocalToolRegistry`)

Implemented in [`localToolRegistry.ts`](../src/main/services/cloudAgent/localToolRegistry.ts):

- **File Operations:** `fs.list`, `fs.read`, `fs.write` — strictly gated by `resolveAuthorizedPath(targetPath, authorizedRoots)` and sensitive-path/NTFS-ADS filters.
- **System Telemetry:** `system.info` — read-only host telemetry (`platform`, `arch`, `hostname`, `cpus`, `totalMemoryMb`, `freeMemoryMb`, `uptimeSec`).
- **Restricted Terminal Interface:** `terminal.run_restricted` — limited strictly to allowlisted read-only diagnostic commands (`whoami`, `hostname`) via explicit subcommand lookup, never arbitrary shell execution.
- **Application & Browser Interfaces:** Safe local application launch / URL open tools routed through `AutonomyPolicyEngine` (`APPROVAL_REQUIRED` for state-changing or external launches).

---

## 5. Task Execution Engine (`TaskExecutionEngine`)

Implemented in [`taskExecutionEngine.ts`](../src/main/services/cloudAgent/taskExecutionEngine.ts):

- **Ephemeral In-Memory State:** Holds active task state in memory during execution rather than duplicating permanent conversational storage locally.
- **10 Task Lifecycle States (`CloudTaskState`):**
  - `CREATED` -> `PLANNING` -> `WAITING_FOR_APPROVAL` -> `READY` -> `RUNNING` -> `VERIFYING` -> `COMPLETED` / `FAILED` / `CANCELLED` / `INTERRUPTED`.
- **Execution Guarantees:**
  - Dependency verification (`dependsOn`) before running downstream steps.
  - Non-idempotent step duplicate execution guard (`executedStepKeys`).
  - Cancellation (`cancelTask`) transitions active tasks cleanly to `CANCELLED`.
  - Graceful cloud shutdown (`handleCloudShutdown`) stops accepting new tasks (`acceptingNewTasks = false`) and reports `finishedTaskIds` vs `unresolvedTaskIds`.
