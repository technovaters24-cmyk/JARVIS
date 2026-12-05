# Action Registry & Automation IPC API

## IPC Channels (`src/shared/constants.ts`)

| Channel | Preload Method | Purpose |
|---|---|---|
| `jarvis:automation:status` | `getAutomationStatus()` | Returns permission mode, trusted actions, approval-required actions, forbidden count, and sanitized `recentLogs`. |
| `jarvis:automation:set-mode` | `setAutomationMode(mode)` | Switches between `'TRUSTED'` and `'STRICT_APPROVAL'`. |
| `jarvis:automation:execute` | `executeAutomationAction(name, args, reason?)` | Evaluates allowlist + policy gate + approval modal, executes scoped action, and logs trace. |
| `jarvis:automation:approval-request` | `onActionApprovalRequest(cb)` | Main -> Renderer prompt for interactive approval modal. |
| `jarvis:automation:approval-response` | `respondActionApproval(approvalId, approved)` | Resolves pending approval decision in main process. |
