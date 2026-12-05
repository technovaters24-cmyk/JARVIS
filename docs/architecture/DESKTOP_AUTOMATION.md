# Trusted Desktop Automation Architecture

**Implemented Module:** `src/main/services/automation/desktopAutomationService.ts`  
**UI Modal:** `src/renderer/components/common/ActionApprovalModal.tsx`

See [desktop-automation-security.mmd](../diagrams/desktop-automation-security.mmd) and [ACTION_POLICY.md](../security/ACTION_POLICY.md).

## Execution Controls

- AI reasoning never receives Node `fs`, `child_process`, or Electron `shell` directly.
- Safe allowlisted actions (`telemetry.snapshot`, `diagnostics.run`, `app.info`, `memory.search_safe`, `browser.open_url`, `app.open_approved`) run automatically under `TRUSTED` mode (or require confirmation in `STRICT_APPROVAL` mode).
- Sensitive actions (`fs.write_workspace_note`) pause and display `ActionApprovalModal` with Action, Target, Reason, Expected Effect, Approve, and Reject buttons, bound to exact `canonicalParamsHash()` + 120s TTL.
- Forbidden actions (`shell_exec`, `powershell.run`, `fs.delete`, `system.shutdown`, `credentials.read`, etc.) are blocked unconditionally.
