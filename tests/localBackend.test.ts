import { describe, it, afterEach } from 'node:test';
import * as assert from 'node:assert/strict';
import * as http from 'node:http';
import {
  DEFAULT_LOCAL_BACKEND_CONFIG,
  LocalBackendProcessManager,
  OpenJarvisLocalBackend,
  isLoopbackHostname,
  validateLocalBackendConfig,
} from '../src/main/services/localBackend';
import { createLocalProvider } from '../src/main/services/providers/localProvider';
import type { LocalBackendConfig } from '../src/shared/types';

function startMockServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind ephemeral loopback port'));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((resClose) => {
            server.close(() => resClose());
          }),
      });
    });
  });
}

describe('Local Backend Validation & Security Boundaries [Unit]', () => {
  it('accepts strictly loopback hosts and rejects 0.0.0.0 and external hosts', () => {
    assert.equal(isLoopbackHostname('127.0.0.1'), true);
    assert.equal(isLoopbackHostname('localhost'), true);
    assert.equal(isLoopbackHostname('::1'), true);
    assert.equal(isLoopbackHostname('0.0.0.0'), false);
    assert.equal(isLoopbackHostname('192.168.1.50'), false);
    assert.equal(isLoopbackHostname('169.254.169.254'), false);
    assert.equal(isLoopbackHostname('example.com'), false);
  });

  it('rejects invalid backend configurations (wildcard, bad protocol, bad timeout, empty model)', () => {
    const wildcard = validateLocalBackendConfig({
      ...DEFAULT_LOCAL_BACKEND_CONFIG,
      enabled: true,
      baseUrl: 'http://0.0.0.0:8000',
    });
    assert.equal(wildcard.valid, false);
    assert.match(wildcard.errors.join(' '), /non-loopback/i);

    const external = validateLocalBackendConfig({
      ...DEFAULT_LOCAL_BACKEND_CONFIG,
      enabled: true,
      baseUrl: 'https://api.evil.test:8000',
    });
    assert.equal(external.valid, false);

    const badTimeout = validateLocalBackendConfig({
      ...DEFAULT_LOCAL_BACKEND_CONFIG,
      enabled: true,
      timeoutMs: 100,
    });
    assert.equal(badTimeout.valid, false);

    const emptyModel = validateLocalBackendConfig({
      ...DEFAULT_LOCAL_BACKEND_CONFIG,
      enabled: true,
      model: '   ',
    });
    assert.equal(emptyModel.valid, false);
  });

  it('builds loopback-only sidecar launch specs and rejects unsafe configs', () => {
    const pm = new LocalBackendProcessManager();
    const spec = pm.buildSafeSidecarLaunchSpec('C:\\Python313\\python.exe', {
      enabled: true,
      kind: 'openjarvis_sidecar',
      baseUrl: 'http://127.0.0.1:8123',
      model: 'qwen3.5:2b',
      timeoutMs: 15000,
    });

    assert.equal(spec.bindHost, '127.0.0.1');
    assert.equal(spec.port, 8123);
    assert.deepEqual(spec.args, ['-m', 'openjarvis.cli', 'serve', '--host', '127.0.0.1', '--port', '8123']);
    assert.equal(spec.requiresIsolatedPython, true);
    assert.equal(spec.supportedPythonRange, '>=3.11,<3.14');

    assert.throws(() =>
      pm.buildSafeSidecarLaunchSpec('C:\\Python313\\python.exe', {
        enabled: true,
        kind: 'openjarvis_sidecar',
        baseUrl: 'http://0.0.0.0:8123',
        model: 'qwen3.5:2b',
        timeoutMs: 15000,
      })
    );
  });
});

describe('OpenJarvisLocalBackend [Mock Loopback HTTP Integration]', () => {
  let activeClose: (() => Promise<void>) | null = null;

  afterEach(async () => {
    if (activeClose) {
      await activeClose();
      activeClose = null;
    }
  });

  it('reports BACKEND_DISABLED cleanly without network calls when disabled', async () => {
    let fetchCalled = false;
    const backend = new OpenJarvisLocalBackend({
      getConfig: () => ({ ...DEFAULT_LOCAL_BACKEND_CONFIG, enabled: false }),
      fetchImpl: async () => {
        fetchCalled = true;
        throw new Error('Should not be called');
      },
    });

    const health = await backend.checkHealth();
    assert.equal(health.available, false);
    assert.equal(health.errorCode, 'BACKEND_DISABLED');
    assert.equal(fetchCalled, false);

    const gen = await backend.generate({ messages: [{ role: 'user', content: 'Hi' }] });
    assert.equal(gen.success, false);
    assert.equal(gen.error?.code, 'BACKEND_DISABLED');
  });

  it('performs Ollama health check and chat generation against loopback mock HTTP server', async () => {
    const srv = await startMockServer((req, res) => {
      if (req.url === '/api/tags' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [{ name: 'qwen3.5:2b' }, { name: 'llama3.2:3b' }] }));
        return;
      }
      if (req.url === '/api/chat' && req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
          const parsed = JSON.parse(body);
          assert.equal(parsed.model, 'qwen3.5:2b');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model: 'qwen3.5:2b',
              message: { role: 'assistant', content: 'Mock Ollama operational telemetry verified, Sir.' },
              done_reason: 'stop',
              prompt_eval_count: 24,
              eval_count: 10,
            })
          );
        });
        return;
      }
      res.writeHead(404).end();
    });
    activeClose = srv.close;

    const config: LocalBackendConfig = {
      enabled: true,
      kind: 'ollama',
      baseUrl: srv.url,
      model: 'qwen3.5:2b',
      timeoutMs: 5000,
    };

    const backend = new OpenJarvisLocalBackend({ getConfig: () => config });
    const health = await backend.checkHealth();
    assert.equal(health.available, true);
    assert.deepEqual(health.models, ['qwen3.5:2b', 'llama3.2:3b']);

    const provider = createLocalProvider(backend);
    const result = await provider.generateResponse(
      '',
      'qwen3.5:2b',
      'System',
      [{ role: 'user', text: 'Previous' }],
      'Status report'
    );
    assert.equal(result.success, true);
    assert.match(result.content, /Mock Ollama/);
  });

  it('supports OpenJarvis sidecar health, bearer auth, and OpenAI-compat generation [Mock Server]', async () => {
    const srv = await startMockServer((req, res) => {
      if (req.headers.authorization !== 'Bearer oj_test_token') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Missing token' } }));
        return;
      }
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok' }));
        return;
      }
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'qwen3.5:4b' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'qwen3.5:4b',
            choices: [{ message: { content: 'Sidecar response verified.' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 15, completion_tokens: 4, total_tokens: 19 },
          })
        );
        return;
      }
      res.writeHead(404).end();
    });
    activeClose = srv.close;

    const backend = new OpenJarvisLocalBackend({
      getConfig: () => ({
        enabled: true,
        kind: 'openjarvis_sidecar',
        baseUrl: srv.url,
        model: 'qwen3.5:4b',
        timeoutMs: 5000,
        sidecarToken: 'oj_test_token',
      }),
    });

    const health = await backend.checkHealth();
    assert.equal(health.available, true);
    assert.deepEqual(health.models, ['qwen3.5:4b']);

    const response = await backend.generate({ messages: [{ role: 'user', content: 'Ping' }] });
    assert.equal(response.success, true);
    assert.equal(response.content, 'Sidecar response verified.');
    assert.equal(response.usage?.totalTokens, 19);
  });

  it('handles unreachable loopback port cleanly as CONNECTION_REFUSED', async () => {
    // Bind and immediately close to guarantee unused port on 127.0.0.1
    const tempSrv = await startMockServer((_req, res) => res.end());
    const unusedUrl = tempSrv.url;
    await tempSrv.close();

    const backend = new OpenJarvisLocalBackend({
      getConfig: () => ({
        enabled: true,
        kind: 'ollama',
        baseUrl: unusedUrl,
        model: 'qwen3.5:2b',
        timeoutMs: 3000,
      }),
    });

    const health = await backend.checkHealth();
    assert.equal(health.available, false);
    assert.equal(health.errorCode, 'CONNECTION_REFUSED');

    const gen = await backend.generate({ messages: [{ role: 'user', content: 'Hello' }] });
    assert.equal(gen.success, false);
    assert.equal(gen.error?.code, 'CONNECTION_REFUSED');
  });

  it('aborts slow local responses with structured TIMEOUT error [Mock Slow Server]', async () => {
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const srv = await startMockServer((_req, res) => {
      const t = setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200).end('{}');
        }
      }, 3000);
      timers.push(t);
    });
    activeClose = async () => {
      timers.forEach(clearTimeout);
      await srv.close();
    };

    const backend = new OpenJarvisLocalBackend({
      getConfig: () => ({
        enabled: true,
        kind: 'ollama',
        baseUrl: srv.url,
        model: 'qwen3.5:2b',
        timeoutMs: 1100,
      }),
    });

    const res = await backend.generate({
      messages: [{ role: 'user', content: 'Slow request' }],
      timeoutMs: 150,
    });
    assert.equal(res.success, false);
    assert.equal(res.error?.code, 'TIMEOUT');
    assert.equal(res.error?.retryable, true);
  });

  it('streams SSE chunks cleanly for future streaming responses [Mock Server]', async () => {
    const srv = await startMockServer((req, res) => {
      if (req.url === '/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"choices":[{"delta":{"content":"All systems "},"finish_reason":null}]}\n\n');
        res.write('data: {"choices":[{"delta":{"content":"online, Sir."},"finish_reason":"stop"}]}\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(404).end();
    });
    activeClose = srv.close;

    const backend = new OpenJarvisLocalBackend({
      getConfig: () => ({
        enabled: true,
        kind: 'openjarvis_sidecar',
        baseUrl: srv.url,
        model: 'qwen3.5:2b',
        timeoutMs: 3000,
      }),
    });

    const deltas: string[] = [];
    for await (const chunk of backend.streamGenerate({ messages: [{ role: 'user', content: 'Status' }] })) {
      if (chunk.delta) deltas.push(chunk.delta);
    }
    assert.equal(deltas.join(''), 'All systems online, Sir.');
  });
});
