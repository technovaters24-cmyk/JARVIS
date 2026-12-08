# Authenticated Cloud Message Dispatch (`CLOUD_MESSAGE_DISPATCH.md`)

> **Implemented in:** `src/main/services/cloudProtocol/cloudConnectionManager.ts`, `src/main/services/cloudAgent/cloudMessageDispatcher.ts`, `src/main/services/cloudAgent/taskExecutionEngine.ts`

---

## 1. Authentication State Machine

`CloudConnectionManager` enforces strict separation between transport readiness and authenticated state:

1. `connect()` transitions to `CONNECTING`.
2. `socket.onopen` transitions to **`AUTHENTICATING`** (never `CONNECTED`), verifies `authToken` is present, and sends `client.register`.
3. Server sends `auth.challenge` (`nonce` + `expiresAt`). Client rejects missing/expired/replayed nonces (`seenAuthNonces`) and replies with HMAC-SHA256 `auth.verify`.
4. Server sends `auth.ok`. Client locks `authenticatedSessionId`, transitions to **`CONNECTED`** (`transportConnected: true, authenticated: true`), and starts `heartbeat.ping`.
5. Any command before authentication or from a mismatched `sessionId` is rejected; `disconnect()` clears `authenticatedSessionId`, `seenAuthNonces`, and `authToken`.

---

## 2. Message Dispatch Pipeline

`CloudMessageDispatcher.dispatch(rawEnvelope)` processes:

| Envelope Type | Gate & Action | Cloud Response |
| --- | --- | --- |
| `task.create` | Requires `isAuthenticated()`; creates & runs task in `TaskExecutionEngine` | `task.update` (+ `approval.request` if paused) |
| `tool.request` | Requires `isAuthenticated()`; executes via `LocalToolRegistry` + `AutonomyPolicyEngine` | `tool.result` or `approval.request` |
| `approval.response` | Requires `isAuthenticated()`; validates `approvalId` + `paramsHash` via `resumeTask` | `task.update` |
| `task.cancel` | Requires `isAuthenticated()`; aborts active task controller and transitions to `CANCELLED` | `task.update` |
| `cloud.shutdown` | Calls `TaskExecutionEngine.handleCloudShutdown` | Graceful task report |
| `error` | Records protocol error | Internal state update |
