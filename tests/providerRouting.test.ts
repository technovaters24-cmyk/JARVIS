import { describe, it, afterEach } from 'node:test';
import * as assert from 'node:assert/strict';
import { GeminiProvider } from '../src/main/services/providers/geminiProvider';
import { GroqProvider } from '../src/main/services/providers/groqProvider';
import { createLocalProvider } from '../src/main/services/providers/localProvider';
import { ProviderRouter } from '../src/main/services/routing/providerRouter';
import {
  DEFAULT_LOCAL_BACKEND_CONFIG,
  OpenJarvisLocalBackend,
} from '../src/main/services/localBackend';
import type { IAIProvider } from '../src/main/services/providers/types';
import type { ProviderConfig } from '../src/shared/types';

function makeMockProvider(
  id: 'gemini' | 'groq' | 'local',
  handler: () => Promise<Awaited<ReturnType<IAIProvider['generateResponse']>>>
): IAIProvider {
  return {
    id,
    displayName: id === 'gemini' ? 'Google Gemini' : id === 'groq' ? 'Groq Cloud' : 'Local AI',
    defaultModel: id === 'gemini' ? 'gemini-3.8-flash' : id === 'groq' ? 'llama-3.3-70b-versatile' : 'qwen3.5:2b',
    generateResponse: handler,
    testConnection: async () => ({ success: true, latencyMs: 5, message: 'OK' }),
  };
}

describe('Existing Gemini & Groq Provider Compatibility [Mock Fetch]', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('GeminiProvider preserves request format, 10-turn context window, and parses response', async () => {
    let capturedUrl = '';
    let capturedBody: any = null;

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedBody = JSON.parse(String(init?.body || '{}'));
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Gemini mock reply acknowledged, Sir.' }] } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const provider = new GeminiProvider();
    const turns = Array.from({ length: 12 }, (_, idx) => ({
      role: (idx % 2 === 0 ? 'user' : 'model') as 'user' | 'model',
      text: `turn-${idx}`,
    }));

    const res = await provider.generateResponse(
      'AIzaFakeMockKeyForTestOnly0000000000',
      'gemini-3.8-flash',
      'SYS',
      turns,
      'Current question'
    );

    assert.equal(res.success, true);
    assert.equal(res.content, 'Gemini mock reply acknowledged, Sir.');
    assert.match(capturedUrl, /generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-3\.8-flash:generateContent/);
    // 10 history turns + 1 current message = 11 contents entries
    assert.equal(capturedBody.contents.length, 11);
    assert.equal(capturedBody.contents[0].parts[0].text, 'turn-2');
    assert.equal(capturedBody.systemInstruction.parts[0].text, 'SYS');
  });

  it('GroqProvider preserves OpenAI-compat endpoint, Bearer header, and 429 quota classification', async () => {
    let capturedAuth = '';
    let capturedUrl = '';

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(input);
      const headers = (init?.headers || {}) as Record<string, string>;
      capturedAuth = headers.Authorization || '';
      return new Response(
        JSON.stringify({ error: { message: 'Rate limit exceeded' } }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const provider = new GroqProvider();
    const res = await provider.generateResponse(
      'gsk_MockKeyForUnitTestOnly000000000',
      'llama-3.3-70b-versatile',
      'SYS',
      [],
      'Ping'
    );

    assert.equal(capturedUrl, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(capturedAuth, 'Bearer gsk_MockKeyForUnitTestOnly000000000');
    assert.equal(res.success, false);
    assert.equal(res.isQuotaError, true);
    assert.equal(res.statusCode, 429);
  });
});

describe('ProviderRouter Selection & Explicit Fallback Rules [Unit + Mock Providers]', () => {
  it('selects configured primary provider and reports routing telemetry', async () => {
    const config: ProviderConfig = {
      primaryProvider: 'gemini',
      backupProvider: 'groq',
      autoFailover: true,
      geminiModel: 'gemini-3.8-flash',
      groqModel: 'llama-3.3-70b-versatile',
      local: { ...DEFAULT_LOCAL_BACKEND_CONFIG, enabled: false },
    };

    const router = new ProviderRouter({
      providers: {
        gemini: makeMockProvider('gemini', async () => ({ success: true, content: 'From Gemini', statusCode: 200 })),
        groq: makeMockProvider('groq', async () => ({ success: true, content: 'From Groq', statusCode: 200 })),
        local: makeMockProvider('local', async () => ({ success: true, content: 'From Local', statusCode: 200 })),
      },
      getConfig: () => config,
      getCloudApiKey: (id) => (id === 'gemini' ? 'key-g' : 'key-q'),
      getSystemPrompt: () => 'SYS',
    });

    const out = await router.routeAndGenerate([], 'Hello');
    assert.equal(out.success, true);
    assert.equal(out.provider, 'gemini');
    assert.equal(out.failoverOccurred, false);
    assert.deepEqual(out.attemptedProviders, ['gemini']);
  });

  it('performs explicit fallback from Gemini HTTP 429 to Groq when autoFailover is enabled', async () => {
    const config: ProviderConfig = {
      primaryProvider: 'gemini',
      backupProvider: 'groq',
      autoFailover: true,
      geminiModel: 'gemini-3.8-flash',
      groqModel: 'llama-3.3-70b-versatile',
    };

    const router = new ProviderRouter({
      providers: {
        gemini: makeMockProvider('gemini', async () => ({
          success: false,
          content: 'Quota hit',
          statusCode: 429,
          isQuotaError: true,
        })),
        groq: makeMockProvider('groq', async () => ({
          success: true,
          content: 'Groq backup answer',
          statusCode: 200,
        })),
        local: makeMockProvider('local', async () => ({ success: false, content: 'unused' })),
      },
      getConfig: () => config,
      getCloudApiKey: () => 'fake-key',
      getSystemPrompt: () => 'SYS',
    });

    const out = await router.routeAndGenerate([], 'Hello');
    assert.equal(out.success, true);
    assert.equal(out.provider, 'groq');
    assert.equal(out.failoverOccurred, true);
    assert.equal(out.primaryAttempted, 'gemini');
    assert.deepEqual(out.attemptedProviders, ['gemini', 'groq']);
  });

  it('never silently switches providers when autoFailover is false or explicitProvider is chosen', async () => {
    let groqCalled = false;
    const config: ProviderConfig = {
      primaryProvider: 'gemini',
      backupProvider: 'groq',
      autoFailover: false,
      geminiModel: 'gemini-3.8-flash',
      groqModel: 'llama-3.3-70b-versatile',
    };

    const router = new ProviderRouter({
      providers: {
        gemini: makeMockProvider('gemini', async () => ({
          success: false,
          content: 'Gemini 429 error',
          statusCode: 429,
          isQuotaError: true,
        })),
        groq: makeMockProvider('groq', async () => {
          groqCalled = true;
          return { success: true, content: 'Should not run', statusCode: 200 };
        }),
        local: makeMockProvider('local', async () => ({ success: false, content: 'unused' })),
      },
      getConfig: () => config,
      getCloudApiKey: () => 'fake-key',
      getSystemPrompt: () => 'SYS',
    });

    const resStrict = await router.routeAndGenerate([], 'Hello');
    assert.equal(resStrict.success, false);
    assert.equal(resStrict.provider, 'gemini');
    assert.equal(resStrict.failoverOccurred, false);
    assert.equal(groqCalled, false);

    // Even if autoFailover is true, explicitProvider without allowFallback stays strict
    const strictOverride = await router.routeAndGenerate([], 'Hello', {
      explicitProvider: 'gemini',
      allowFallback: false,
    });
    assert.equal(strictOverride.success, false);
    assert.equal(groqCalled, false);
  });

  it('preserves local privacy boundary: never falls back from local to cloud unless explicitly permitted', async () => {
    let cloudCalled = false;
    const baseConfig: ProviderConfig = {
      primaryProvider: 'local',
      backupProvider: 'gemini',
      autoFailover: true,
      allowLocalToCloudFallback: false,
      geminiModel: 'gemini-3.8-flash',
      groqModel: 'llama-3.3-70b-versatile',
      local: {
        enabled: true,
        kind: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        model: 'qwen3.5:2b',
        timeoutMs: 3000,
      },
    };

    const offlineLocal = createLocalProvider(
      new OpenJarvisLocalBackend({
        getConfig: () => baseConfig.local!,
        fetchImpl: async () => {
          throw new Error('connect ECONNREFUSED 127.0.0.1:11434');
        },
      })
    );

    const router = new ProviderRouter({
      providers: {
        gemini: makeMockProvider('gemini', async () => {
          cloudCalled = true;
          return { success: true, content: 'Cloud fallback answer', statusCode: 200 };
        }),
        groq: makeMockProvider('groq', async () => ({ success: false, content: 'unused' })),
        local: offlineLocal,
      },
      getConfig: () => baseConfig,
      getCloudApiKey: () => 'fake-key',
      getSystemPrompt: () => 'SYS',
    });

    const blocked = await router.routeAndGenerate([], 'Private local note');
    assert.equal(blocked.success, false);
    assert.equal(blocked.provider, 'local');
    assert.equal(blocked.routingReason, 'local_to_cloud_fallback_blocked_for_privacy');
    assert.equal(cloudCalled, false);

    // Now opt in explicitly
    baseConfig.allowLocalToCloudFallback = true;
    const allowed = await router.routeAndGenerate([], 'Private local note');
    assert.equal(allowed.success, true);
    assert.equal(allowed.provider, 'gemini');
    assert.equal(allowed.failoverOccurred, true);
    assert.equal(cloudCalled, true);
  });
});
