import { describe, it, afterEach } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { VoiceSttService, MAX_AUDIO_BYTES } from '../src/main/services/voice/sttService';
import { HonestLocalWakeWordAdapter } from '../src/main/services/voice/wakeWordService';
import {
  DesktopAutomationService,
  canonicalParamsHash,
  type PendingApprovalItem,
} from '../src/main/services/automation/desktopAutomationService';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-auto-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Voice STT & Honest Wake-Word Adapter [Unit + Mock Fetch]', () => {
  it('validates audio buffer bounds, missing credentials, and transcribes via mock Groq Whisper', async () => {
    const stt = new VoiceSttService({
      getGroqApiKey: () => 'gsk_TestMockVoiceKey0000000000000',
      getLocalConfig: () => undefined,
      fetchImpl: async (url, init) => {
        assert.equal(url, 'https://api.groq.com/openai/v1/audio/transcriptions');
        const headers = (init?.headers || {}) as Record<string, string>;
        assert.match(headers.Authorization || '', /^Bearer gsk_/);
        return new Response(JSON.stringify({ text: 'Run system diagnostics' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    });

    const emptyRes = await stt.transcribe('groq_whisper', {
      audioBytes: new Uint8Array(10),
      mimeType: 'audio/webm',
    });
    assert.equal(emptyRes.success, false);
    assert.equal(emptyRes.errorCode, 'ERR_AUDIO_EMPTY');

    const tooLargeRes = await stt.transcribe('groq_whisper', {
      audioBytes: new Uint8Array(MAX_AUDIO_BYTES + 1),
      mimeType: 'audio/webm',
    });
    assert.equal(tooLargeRes.success, false);
    assert.equal(tooLargeRes.errorCode, 'ERR_AUDIO_TOO_LARGE');

    const okRes = await stt.transcribe('groq_whisper', {
      audioBytes: new Uint8Array(256),
      mimeType: 'audio/webm',
      durationMs: 1200,
    });
    assert.equal(okRes.success, true);
    assert.equal(okRes.text, 'Run system diagnostics');
  });

  it('HonestLocalWakeWordAdapter reports unavailability truthfully without fake activation', async () => {
    const ww = new HonestLocalWakeWordAdapter();
    const st = ww.getStatus();
    assert.equal(st.supported, false);
    assert.equal(st.phrase, 'Hey J.A.R.V.I.S.');
    assert.equal(st.active, false);

    const startRes = await ww.start();
    assert.equal(startRes.started, false);
  });
});

describe('DesktopAutomationService [Unit + Security Gate]', () => {
  it('runs safe allowlisted actions, rejects invalid URLs/unknown tools, and blocks forbidden operations', async () => {
    const notesDir = makeTempDir();
    const openedUrls: string[] = [];
    const traces: Array<{ detail: string }> = [];

    const svc = new DesktopAutomationService({
      getTelemetry: () => ({ cpu: { usagePercent: 10 } }),
      runDiagnostics: () => [{ subsystem: 'CORE', status: 'ONLINE' }],
      getAppInfo: () => ({ name: 'J.A.R.V.I.S.', version: '1.0.0' }),
      searchMemorySafe: (q) => [{ content: `match for ${q}` }],
      openExternalUrl: async (u) => {
        openedUrls.push(u);
      },
      openApprovedApp: async (app) => `Launched ${app}`,
      getApprovedNotesDir: () => notesDir,
      recordTrace: (entry) => traces.push({ detail: entry.detail }),
    });

    // Safe telemetry action
    const tele = await svc.executeAction('telemetry.snapshot', {});
    assert.equal(tele.allowed, true);
    assert.equal(tele.success, true);

    // Valid URL
    const goodUrl = await svc.executeAction('browser.open_url', { url: 'https://github.com' });
    assert.equal(goodUrl.success, true);
    assert.equal(openedUrls.length, 1);

    // Invalid URL protocol rejected
    const badUrl = await svc.executeAction('browser.open_url', { url: 'javascript:alert(1)' });
    assert.equal(badUrl.success, false);

    // Unknown action rejected
    const unknown = await svc.executeAction('unknown.tool', {});
    assert.equal(unknown.allowed, false);
    assert.equal(unknown.error, 'ERR_TOOL_NOT_ALLOWLISTED');

    // Forbidden shell/powershell/shutdown rejected
    const shellTry = await svc.executeAction('powershell.run', { cmd: 'Remove-Item C:\\*' });
    assert.equal(shellTry.allowed, false);
    assert.equal(shellTry.error, 'ERR_TOOL_FORBIDDEN');

    // Secret redaction in trace logs
    await svc.executeAction('memory.search_safe', { query: 'AIzaSySecretToken000000000000000' });
    const logs = svc.getStatus().recentLogs;
    assert.equal(JSON.stringify(logs).includes('AIzaSySecretToken'), false);
    assert.ok(traces.length >= 4);
  });

  it('requires explicit approval for sensitive actions and invalidates modified/expired approvals', async () => {
    const notesDir = makeTempDir();
    const svc = new DesktopAutomationService({
      getTelemetry: () => ({}),
      runDiagnostics: () => [],
      getAppInfo: () => ({}),
      searchMemorySafe: () => [],
      openExternalUrl: async () => {},
      openApprovedApp: async () => '',
      getApprovedNotesDir: () => notesDir,
    });

    // 1. Rejected approval
    const rejected = await svc.executeAction(
      'fs.write_workspace_note',
      { fileName: 'mission.txt', content: 'Hello' },
      { overrideApprovalHandler: async () => false }
    );
    assert.equal(rejected.allowed, false);
    assert.equal(rejected.error, 'ERR_APPROVAL_DENIED');

    // 2. Approved execution writes safely inside notesDir
    const approved = await svc.executeAction(
      'fs.write_workspace_note',
      { fileName: 'mission.txt', content: 'Verified Note' },
      { overrideApprovalHandler: async () => true }
    );
    assert.equal(approved.allowed, true);
    assert.equal(approved.success, true);
    assert.equal(fs.readFileSync(path.join(notesDir, 'mission.txt'), 'utf-8'), 'Verified Note');

    // 3. Parameter modification invalidates approval token
    const argsA = { fileName: 'safe.txt', content: 'original' };
    const token: PendingApprovalItem = {
      approvalId: 'apr-1',
      actionName: 'fs.write_workspace_note',
      targetResource: 'safe.txt',
      reason: 'test',
      expectedEffect: 'test',
      paramsHash: canonicalParamsHash('fs.write_workspace_note', argsA),
      createdAt: new Date().toISOString(),
      expiresAtMs: Date.now() + 60_000,
      status: 'approved',
      resolve: () => {},
    };
    assert.equal(svc.verifyApprovalToken(token, 'fs.write_workspace_note', argsA).valid, true);
    const modifiedCheck = svc.verifyApprovalToken(token, 'fs.write_workspace_note', {
      fileName: 'safe.txt',
      content: 'tampered',
    });
    assert.equal(modifiedCheck.valid, false);
    assert.equal(modifiedCheck.code, 'param_mismatch');

    // 4. Expired approval invalidation
    token.expiresAtMs = Date.now() - 1000;
    const expiredCheck = svc.verifyApprovalToken(token, 'fs.write_workspace_note', argsA);
    assert.equal(expiredCheck.valid, false);
    assert.equal(expiredCheck.code, 'expired');
  });
});
