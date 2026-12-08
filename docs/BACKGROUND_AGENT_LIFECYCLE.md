# Background Agent Lifecycle (`BACKGROUND_AGENT_LIFECYCLE.md`)

> **Implemented in:** `src/main/index.ts`, `src/main/services/backgroundAgent/backgroundAgentSupervisor.ts`, `src/main/services/backgroundAgent/agentWorker.ts`

---

## 1. Lifecycle Modes

| Mode | `lifecycleMode` | `uiCloseAction` | Behavior on Window Close |
| --- | --- | --- | --- |
| **Service Mode** (default) | `'service'` | `'hide_to_background'` | `mainWindow.on('close')` hides window (`event.preventDefault()`); `window-all-closed` does not quit; worker is spawned `detached: true` + `unref()` and continues running. |
| **UI Mode** | `'ui'` | `'exit_app'` | Closing all windows calls `app.quit()`, triggering `onDesktopAppClosing()` -> `stopWorker()`, gracefully shutting down the background worker. |

---

## 2. Process Supervision, Reconnection & Recovery

1. **Duplicate Worker Prevention:** `startWorker()` serializes concurrent calls via `startInFlight` and probes `tryReconnectExistingWorker()` using `isPidAlive(pid)` and `agent.status` over Named Pipe before spawning a new process.
2. **Unexpected Exit Recovery:** If the worker exits with a non-zero code while `!manualStop && config.autoRestartWorker`, `BackgroundAgentSupervisor` schedules a restart using `computeBackoffWithJitter(attempt, reconnectBaseDelayMs, 30000)` and rotates the per-session CSPRNG `authToken`.
3. **Explicit Stop (`stopWorker`):** Sets `manualStop = true`, clears timers, sends `shutdown.graceful` over the Named Pipe, terminates the process if still alive, clears `authToken`, and deletes `background-agent-session.json`.
4. **Windows Startup / Session 0 Constraint:** Runs strictly as an unprivileged interactive-user child process (`ELECTRON_RUN_AS_NODE=1`), never as a Windows Session 0 `SYSTEM` service, and does not modify Windows Registry/Task Scheduler startup entries during development.
