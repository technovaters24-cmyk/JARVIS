# Desktop Action Security Policy

**Enforced By:** `src/main/services/agents/toolRegistry.ts` & `src/main/services/automation/desktopAutomationService.ts`

---

## 1. Deterministic Risk Tiers

| Tier | Mode Behavior | Examples |
|---|---|---|
| **`forbidden`** | **Unconditionally blocked** regardless of mode or user config. | `shell_exec`, `powershell.run`, `cmd.run`, `fs.delete`, `fs.write_arbitrary`, `code_interpreter`, `python.exec`, `repl`, `rlm`, `system.install_software`, `system.change_security_settings`, `system.shutdown`, `system.restart`, `credentials.read` |
| **`allowlisted_safe`** | Auto-executed when `permissionMode === 'TRUSTED'`; requires approval in `'STRICT_APPROVAL'`. | `telemetry.snapshot`, `diagnostics.run`, `app.info`, `memory.search_safe`, `browser.open_url` (`http:`/`https:` only), `app.open_approved` (`notepad`, `calc` via `execFile`) |
| **`requires_approval`** | **Always** requires explicit modal confirmation bound to exact parameters & 120s TTL. | `fs.write_workspace_note` (`.md`/`.txt` inside `userData/notes` only) |

## 2. Parameter-Bound Single-Use Approvals

- `canonicalParamsHash(actionName, args)` computes SHA-256 over canonical sorted JSON arguments.
- Any modification to arguments after approval (`ERR_APPROVAL_PARAM_MISMATCH`), TTL expiry (`120_000 ms`), or replay of a consumed `approvalId` is rejected cleanly.
- All audit logs and SQLite traces pass through `redactSensitiveText()`.
