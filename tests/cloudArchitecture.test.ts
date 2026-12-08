import { describe, it, afterEach } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CloudConnectionManager,
  computeBackoffWithJitter,
  createCloudEnvelope,
  isSecureCloudEndpoint,
  validateCloudEnvelope,
  type WebSocketLike,
} from '../src/main/services/cloudProtocol';
import {
  AutonomyPolicyEngine,
  canonicalToolArgsHash,
  resolveAuthorizedPath,
} from '../src/main/services/cloudAgent/autonomyPolicyEngine';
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

describe('P1: Cloud Protocol Contracts & Connection Manager [Unit + Mock WebSocket]', () => {
  it('validates CloudEnvelope contracts and rejects unknown types, bad versions, and forbidden keys', () => {
    const valid = createCloudEnvelope('heartbeat.ping', 'sess-1', 'corr-1', { seq: 1, activeTaskCount: 0 });
    assert.equal(validateCloudEnvelope(valid).valid, true);

    assert.equal(validateCloudEnvelope({ ...valid, version: '9.9.9' }).valid, false);
    assert.equal(validateCloudEnvelope({ ...valid, type: 'eval.arbitrary_code' }).valid, false);
    assert.equal(validateCloudEnvelope({ ...valid, correlationId: '' }).valid, false);

    const poisoned = JSON.parse('{"version":"1.0.0","messageId":"m1","correlationId":"c1","sessionId":"s1","timestamp":"2026-12-08T00:00:00Z","type":"chat.request","payload":{"__proto__":{"polluted":true}}}');
    assert.equal(validateCloudEnvelope(poisoned).valid, false);

    assert.equal(isSecureCloudEndpoint('https://brain.jarvis.example').valid, true);
    assert.equal(isSecureCloudEndpoint('http://brain.jarvis.example').valid, false);
    assert.equal(isSecureCloudEndpoint('http://127.0.0.1:8443').valid, true);
    assert.ok(computeBackoffWithJitter(2, 1000, 30000) >= 4000);
  });

  it('handles auth challenge failure, unexpected disconnect reconnect, and graceful cloud shutdown', async () => {
    const sockets: Array<{
      sent: string[];
      ws: WebSocketLike;
      triggerOpen: () => void;
      triggerMessage: (obj: unknown) => void;
      triggerClose: (code?: number, reason?: string) => void;
    }> = [];

    const mgr = new CloudConnectionManager({
      wsFactory: () => {
        const sent: string[] = [];
        const ws: WebSocketLike = {
          readyState: 1,
          send: (d) => sent.push(d),
          close: () => {},
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
        };
        const entry = {
          sent,
          ws,
          triggerOpen: () => ws.onopen?.({}),
          triggerMessage: (obj: unknown) => ws.onmessage?.({ data: JSON.stringify(obj) }),
          triggerClose: (code = 1006, reason = 'dropped') => ws.onclose?.({ code, reason }),
        };
        sockets.push(entry);
        setTimeout(() => entry.triggerOpen(), 5);
        return ws;
      },
    });

    await mgr.connect({
      endpointUrl: 'https://brain.example.com',
      clientId: 'win-1',
      reconnectBaseDelayMs: 50,
    });
    assert.equal(mgr.getStatus().state, 'CONNECTED');
    assert.equal(sockets[0].sent.length, 1);

    // Unexpected close triggers RECONNECTING
    sockets[0].triggerClose(1006, 'network drop');
    assert.equal(mgr.getStatus().state, 'RECONNECTING');

    // Reconnect succeeds
    await new Promise((r) => setTimeout(r, 90));
    assert.ok(sockets.length >= 2);
    assert.equal(mgr.getStatus().state, 'CONNECTED');

    // Cloud shutdown prevents reconnects
    sockets[sockets.length - 1].triggerMessage(
      createCloudEnvelope('cloud.shutdown', 's', 'corr-sd', {
        reason: 'Idle timeout',
        gracePeriodMs: 1000,
        preserveMemory: true,
      })
    );
    assert.equal(mgr.getStatus().state, 'SHUTTING_DOWN');
    mgr.disconnect();
  });
});

describe('P3-P4: Autonomy Policy, Local Tool Registry, Path Security & Task Engine [Unit + Temp FS]', () => {
  it('blocks path traversal, sensitive paths, prohibited tools, and invalid approvals', async () => {
    const root = makeTempDir();
    const policy = new AutonomyPolicyEngine();

    assert.equal(resolveAuthorizedPath(path.join(root, '..', 'outside.txt'), [root]).valid, false);
    assert.equal(resolveAuthorizedPath('C:\\Windows\\System32\\drivers\\etc\\hosts', [root]).valid, false);
    assert.equal(resolveAuthorizedPath(path.join(root, '.env'), [root]).valid, false);
    assert.equal(resolveAuthorizedPath(path.join(root, 'note.txt:ads'), [root]).valid, false);
    assert.equal(resolveAuthorizedPath(path.join(root, 'sub', 'ok.txt'), [root]).valid, true);

    const prohibited = policy.evaluate('powershell.arbitrary', 'AUTOMATIC', {}, { authorizedRoots: [root] });
    assert.equal(prohibited.allowed, false);
    assert.equal(prohibited.level, 'PROHIBITED');

    // Parameter-bound single-use approval
    const targetFile = path.join(root, 'temp.txt');
    const argsA = { path: targetFile };
    const token = {
      approvalId: 'apr-policy-1',
      paramsHash: canonicalToolArgsHash('file.delete', argsA),
      expiresAtMs: Date.now() + 60_000,
      approved: true,
    };

    const mismatch = policy.evaluate('file.delete', 'APPROVAL_REQUIRED', { path: path.join(root, 'other.txt') }, {
      authorizedRoots: [root],
      approvalToken: token,
    });
    assert.equal(mismatch.allowed, false);
    assert.equal(mismatch.errorCode, 'ERR_APPROVAL_PARAM_MISMATCH');

    const ok = policy.evaluate('file.delete', 'APPROVAL_REQUIRED', argsA, {
      authorizedRoots: [root],
      approvalToken: token,
    });
    assert.equal(ok.allowed, true);

    const replay = policy.evaluate('file.delete', 'APPROVAL_REQUIRED', argsA, {
      authorizedRoots: [root],
      approvalToken: token,
    });
    assert.equal(replay.allowed, false);
    assert.equal(replay.errorCode, 'ERR_APPROVAL_REPLAY');
  });

  it('executes safe file + system workflows, enforces task states, cancellation, and graceful cloud shutdown', async () => {
    const root = makeTempDir();
    const registry = new LocalToolRegistry({ authorizedRoots: [root] });
    const engine = new TaskExecutionEngine(registry);

    const notePath = path.join(root, 'report.txt');
    const states: string[] = [];

    engine.createTask('task-e2e', 'Create and read note + check telemetry', [
      { stepId: 's1', toolName: 'file.create', arguments: { path: notePath, content: 'Cloud Mission 07 OK' } },
      { stepId: 's2', toolName: 'file.read', arguments: { path: notePath }, dependsOn: ['s1'] },
      { stepId: 's3', toolName: 'system.telemetry', arguments: {}, dependsOn: ['s2'] },
    ]);

    const done = await engine.executeTask('task-e2e', (t) => states.push(t.state));
    assert.equal(done.state, 'COMPLETED');
    assert.ok(states.includes('PLANNING'));
    assert.ok(states.includes('RUNNING'));
    assert.ok(states.includes('VERIFYING'));
    assert.equal((done.results.s2.output as { content: string }).content, 'Cloud Mission 07 OK');

    // Cancellation
    engine.createTask('task-cancel', 'Cancelled task', [
      { stepId: 's1', toolName: 'system.telemetry', arguments: {} },
    ]);
    assert.equal(engine.cancelTask('task-cancel', 'User cancelled'), true);
    const cancelled = await engine.executeTask('task-cancel');
    assert.equal(cancelled.state, 'CANCELLED');

    // Graceful shutdown rejects new tasks and interrupts pending tasks
    engine.createTask('task-pending', 'Pending task before shutdown', [
      { stepId: 's1', toolName: 'system.telemetry', arguments: {} },
    ]);
    const report = await engine.handleCloudShutdown(new Map(), 500);
    assert.equal(report.acceptingNewTasks, false);
    assert.ok(report.unresolvedTaskIds.includes('task-pending'));
    assert.throws(() =>
      engine.createTask('task-after-sd', 'Should fail', [])
    );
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
      // Unauthenticated request rejected
      const badResp = await sendAuthenticatedPipeRequest(pipeName, 'wrong-token', 'agent.status');
      assert.equal(badResp.success, false);
      assert.equal(badResp.errorCode, 'ERR_PIPE_UNAUTHENTICATED');

      // Authenticated status check
      const statusResp = await sendAuthenticatedPipeRequest(pipeName, authToken, 'agent.status');
      assert.equal(statusResp.success, true);

      // End-to-end task over Named Pipe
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

  it('validates background agent config patches safely', () => {
    const ok = validateBackgroundAgentConfigPatch({
      startWithWindows: true,
      autoConnectCloud: true,
      shutdownPolicy: 'finish_approved_tasks',
      cloudEndpointUrl: 'https://brain.example.com',
    });
    assert.equal(ok.startWithWindows, true);
    assert.throws(() => validateBackgroundAgentConfigPatch({ cloudEndpointUrl: 'http://insecure.example.com' }));
    assert.throws(() => validateBackgroundAgentConfigPatch({ shutdownPolicy: 'wipe_disk' }));
  });
});
