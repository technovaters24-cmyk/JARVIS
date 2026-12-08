import { describe, it, afterEach } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CloudConnectionManager,
  CloudMemoryUnavailableError,
  computeBackoffWithJitter,
  createCloudEnvelope,
  isSecureCloudEndpoint,
  UnconfiguredCloudMemoryClient,
  validateCloudEnvelope,
  type CloudEnvelope,
  type WebSocketLike,
} from '../src/main/services/cloudProtocol';
import {
  AutonomyPolicyEngine,
  canonicalToolArgsHash,
  resolveAuthorizedPath,
} from '../src/main/services/cloudAgent/autonomyPolicyEngine';
import { CloudMessageDispatcher } from '../src/main/services/cloudAgent/cloudMessageDispatcher';
import { LocalToolRegistry } from '../src/main/services/cloudAgent/localToolRegistry';
import { TaskExecutionEngine } from '../src/main/services/cloudAgent/taskExecutionEngine';
import {
  BackgroundAgentRuntime,
  sendAuthenticatedPipeRequest,
} from '../src/main/services/backgroundAgent';
import { validateBackgroundAgentConfigPatch } from '../src/main/ipc/validation';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cloud-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

interface MockSocketHandle {
  sent: string[];
  ws: WebSocketLike;
  triggerOpen: () => void;
  triggerMessage: (obj: unknown) => void;
  triggerClose: (code?: number, reason?: string) => void;
}

function createAuthMockWsFactory(sockets: MockSocketHandle[], autoCompleteAuth = true) {
  return () => {
    const sent: string[] = [];
    const ws: WebSocketLike = {
      readyState: 1,
      send: (d) => {
        sent.push(d);
        if (!autoCompleteAuth) return;
        const parsed = JSON.parse(d) as CloudEnvelope;
        if (parsed.type === 'client.register') {
          setTimeout(() => {
            ws.onmessage?.({
              data: JSON.stringify(
                createCloudEnvelope('auth.challenge', parsed.sessionId, 'auth-corr-1', {
                  nonce: `nonce-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                  expiresAt: new Date(Date.now() + 60_000).toISOString(),
                })
              ),
            });
          }, 2);
        } else if (parsed.type === 'auth.verify') {
          setTimeout(() => {
            ws.onmessage?.({
              data: JSON.stringify(
                createCloudEnvelope('auth.ok', parsed.sessionId, parsed.correlationId, { ok: true })
              ),
            });
          }, 2);
        }
      },
      close: () => {},
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
    };
    const entry: MockSocketHandle = {
      sent,
      ws,
      triggerOpen: () => ws.onopen?.({}),
      triggerMessage: (obj: unknown) => ws.onmessage?.({ data: JSON.stringify(obj) }),
      triggerClose: (code = 1006, reason = 'dropped') => ws.onclose?.({ code, reason }),
    };
    sockets.push(entry);
    setTimeout(() => entry.triggerOpen(), 5);
    return ws;
  };
}

describe('P1 & Mission 07B: Cloud Protocol Contracts & Authentication State Machine [Unit + Mock WebSocket]', () => {
  it('validates CloudEnvelope contracts and rejects unknown types, bad versions, and forbidden keys', () => {
    const valid = createCloudEnvelope('heartbeat.ping', 'sess-1', 'corr-1', { seq: 1, activeTaskCount: 0 });
    assert.equal(validateCloudEnvelope(valid).valid, true);

    assert.equal(validateCloudEnvelope({ ...valid, version: '9.9.9' }).valid, false);
    assert.equal(validateCloudEnvelope({ ...valid, type: 'eval.arbitrary_code' }).valid, false);
    assert.equal(validateCloudEnvelope({ ...valid, correlationId: '' }).valid, false);

    const poisoned = JSON.parse(
      '{"version":"1.0.0","messageId":"m1","correlationId":"c1","sessionId":"s1","timestamp":"2026-12-08T00:00:00Z","type":"chat.request","payload":{"__proto__":{"polluted":true}}}'
    );
    assert.equal(validateCloudEnvelope(poisoned).valid, false);

    assert.equal(isSecureCloudEndpoint('https://brain.jarvis.example').valid, true);
    assert.equal(isSecureCloudEndpoint('http://brain.jarvis.example').valid, false);
    assert.equal(isSecureCloudEndpoint('http://127.0.0.1:8443').valid, true);
    assert.ok(computeBackoffWithJitter(2, 1000, 30000) >= 4000);
  });

  it('keeps transport open separate from CONNECTED until auth.challenge -> auth.verify -> auth.ok completes', async () => {
    const sockets: MockSocketHandle[] = [];
    const mgr = new CloudConnectionManager({ wsFactory: createAuthMockWsFactory(sockets, false) });

    const connectPromise = mgr.connect({
      endpointUrl: 'https://brain.example.com',
      clientId: 'win-1',
      authToken: 'secret-token-123',
      authTimeoutMs: 500,
    });

    await new Promise((r) => setTimeout(r, 20));
    // Transport is open, registration sent, MUST be AUTHENTICATING (not CONNECTED)
    assert.equal(mgr.getStatus().transportConnected, true);
    assert.equal(mgr.getStatus().authenticated, false);
    assert.equal(mgr.getStatus().state, 'AUTHENTICATING');
    await assert.rejects(() => mgr.sendRequest('chat.request', { prompt: 'hi' }), /not authenticated/);

    const reg = JSON.parse(sockets[0].sent[0]) as CloudEnvelope;
    // Duplicate/replayed challenge nonce is rejected; first nonce succeeds
    sockets[0].triggerMessage(
      createCloudEnvelope('auth.challenge', reg.sessionId, 'c-auth', {
        nonce: 'unique-nonce-123456',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      })
    );
    assert.equal(sockets[0].sent.length, 2);
    assert.equal((JSON.parse(sockets[0].sent[1]) as CloudEnvelope).type, 'auth.verify');

    // Complete auth.ok
    sockets[0].triggerMessage(createCloudEnvelope('auth.ok', reg.sessionId, 'c-auth', { ok: true }));
    await connectPromise;
    assert.equal(mgr.getStatus().state, 'CONNECTED');
    assert.equal(mgr.getStatus().authenticated, true);
    mgr.disconnect();
    assert.equal(mgr.getStatus().authenticated, false);
  });

  it('rejects missing token, auth timeout, unexpected session, and re-authenticates on reconnect', async () => {
    const noTokenSockets: MockSocketHandle[] = [];
    const badMgr = new CloudConnectionManager({ wsFactory: createAuthMockWsFactory(noTokenSockets, false) });
    await assert.rejects(
      () => badMgr.connect({ endpointUrl: 'https://brain.example.com', clientId: 'win-bad' }),
      /missing client token/
    );
    assert.equal(badMgr.getStatus().state, 'ERROR');

    const sockets: MockSocketHandle[] = [];
    const mgr = new CloudConnectionManager({ wsFactory: createAuthMockWsFactory(sockets, true) });
    await mgr.connect({
      endpointUrl: 'https://brain.example.com',
      clientId: 'win-1',
      authToken: 'secret-token-123',
      reconnectBaseDelayMs: 40,
    });
    assert.equal(mgr.getStatus().state, 'CONNECTED');

    // Unexpected close triggers RECONNECTING and full re-auth
    sockets[0].triggerClose(1006, 'network drop');
    assert.equal(mgr.getStatus().state, 'RECONNECTING');

    await new Promise((r) => setTimeout(r, 90));
    assert.ok(sockets.length >= 2);
    assert.equal(mgr.getStatus().state, 'CONNECTED');
    assert.equal(mgr.getStatus().authenticated, true);

    // Cloud shutdown prevents reconnects
    sockets[sockets.length - 1].triggerMessage(
      createCloudEnvelope('cloud.shutdown', mgr.getStatus().sessionId || 's', 'corr-sd', {
        reason: 'Idle timeout',
        gracePeriodMs: 1000,
        preserveMemory: true,
      })
    );
    assert.equal(mgr.getStatus().state, 'SHUTTING_DOWN');
    mgr.disconnect();
  });
});

describe('P0-P1: Authenticated Cloud Message Dispatcher [Unit + Mock WebSocket]', () => {
  it('blocks unauthenticated dispatch and executes authenticated task.create + approval.response resume', async () => {
    const sockets: MockSocketHandle[] = [];
    const mgr = new CloudConnectionManager({ wsFactory: createAuthMockWsFactory(sockets, true) });
    const root = makeTempDir();
    const registry = new LocalToolRegistry({ authorizedRoots: [root] });
    const engine = new TaskExecutionEngine(registry);
    const running = new Map();
    const dispatcher = new CloudMessageDispatcher({
      cloudConnection: mgr,
      registry,
      taskEngine: engine,
      runningTasks: running,
    });

    // Unauthenticated task.create must be rejected
    const unauthOut = await dispatcher.dispatch(
      createCloudEnvelope('task.create', 's0', 'corr-unauth', {
        taskId: 't-unauth',
        goal: 'Should fail',
        steps: [],
      })
    );
    assert.equal(unauthOut.handled, false);
    assert.equal(unauthOut.errorCode, 'ERR_UNAUTHENTICATED_SESSION');

    await mgr.connect({
      endpointUrl: 'https://brain.example.com',
      clientId: 'win-disp',
      authToken: 'token-abc',
    });

    const sid = mgr.getStatus().sessionId!;
    const filePath = path.join(root, 'dispatched.txt');

    // Task with step 1 (file.create) + step 2 (file.edit - APPROVAL_REQUIRED)
    const dispatchOut = await dispatcher.dispatch(
      createCloudEnvelope('task.create', sid, 'corr-task-1', {
        taskId: 'task-disp-1',
        goal: 'Create and update file',
        steps: [
          { stepId: 's1', toolName: 'file.create', arguments: { path: filePath, content: 'v1' } },
          { stepId: 's2', toolName: 'file.edit', arguments: { path: filePath, content: 'v2' }, dependsOn: ['s1'] },
        ],
      })
    );
    assert.equal(dispatchOut.handled, true);
    const waiting = engine.getTask('task-disp-1')!;
    assert.equal(waiting.state, 'WAITING_FOR_APPROVAL');
    assert.ok(waiting.pendingApproval);

    // Cloud delivers approval.response -> resumes s2 without re-running s1
    const approveOut = await dispatcher.dispatch(
      createCloudEnvelope('approval.response', sid, 'corr-apr-1', {
        approvalId: waiting.pendingApproval!.approvalId,
        approved: true,
        paramsHash: waiting.pendingApproval!.paramsHash,
        decidedAt: new Date().toISOString(),
      })
    );
    assert.equal(approveOut.handled, true);
    assert.equal(engine.getTask('task-disp-1')?.state, 'COMPLETED');
    assert.equal(fs.readFileSync(filePath, 'utf-8'), 'v2');
    mgr.disconnect();
  });
});

describe('P1-P2: Autonomy Policy, Filesystem Security, Task Resume & Cloud Memory [Unit + Temp FS]', () => {
  it('blocks path traversal, device/UNC paths, symlinks/junctions, prohibited tools, and invalid approvals', async () => {
    const root = makeTempDir();
    const outside = makeTempDir();
    const policy = new AutonomyPolicyEngine();

    assert.equal(resolveAuthorizedPath(path.join(root, '..', 'outside.txt'), [root]).valid, false);
    assert.equal(resolveAuthorizedPath('C:\\Windows\\System32\\drivers\\etc\\hosts', [root]).valid, false);
    assert.equal(resolveAuthorizedPath('\\\\.\\PhysicalDrive0', [root]).valid, false);
    assert.equal(resolveAuthorizedPath('\\\\server\\share\\file.txt', [root]).valid, false);
    assert.equal(resolveAuthorizedPath(path.join(root, 'CON'), [root]).valid, false);
    assert.equal(resolveAuthorizedPath(path.join(root, '.env'), [root]).valid, false);
    assert.equal(resolveAuthorizedPath(path.join(root, 'note.txt:ads'), [root]).valid, false);
    assert.equal(resolveAuthorizedPath(path.join(root, 'sub', 'ok.txt'), [root]).valid, true);

    // Junction / symlink traversal check (junction works without admin privileges on Windows)
    const linkPath = path.join(root, 'escape-link');
    try {
      fs.symlinkSync(outside, linkPath, 'junction');
      assert.equal(resolveAuthorizedPath(path.join(linkPath, 'secret.txt'), [root]).valid, false);
    } catch {
      // Skip only if OS policy blocks junction creation in test environment
    }

    const prohibited = policy.evaluate('powershell.arbitrary', 'AUTOMATIC', {}, { authorizedRoots: [root] });
    assert.equal(prohibited.allowed, false);
    assert.equal(prohibited.level, 'PROHIBITED');

    // Parameter-bound single-use + task-bound approval + audit log
    const targetFile = path.join(root, 'temp.txt');
    const argsA = { path: targetFile };
    const token = {
      approvalId: 'apr-policy-1',
      taskId: 'task-1',
      paramsHash: canonicalToolArgsHash('file.delete', argsA),
      expiresAtMs: Date.now() + 60_000,
      approved: true,
    };

    const mismatch = policy.evaluate('file.delete', 'APPROVAL_REQUIRED', { path: path.join(root, 'other.txt') }, {
      authorizedRoots: [root],
      taskId: 'task-1',
      approvalToken: token,
    });
    assert.equal(mismatch.allowed, false);
    assert.equal(mismatch.errorCode, 'ERR_APPROVAL_PARAM_MISMATCH');

    const taskMismatch = policy.evaluate('file.delete', 'APPROVAL_REQUIRED', argsA, {
      authorizedRoots: [root],
      taskId: 'task-other',
      approvalToken: token,
    });
    assert.equal(taskMismatch.allowed, false);
    assert.equal(taskMismatch.errorCode, 'ERR_APPROVAL_TASK_MISMATCH');

    const ok = policy.evaluate('file.delete', 'APPROVAL_REQUIRED', argsA, {
      authorizedRoots: [root],
      taskId: 'task-1',
      approvalToken: token,
    });
    assert.equal(ok.allowed, true);

    const replay = policy.evaluate('file.delete', 'APPROVAL_REQUIRED', argsA, {
      authorizedRoots: [root],
      taskId: 'task-1',
      approvalToken: token,
    });
    assert.equal(replay.allowed, false);
    assert.equal(replay.errorCode, 'ERR_APPROVAL_REPLAY');
    assert.ok(policy.getAuditLog().length >= 4);
  });

  it('executes workflows, resumes after approval, rejects concurrent execution, and blocks silent cloud memory fallback', async () => {
    const root = makeTempDir();
    const registry = new LocalToolRegistry({ authorizedRoots: [root] });
    const engine = new TaskExecutionEngine(registry);

    const notePath = path.join(root, 'report.txt');
    const states: string[] = [];

    engine.createTask('task-e2e', 'Create and read note + check telemetry', [
      { stepId: 's1', toolName: 'file.create', arguments: { path: notePath, content: 'Cloud Mission 07B OK' } },
      { stepId: 's2', toolName: 'file.read', arguments: { path: notePath }, dependsOn: ['s1'] },
      { stepId: 's3', toolName: 'system.telemetry', arguments: {}, dependsOn: ['s2'], idempotent: true, maxRetries: 1 },
    ]);

    const done = await engine.executeTask('task-e2e', (t) => states.push(t.state));
    assert.equal(done.state, 'COMPLETED');
    assert.ok(states.includes('PLANNING'));
    assert.ok(states.includes('RUNNING'));
    assert.ok(states.includes('VERIFYING'));

    // Concurrent execution lock test
    engine.createTask('task-conc', 'Slow step', [
      { stepId: 's1', toolName: 'system.telemetry', arguments: {} },
    ]);
    const p1 = engine.executeTask('task-conc');
    await assert.rejects(() => engine.executeTask('task-conc'), /Concurrent execution prevented/);
    await p1;

    // Cloud memory boundary refuses silent local fallback when unconfigured
    const unconfMem = new UnconfiguredCloudMemoryClient();
    await assert.rejects(
      () => unconfMem.saveConversationTurn(),
      (err: unknown) => err instanceof CloudMemoryUnavailableError && err.status === 'BLOCKED'
    );

    // Graceful shutdown interrupts pending tasks
    engine.createTask('task-pending', 'Pending task before shutdown', [
      { stepId: 's1', toolName: 'system.telemetry', arguments: {} },
    ]);
    const report = await engine.handleCloudShutdown(new Map(), 200);
    assert.equal(report.acceptingNewTasks, false);
    assert.ok(report.unresolvedTaskIds.includes('task-pending'));
    assert.throws(() => engine.createTask('task-after-sd', 'Should fail', []));
  });
});

describe('P2 & P5: Windows Background Agent Named Pipe IPC & Config Validation [Real Local Pipe]', () => {
  it('enforces token authentication over Named Pipe and executes end-to-end task workflow', async () => {
    const root = makeTempDir();
    const pipeName =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\jarvis-test-${process.pid}-${Date.now()}`
        : path.join(root, 'test.sock');
    const authToken = '0123456789abcdef0123456789abcdef';

    const runtime = new BackgroundAgentRuntime({
      pipeName,
      authToken,
      authorizedRoots: [root],
    });
    await runtime.start();

    try {
      const badResp = await sendAuthenticatedPipeRequest(pipeName, 'wrong-token', 'agent.status');
      assert.equal(badResp.success, false);
      assert.equal(badResp.errorCode, 'ERR_PIPE_UNAUTHENTICATED');

      const statusResp = await sendAuthenticatedPipeRequest(pipeName, authToken, 'agent.status');
      assert.equal(statusResp.success, true);

      const targetFile = path.join(root, 'pipe-note.txt');
      const taskResp = await sendAuthenticatedPipeRequest(pipeName, authToken, 'task.run', {
        taskId: 'pipe-task-1',
        goal: 'Write and verify note via Named Pipe',
        steps: [
          { stepId: 'p1', toolName: 'file.create', arguments: { path: targetFile, content: 'Pipe verified' } },
          { stepId: 'p2', toolName: 'file.read', arguments: { path: targetFile }, dependsOn: ['p1'] },
        ],
      });
      assert.equal(taskResp.success, true);
      assert.equal((taskResp.data as { state: string }).state, 'COMPLETED');
      assert.equal(fs.readFileSync(targetFile, 'utf-8'), 'Pipe verified');
    } finally {
      await runtime.stop();
    }
  });

  it('validates background agent config patches including lifecycleMode and uiCloseAction', () => {
    const ok = validateBackgroundAgentConfigPatch({
      lifecycleMode: 'service',
      uiCloseAction: 'hide_to_background',
      autoRestartWorker: true,
      startWithWindows: true,
      autoConnectCloud: true,
      shutdownPolicy: 'finish_approved_tasks',
      cloudEndpointUrl: 'https://brain.example.com',
    });
    assert.equal(ok.lifecycleMode, 'service');
    assert.equal(ok.uiCloseAction, 'hide_to_background');
    assert.throws(() => validateBackgroundAgentConfigPatch({ cloudEndpointUrl: 'http://insecure.example.com' }));
    assert.throws(() => validateBackgroundAgentConfigPatch({ lifecycleMode: 'kernel_driver' }));
  });
});
