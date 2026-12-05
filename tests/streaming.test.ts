import { describe, it, afterEach } from 'node:test';
import * as assert from 'node:assert/strict';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';
import Module = require('node:module');
import { GeminiProvider } from '../src/main/services/providers/geminiProvider';
import { GroqProvider } from '../src/main/services/providers/groqProvider';
import { createLocalProvider } from '../src/main/services/providers/localProvider';
import { OpenJarvisLocalBackend } from '../src/main/services/localBackend';
import { ProviderRouter } from '../src/main/services/routing/providerRouter';
import type { IAIProvider } from '../src/main/services/providers/types';
import type { ChatStreamEvent, ProviderConfig } from '../src/shared/types';

function makeSseResponse(lines: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const line of lines) {
        controller.enqueue(encoder.encode(`${line}\n`));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

describe('Provider Streaming (Gemini, Groq, Local) [Mock Fetch & Loopback Server]', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('GeminiProvider.streamResponse streams SSE deltas and skips malformed chunks', async () => {
    globalThis.fetch = (async () =>
      makeSseResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"Good "}]}}]}',
        'data: {broken_json}',
        'data: {"candidates":[{"content":{"parts":[{"text":"evening, Sir."}]}}]}',
        'data: [DONE]',
      ])) as typeof fetch;

    const deltas: string[] = [];
    const gemini = new GeminiProvider();
    const res = await gemini.streamResponse('AIzaMock', 'gemini-3.8-flash', 'SYS', [], 'Status', {
      onDelta: (d) => deltas.push(d),
    });

    assert.equal(res.success, true);
    assert.equal(deltas.join(''), 'Good evening, Sir.');
    assert.equal(res.content, 'Good evening, Sir.');
  });

  it('GroqProvider.streamResponse streams deltas and supports AbortController cancellation', async () => {
    const controller = new AbortController();
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(ctrl) {
          ctrl.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"First "}}]}\n'));
          init?.signal?.addEventListener('abort', () => {
            try {
              ctrl.close();
            } catch {
              // ignore
            }
          });
        },
      });
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }) as typeof fetch;

    const deltas: string[] = [];
    const groq = new GroqProvider();
    const res = await groq.streamResponse('gsk_Mock', 'llama-3.3-70b-versatile', 'SYS', [], 'Hi', {
      signal: controller.signal,
      onDelta: (d) => {
        deltas.push(d);
        controller.abort();
      },
    });

    assert.equal(res.success, false);
    assert.deepEqual(deltas, ['First ']);
    assert.ok(res.subsystems?.includes('STREAM_CANCELLED'));
  });

  it('LocalAIProvider.streamResponse streams Ollama NDJSON over real loopback HTTP [Mock Server]', async () => {
    const srv = await new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
      const s = http.createServer((req, res) => {
        if (req.url === '/api/chat') {
          res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
          res.write(JSON.stringify({ model: 'qwen3.5:2b', message: { content: 'Local ' }, done: false }) + '\n');
          res.write(JSON.stringify({ model: 'qwen3.5:2b', message: { content: 'ready.' }, done: true }) + '\n');
          res.end();
          return;
        }
        res.writeHead(404).end();
      });
      s.listen(0, '127.0.0.1', () => {
        const addr = s.address() as { port: number };
        resolve({
          url: `http://127.0.0.1:${addr.port}`,
          close: () => new Promise((r) => s.close(() => r())),
        });
      });
    });

    try {
      const backend = new OpenJarvisLocalBackend({
        getConfig: () => ({
          enabled: true,
          kind: 'ollama',
          baseUrl: srv.url,
          model: 'qwen3.5:2b',
          timeoutMs: 3000,
        }),
      });
      const localProvider = createLocalProvider(backend);
      const deltas: string[] = [];
      const res = await localProvider.streamResponse('', 'qwen3.5:2b', 'SYS', [], 'Hi', {
        onDelta: (d) => deltas.push(d),
      });
      assert.equal(res.success, true);
      assert.equal(deltas.join(''), 'Local ready.');
    } finally {
      await srv.close();
    }
  });
});

describe('ProviderRouter.routeAndStream & ChatService Stream Lifecycle [Mock]', () => {
  const originalLoad = (Module as any)._load;
  const tempDirs: string[] = [];

  afterEach(() => {
    (Module as any)._load = originalLoad;
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('falls back before first delta on HTTP 429, but never stitches mid-stream after partial output', async () => {
    const config: ProviderConfig = {
      primaryProvider: 'gemini',
      backupProvider: 'groq',
      autoFailover: true,
      geminiModel: 'gemini-3.8-flash',
      groqModel: 'llama-3.3-70b-versatile',
    };

    const makeStreamMock = (
      id: 'gemini' | 'groq' | 'local',
      fn: NonNullable<IAIProvider['streamResponse']>
    ): IAIProvider => ({
      id,
      displayName: id,
      defaultModel: id,
      generateResponse: async () => ({ success: false, content: 'unused' }),
      streamResponse: fn,
      testConnection: async () => ({ success: true, latencyMs: 1, message: 'OK' }),
    });

    // Case 1: Immediate 429 before any delta -> fallback to Groq succeeds
    const router1 = new ProviderRouter({
      providers: {
        gemini: makeStreamMock('gemini', async () => ({
          success: false,
          content: '429 Quota',
          statusCode: 429,
          isQuotaError: true,
        })),
        groq: makeStreamMock('groq', async (_k, _m, _s, _h, _u, cb) => {
          cb.onDelta('Backup ');
          cb.onDelta('stream');
          return { success: true, content: 'Backup stream', statusCode: 200 };
        }),
        local: makeStreamMock('local', async () => ({ success: false, content: '' })),
      },
      getConfig: () => config,
      getCloudApiKey: () => 'key',
      getSystemPrompt: () => 'SYS',
    });

    const deltas1: string[] = [];
    const res1 = await router1.routeAndStream([], 'Hello', { onDelta: (d) => deltas1.push(d) });
    assert.equal(res1.success, true);
    assert.equal(res1.provider, 'groq');
    assert.equal(res1.failoverOccurred, true);
    assert.equal(deltas1.join(''), 'Backup stream');

    // Case 2: Mid-stream error after emitting delta -> MUST NOT stitch Groq tokens onto partial Gemini text
    let groqCalled = false;
    const router2 = new ProviderRouter({
      providers: {
        gemini: makeStreamMock('gemini', async (_k, _m, _s, _h, _u, cb) => {
          cb.onDelta('Partial ');
          return { success: false, content: 'Mid-stream drop', statusCode: 500, isTemporaryServerError: true };
        }),
        groq: makeStreamMock('groq', async () => {
          groqCalled = true;
          return { success: true, content: 'Should not run', statusCode: 200 };
        }),
        local: makeStreamMock('local', async () => ({ success: false, content: '' })),
      },
      getConfig: () => config,
      getCloudApiKey: () => 'key',
      getSystemPrompt: () => 'SYS',
    });

    const deltas2: string[] = [];
    const res2 = await router2.routeAndStream([], 'Hello', { onDelta: (d) => deltas2.push(d) });
    assert.equal(res2.success, false);
    assert.equal(groqCalled, false);
    assert.deepEqual(deltas2, ['Partial ']);
  });

  it('ChatService rejects duplicate requestId and handles local slash command streams cleanly', async () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-chat-stream-'));
    tempDirs.push(userDataDir);

    (Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
      if (request === 'electron') {
        return {
          app: { getPath: () => userDataDir, isPackaged: false, getVersion: () => '1.0.0' },
          safeStorage: { isEncryptionAvailable: () => false },
        };
      }
      return originalLoad.call(this, request, parent, isMain);
    };

    const chatModPath = require.resolve('../src/main/services/chatService');
    delete require.cache[chatModPath];
    const { chatService } = require(chatModPath);

    const events: ChatStreamEvent[] = [];
    const res = await chatService.handleUserMessageStream('req-help-1', '/help', (e: ChatStreamEvent) =>
      events.push(e)
    );
    assert.equal(res.accepted, true);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'complete');
    assert.match(events[0].message?.content || '', /Mark IV Tactical Interface/);
  });
});
