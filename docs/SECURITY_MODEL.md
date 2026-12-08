# J.A.R.V.I.S. Security Model (`SECURITY_MODEL.md`)

> **Mission 07 — Desktop & Lightweight Windows Agent Security Boundaries**

---

## 1. Electron Process Isolation & Credential Storage

Preserved and verified by static contract tests (`tests/` + `src/main/`):

- **BrowserWindow Hardening:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`.
- **Preload Bridge (`src/preload/index.ts`):** Exposes typed, validated `window.jarvisAPI` methods via `contextBridge.exposeInMainWorld` — never raw `ipcRenderer` or Node.js primitives.
- **Credential Isolation:** API keys and cloud auth tokens are encrypted at rest via Windows DPAPI (`safeStorage`) in the main process and are never exposed in plaintext to the renderer.
- **IPC Validation (`src/main/ipc/validation.ts`):** Enforces trusted sender verification (`assertTrustedSender`) and strict schema validation for chat requests, AI provider patches, voice configs, and background agent configs (`validateBackgroundAgentConfigPatch`).

---

## 2. Authenticated Named Pipe Boundary

Communication between the Electron main process supervisor and the background agent worker runs over a per-session Windows Named Pipe (`\\.\pipe\jarvis-bg-agent-...`):

- Every RPC frame must supply the CSPRNG-generated per-session `authToken`.
- Verified in constant time using `crypto.timingSafeEqual` (`constantTimeTokenMatch`).
- Unauthenticated or oversized (`> 512 KiB`) frames are rejected and disconnected immediately.

---

## 3. Autonomy Policy Engine (`AutonomyPolicyEngine`)

Implemented in [`autonomyPolicyEngine.ts`](../src/main/services/cloudAgent/autonomyPolicyEngine.ts):

### Four-Tier Permission Model

1. **`AUTOMATIC`**: Read-only inspection and telemetry tools (`system.info`, `fs.list`, `fs.read` inside authorized roots, `terminal.run_restricted` with `whoami`/`hostname`).
2. **`CONDITIONAL`**: Bounded actions subject to runtime constraints and path/domain allowlists.
3. **`APPROVAL_REQUIRED`**: State-changing operations (`fs.write`, application launch, external actions) requiring explicit user approval.
4. **`PROHIBITED`**: Hard-blocked regardless of prompt or approval claims:
   - `shell.exec_unrestricted`, `powershell.arbitrary`, `cmd.arbitrary`
   - `registry.write`, `security.modify`, `system.privilege_escalation`
   - `system.shutdown`, `system.restart`, `credentials.read`, `fs.bulk_delete`

### Parameter-Bound Single-Use Approval

- Approvals compute a canonical SHA-256 hash (`canonicalToolArgsHash(toolId, args)`) over sorted tool arguments.
- An approval token is bound to:
  1. Exact `toolId` + `args` hash (`paramsHash`),
  2. Expiration timestamp (`expiresAtMs`),
  3. Single-use nonce/ID (`usedApprovalIds` set prevents replay attacks).
- Modifying any argument (even a single character) or reusing an approval ID fails with `ERR_POLICY_APPROVAL_MISMATCH` / `ERR_POLICY_APPROVAL_REPLAY`.

---

## 4. Path Security & Sensitive File Protection

Implemented in `resolveAuthorizedPath(targetPath, authorizedRoots)`:

- Rejects empty strings and null bytes (`\0`).
- Rejects NTFS Alternate Data Stream (`:`) syntax beyond the Windows drive prefix (`C:\...`).
- Blocks sensitive patterns (`SENSITIVE_PATH_PATTERNS`): `.env`, `credentials.enc`, `*.pem`, `*.key`, `*.pfx`, `*.p12`, `id_rsa`, `C:\Windows\...`, `C:\Program Files...`.
- Resolves canonical paths via `path.resolve` and verifies containment within at least one explicit `authorizedRoots` directory (`normalized === resolvedRoot || normalized.startsWith(resolvedRoot + path.sep)`), blocking `..` path traversal escapes.

---

## 5. Cloud Transport & Memory Security

- **TLS Enforcement (`isSecureCloudEndpoint`):** Non-loopback endpoints must use `https://` or `wss://`. Plaintext `http://` / `ws://` is restricted strictly to loopback addresses (`127.0.0.1`, `localhost`, `::1`, `[::1]`).
- **Prompt Injection Defense:** Cloud envelopes are parsed as structured JSON (`validateCloudEnvelope`), never evaluated as code; prohibited tools remain unreachable even if requested in a `tool.request` payload.
