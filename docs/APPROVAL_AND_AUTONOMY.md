# Approval, Autonomy Policy & Task Resumption (`APPROVAL_AND_AUTONOMY.md`)

> **Implemented in:** `src/main/services/cloudAgent/autonomyPolicyEngine.ts`, `src/main/services/cloudAgent/localToolRegistry.ts`, `src/main/services/cloudAgent/taskExecutionEngine.ts`

---

## 1. Four-Tier Classification

1. **`AUTOMATIC`:** `file.list`, `file.search`, `app.discover`, `system.telemetry`, `system.storage`, `system.network`.
2. **`CONDITIONAL`:** `file.read`, `file.create`, `file.create_directory`, `app.launch` (strict enum allowlist), `browser.open_url` (validated `http:`/`https:` via `rundll32.exe` on Windows).
3. **`APPROVAL_REQUIRED`:** `file.edit`, `file.rename`, `file.delete`, `terminal.restricted` (`whoami`/`hostname` only).
4. **`PROHIBITED`:** `shell.exec_unrestricted`, `powershell.arbitrary`, `cmd.arbitrary`, `registry.write`, `security.modify`, `system.privilege_escalation`, `system.shutdown`, `system.restart`, `credentials.read`, `fs.bulk_delete`.

---

## 2. Parameter-Bound Single-Use Approval & `resumeTask`

- Every approval request computes `canonicalToolArgsHash(toolId, args)` (SHA-256 over sorted keys).
- `AutonomyPolicyEngine.evaluate()` verifies: non-replay (`consumedApprovalIds`), matching `taskId`, non-expired `expiresAtMs`, `approved === true`, and matching `paramsHash`, recording every decision in `getAuditLog()`.
- When `TaskExecutionEngine.executeTask()` encounters `ERR_APPROVAL_REQUIRED`, it records `pendingApproval` on the `CloudTaskRecord` and enters `WAITING_FOR_APPROVAL`.
- `TaskExecutionEngine.resumeTask(taskId, approval)` validates the pending approval, attaches the bound token to the waiting step, and continues execution **without re-running already-completed steps**.
- Concurrent execution of the same `taskId` is blocked via `activeTaskIds`.
- **Limitation:** `TaskExecutionEngine` stores task maps in memory only; cross-restart crash recovery is not implemented locally.
