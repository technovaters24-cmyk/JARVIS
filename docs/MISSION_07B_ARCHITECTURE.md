# Mission 07B Architecture (`MISSION_07B_ARCHITECTURE.md`)

> **Branch:** `feature/mission-07b-remediation`  
> **Goal:** Remediate cloud authentication state handling, wire authenticated cloud-to-task-to-tool dispatch, decouple background agent lifecycle from UI window closure, and harden filesystem & approval boundaries.

---

## 1. End-to-End Execution Flow

```text
Cloud Brain (External Server — not deployed in this repo)
  │  WebSocket (wss:// remote, ws:// loopback dev)
  ▼
CloudConnectionManager (src/main/services/cloudProtocol/cloudConnectionManager.ts)
  │  CONNECTING -> client.register -> AUTHENTICATING -> auth.challenge -> auth.verify -> auth.ok -> CONNECTED
  │  Rejects unauthenticated frames & mismatched sessionId
  ▼
CloudMessageDispatcher (src/main/services/cloudAgent/cloudMessageDispatcher.ts)
  │  Validates envelope (validateCloudEnvelope), checks isAuthenticated()
  ├─ task.create        -> TaskExecutionEngine.createTask() + executeTask() -> task.update / approval.request
  ├─ tool.request       -> LocalToolRegistry.executeTool() -> tool.result / approval.request
  ├─ approval.response  -> TaskExecutionEngine.resumeTask() -> task.update
  ├─ task.cancel        -> TaskExecutionEngine.cancelTask() -> task.update
  └─ cloud.shutdown     -> TaskExecutionEngine.handleCloudShutdown()
  ▼
LocalToolRegistry + AutonomyPolicyEngine (src/main/services/cloudAgent/)
  │  1. Zod-like closed schema check (validateToolArguments)
  │  2. Policy check (AUTOMATIC / CONDITIONAL / APPROVAL_REQUIRED / PROHIBITED)
  │  3. Realpath + symlink/junction + device path check (resolveAuthorizedPath)
  │  4. Bounded timeout execution (AbortController) + redacted audit logs
```

---

## 2. Electron UI <-> Detached Background Agent Boundary

- **Supervisor:** `BackgroundAgentSupervisor` (`src/main/services/backgroundAgent/backgroundAgentSupervisor.ts`) spawns `agentWorker.js` using `ELECTRON_RUN_AS_NODE=1` and a strict minimal environment allowlist (`MINIMAL_ENV_KEYS`).
- **IPC Channel:** `AuthenticatedNamedPipeServer` (`\\.\pipe\jarvis-bg-agent-...`) authenticated per-session via 256-bit CSPRNG token (`crypto.timingSafeEqual`).
- **Session Reconnection:** Ephemeral session metadata (`pid`, `pipeName`, `safeStorage`-encrypted token) is saved to `background-agent-session.json` so a newly opened Electron UI can reconnect to an already-running Service Mode agent.
