import { describe, it, afterEach } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  AgentOrchestrator,
  validateToolArguments,
  type OrchestratorProgressEvent,
  type ProviderToolDefinition,
} from '../src/main/services/agents';
import {
  DesktopAutomationService,
  canonicalParamsHash,
  type PendingApprovalItem,
} from '../src/main/services/automation/desktopAutomationService';
import { GeminiProvider } from '../src/main/services/providers/geminiProvider';
import { GroqProvider } from '../src/main/services/providers/groqProvider';
import { validateVoiceConfigPatch } from '../src/main/ipc/validation';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-orch-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Phase 1: Schema Validation & Provider Tool Normalization [Unit + Mock Fetch]', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const sampleSchema: ProviderToolDefinition['parameters'] = {
    type: 'object',
    properties: {
      app: { type: 'string', description: 'App name', enum: ['notepad', 'calc'] },
      dryRun: { type: 'boolean', description: 'Dry run flag' },
    },
    required: ['app'],
    additionalProperties: false,
  };

  it('validates closed schemas and rejects missing, extra, or mistyped arguments', () => {
    const ok = validateToolArguments(sampleSchema, { app: 'notepad', dryRun: true });
    assert.equal(ok.valid, true);
    assert.deepEqual(ok.sanitized, { app: 'notepad', dryRun: true });

    assert.equal(validateToolArguments(sampleSchema, {}).valid, false);
    assert.equal(validateToolArguments(sampleSchema, { app: 'notepad', extra: 1 }).valid, false);
    assert.equal(validateToolArguments(sampleSchema, { app: 'powershell' }).valid, false);
    assert.equal(validateToolArguments(sampleSchema, { app: 'notepad', dryRun: 'yes' }).valid, false);
  });

  it('GeminiProvider.generateWithTools encodes/decodes dotted tool names cleanly [Mock Fetch]', async () => {
    let sentBody: any = null;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body || '{}'));
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ functionCall: { name: 'telemetry__snapshot', args: {} } }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const gemini = new GeminiProvider();
    const res = await gemini.generateWithTools(
      'AIzaMockKey',
      'gemini-3.8-flash',
      [{ role: 'user', content: 'Check system telemetry' }],
      [
        {
          name: 'telemetry.snapshot',
          description: 'Read telemetry',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
      ]
    );

    assert.equal(res.success, true);
    assert.equal(sentBody.tools[0].functionDeclarations[0].name, 'telemetry__snapshot');
    assert.equal(res.toolCalls.length, 1);
    assert.equal(res.toolCalls[0].name, 'telemetry.snapshot');
  });

  it('GroqProvider.generateWithTools parses tool_calls and rejects malformed JSON args [Mock Fetch]', async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '',
                tool_calls: [
                  { id: 'call_1', function: { name: 'open__url', arguments: '{"url":"https://github.com"}' } },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const groq = new GroqProvider();
    const okRes = await groq.generateWithTools(
      'gsk_Mock',
      'llama-3.3-70b-versatile',
      [{ role: 'user', content: 'Open GitHub' }],
      []
    );
    assert.equal(okRes.success, true);
    assert.equal(okRes.toolCalls[0].name, 'open.url');
    assert.equal(okRes.toolCalls[0].arguments.url, 'https://github.com');

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                tool_calls: [{ id: 'call_bad', function: { name: 'open__url', arguments: '{not-json' } }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    const badRes = await groq.generateWithTools(
      'gsk_Mock',
      'llama-3.3-70b-versatile',
      [{ role: 'user', content: 'Open GitHub' }],
      []
    );
    assert.equal(badRes.success, false);
    assert.match(badRes.content, /Invalid JSON tool arguments/);
  });
});

describe('Phase 1-3: AgentOrchestrator, Desktop Tools & Approval Replay [Unit + Integration]', () => {
  function makeAutomation(notesDir: string) {
    return new DesktopAutomationService({
      getTelemetry: () => ({ cpu: { usagePercent: 18 }, memory: { usagePercent: 45 } }),
      runDiagnostics: () => [{ subsystem: 'CORE', status: 'ONLINE', integrity: 100, detail: 'OK' }],
      getAppInfo: () => ({ name: 'J.A.R.V.I.S. Desktop', version: '1.0.0' }),
      searchMemorySafe: (q) => [{ content: `Memory hit for ${q}` }],
      openExternalUrl: async () => {},
      openApprovedApp: async (a) => `Launched ${a}`,
      getApprovedNotesDir: () => notesDir,
    });
  }

  it('orchestrates sequential tool calls end-to-end and records sanitized traces', async () => {
    const dir = makeTempDir();
    const auto = makeAutomation(dir);
    const traces: Array<{ detail: string }> = [];
    const stages: string[] = [];

    let callCount = 0;
    const orch = new AgentOrchestrator({
      callModel: async (msgs) => {
        callCount += 1;
        if (callCount === 1) {
          return {
            success: true,
            content: '',
            toolCalls: [{ id: 'tc-1', name: 'telemetry.snapshot', arguments: {} }],
            provider: 'gemini',
            providerName: 'Google Gemini',
            modelUsed: 'gemini-3.8-flash',
            failoverOccurred: false,
          };
        }
        if (callCount === 2) {
          return {
            success: true,
            content: '',
            toolCalls: [{ id: 'tc-2', name: 'system.disk_space', arguments: {} }],
            provider: 'gemini',
            providerName: 'Google Gemini',
            modelUsed: 'gemini-3.8-flash',
            failoverOccurred: false,
          };
        }
        assert.ok(msgs.some((m) => m.role === 'tool' && m.toolName === 'telemetry.snapshot'));
        assert.ok(msgs.some((m) => m.role === 'tool' && m.toolName === 'system.disk_space'));
        return {
          success: true,
          content: 'All systems nominal, Sir. CPU is at 18% and disk space is healthy.',
          toolCalls: [],
          provider: 'gemini',
          providerName: 'Google Gemini',
          modelUsed: 'gemini-3.8-flash',
          failoverOccurred: false,
        };
      },
      tools: auto.getProviderToolDefinitions(),
      executeTool: (name, args, meta) => auto.executeAction(name, args, { reason: meta.reason }),
      recordTrace: (e) => traces.push({ detail: e.detail }),
      maxRounds: 4,
    });

    const result = await orch.run(
      [{ role: 'user', content: 'Check my system status and disk space' }],
      { onProgress: (ev: OrchestratorProgressEvent) => stages.push(ev.stage) }
    );

    assert.equal(result.success, true);
    assert.equal(result.roundsUsed, 3);
    assert.equal(result.toolSteps.length, 2);
    assert.equal(result.toolSteps[0].toolName, 'telemetry.snapshot');
    assert.equal(result.toolSteps[1].toolName, 'system.disk_space');
    assert.ok(stages.includes('selecting_tool'));
    assert.ok(stages.includes('executing_tool'));
    assert.ok(stages.includes('completed'));
    assert.ok(traces.length >= 1);
  });

  it('rejects unknown tools, enforces maxRounds cap, supports cancellation, and blocks approval replay', async () => {
    const dir = makeTempDir();
    const auto = makeAutomation(dir);

    // 1. Unknown tool fed back cleanly, maxRounds stops infinite loop
    const boundedOrch = new AgentOrchestrator({
      callModel: async (_msgs, tools) => {
        if (tools.length === 0) {
          return {
            success: true,
            content: 'Summary after max rounds.',
            toolCalls: [],
            provider: 'groq',
            providerName: 'Groq Cloud',
            modelUsed: 'llama-3.3-70b-versatile',
            failoverOccurred: false,
          };
        }
        return {
          success: true,
          content: '',
          toolCalls: [{ id: 'tc-bad', name: 'powershell.run', arguments: { cmd: 'whoami' } }],
          provider: 'groq',
          providerName: 'Groq Cloud',
          modelUsed: 'llama-3.3-70b-versatile',
          failoverOccurred: false,
        };
      },
      tools: auto.getProviderToolDefinitions(),
      executeTool: (name, args, meta) => auto.executeAction(name, args, { reason: meta.reason }),
      maxRounds: 2,
    });

    const boundedRes = await boundedOrch.run([{ role: 'user', content: 'Run arbitrary command' }]);
    assert.equal(boundedRes.roundsUsed, 2);
    assert.equal(boundedRes.toolSteps[0].allowed, false);
    assert.equal(boundedRes.toolSteps[0].error, 'ERR_UNKNOWN_TOOL');

    // 2. Cancellation
    const cancelCtrl = new AbortController();
    cancelCtrl.abort();
    const cancelRes = await boundedOrch.run([{ role: 'user', content: 'Cancelled' }], {
      signal: cancelCtrl.signal,
    });
    assert.equal(cancelRes.cancelled, true);

    // 3. Single-use approval replay block
    const args = { fileName: 'note.txt', content: 'alpha' };
    const token: PendingApprovalItem = {
      approvalId: 'apr-single-use',
      actionName: 'fs.write_workspace_note',
      targetResource: 'note.txt',
      reason: 'test',
      expectedEffect: 'write note',
      paramsHash: canonicalParamsHash('fs.write_workspace_note', args),
      createdAt: new Date().toISOString(),
      expiresAtMs: Date.now() + 60_000,
      status: 'approved',
      resolve: () => {},
    };
    assert.equal(auto.verifyApprovalToken(token, 'fs.write_workspace_note', args, true).valid, true);
    const replay = auto.verifyApprovalToken(token, 'fs.write_workspace_note', args, true);
    assert.equal(replay.valid, false);
    assert.equal(replay.code, 'replay');
  });

  it('Phase 4: validateVoiceConfigPatch enforces strict runtime enums, ranges, and keys', () => {
    const valid = validateVoiceConfigPatch({
      mode: 'CINEMATIC',
      sttProvider: 'groq_whisper',
      speechSpeed: 1.15,
      volume: 0.85,
      muted: false,
      autoSpeak: true,
    });
    assert.equal(valid.mode, 'CINEMATIC');
    assert.equal(valid.speechSpeed, 1.15);

    assert.throws(() => validateVoiceConfigPatch({ mode: 'PIRATE' }));
    assert.throws(() => validateVoiceConfigPatch({ speechSpeed: 3.0 }));
    assert.throws(() => validateVoiceConfigPatch({ volume: -0.2 }));
    assert.throws(() => validateVoiceConfigPatch({ muted: 'false' }));
    assert.throws(() => validateVoiceConfigPatch({ arbitraryField: 'evil' }));
  });
});
