import { describe, it, afterEach } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import Module = require('node:module');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

function findProjectRoot(): string {
  // When running from dist/test-build/tests, resolve up to repository root cleanly
  if (fs.existsSync(path.join(PROJECT_ROOT, 'src', 'main', 'index.ts'))) {
    return PROJECT_ROOT;
  }
  return path.resolve(__dirname, '..', '..', '..');
}

describe('Electron Security Settings & Renderer Credential Isolation [Static + Contract Verification]', () => {
  it('preserves contextIsolation: true, nodeIntegration: false, and sandbox: true in main process', () => {
    const root = findProjectRoot();
    const mainSrc = fs.readFileSync(path.join(root, 'src', 'main', 'index.ts'), 'utf-8');

    assert.match(mainSrc, /contextIsolation:\s*true/);
    assert.match(mainSrc, /nodeIntegration:\s*false/);
    assert.match(mainSrc, /sandbox:\s*true/);
  });

  it('renderer never imports Electron, credentials.enc, safeStorage, or direct localhost URLs without IPC', () => {
    const root = findProjectRoot();
    const rendererDir = path.join(root, 'src', 'renderer');
    const preloadSrc = fs.readFileSync(path.join(root, 'src', 'preload', 'index.ts'), 'utf-8');

    // Preload exposes strict jarvisAPI and never exposes raw key getters or ipcRenderer directly
    assert.match(preloadSrc, /contextBridge\.exposeInMainWorld\('jarvisAPI',\s*api\)/);
    assert.doesNotMatch(preloadSrc, /getApiKey/);
    assert.doesNotMatch(preloadSrc, /safeStorage/);
    assert.doesNotMatch(preloadSrc, /ipcRenderer\.send\(/);

    const filesToCheck: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) filesToCheck.push(full);
      }
    };
    walk(rendererDir);

    assert.ok(filesToCheck.length > 5);
    for (const file of filesToCheck) {
      const content = fs.readFileSync(file, 'utf-8');
      assert.doesNotMatch(content, /from\s+['"]electron['"]|require\(['"]electron['"]\)/, `Forbidden Electron import in ${file}`);
      assert.doesNotMatch(content, /credentials\.enc/, `Forbidden vault file reference in ${file}`);
      assert.doesNotMatch(content, /safeStorage\.(encryptString|decryptString|isEncryptionAvailable)/, `Forbidden safeStorage API call in ${file}`);
      assert.doesNotMatch(content, /fetch\(\s*['"]http:\/\/(?:127\.0\.0\.1|localhost)/, `Forbidden direct localhost fetch in ${file}`);
    }
  });
});

describe('CredentialStorageService & AIConfigService Isolation [Mock Electron Harness]', () => {
  const originalLoad = (Module as any)._load;
  const tempDirs: string[] = [];

  afterEach(() => {
    (Module as any)._load = originalLoad;
    while (tempDirs.length > 0) {
      const d = tempDirs.pop()!;
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  });

  it('encrypts cloud API keys via safeStorage, rejects local vault storage, and never leaks plaintext keys', () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-vault-test-'));
    tempDirs.push(userDataDir);

    const root = findProjectRoot();
    const credModulePath = require.resolve(path.join(root, 'dist', 'test-build', 'src', 'main', 'services', 'credentialStorageService.js'));
    delete require.cache[credModulePath];

    (Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
      if (request === 'electron') {
        return {
          app: { getPath: () => userDataDir },
          safeStorage: {
            isEncryptionAvailable: () => true,
            encryptString: (plain: string) => Buffer.from(`MOCK_DPAPI:${Buffer.from(plain, 'utf-8').toString('base64')}`, 'utf-8'),
            decryptString: (buf: Buffer) => {
              const s = buf.toString('utf-8');
              assert.ok(s.startsWith('MOCK_DPAPI:'));
              return Buffer.from(s.slice('MOCK_DPAPI:'.length), 'base64').toString('utf-8');
            },
          },
        };
      }
      return originalLoad.call(this, request, parent, isMain);
    };

    const { credentialStorageService } = require(credModulePath);
    const sampleSecret = 'AIzaSyMockSecretValue1234567890';
    const saveRes = credentialStorageService.saveApiKey('gemini', sampleSecret);
    assert.equal(saveRes.success, true);

    // Reject storing a cloud credential under 'local'
    const localSaveRes = credentialStorageService.saveApiKey('local' as any, 'secret');
    assert.equal(localSaveRes.success, false);

    // Verify encrypted vault on disk does not contain plaintext key
    const vaultRaw = fs.readFileSync(path.join(userDataDir, 'credentials.enc'), 'utf-8');
    assert.equal(vaultRaw.includes(sampleSecret), false);

    // Verify masked status never reveals the full secret
    const status = credentialStorageService.getStorageStatus('gemini');
    assert.equal(status.hasKey, true);
    assert.equal(status.isEncrypted, true);
    assert.equal(status.storageType, 'WINDOWS_DPAPI');
    assert.equal(status.maskedKey, 'AIza...7890');
    assert.equal(status.maskedKey?.includes(sampleSecret), false);
  });

  it('aiConfigService rejects persisting non-loopback local backend URLs', () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-config-test-'));
    tempDirs.push(userDataDir);

    const root = findProjectRoot();
    const cfgModulePath = require.resolve(path.join(root, 'dist', 'test-build', 'src', 'main', 'services', 'aiConfigService.js'));
    delete require.cache[cfgModulePath];

    (Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
      if (request === 'electron') {
        return { app: { getPath: () => userDataDir } };
      }
      return originalLoad.call(this, request, parent, isMain);
    };

    const { aiConfigService } = require(cfgModulePath);
    assert.throws(() =>
      aiConfigService.updateConfig({
        local: {
          enabled: true,
          kind: 'openjarvis_sidecar',
          baseUrl: 'http://0.0.0.0:8000',
          model: 'qwen3.5:2b',
          timeoutMs: 15000,
        },
      })
    );

    const validCfg = aiConfigService.updateConfig({
      local: {
        enabled: true,
        kind: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        model: 'qwen3.5:2b',
        timeoutMs: 15000,
      },
    });
    assert.equal(validCfg.local?.enabled, true);
    assert.equal(validCfg.local?.baseUrl, 'http://127.0.0.1:11434');
  });
});

describe('Block 1 Security Hardening Regressions [Unit + Mock]', () => {
  it('IPC validation rejects oversized chat, invalid provider patches, and untrusted senders', () => {
    const {
      assertTrustedIpcSender,
      validateChatInput,
      validateProviderConfigPatch,
      MAX_CHAT_INPUT_CHARS,
    } = require('../src/main/ipc/validation');

    assert.throws(() => validateChatInput('   '));
    assert.throws(() => validateChatInput('x'.repeat(MAX_CHAT_INPUT_CHARS + 1)));
    assert.equal(validateChatInput('  Status check  '), 'Status check');

    assert.throws(() => validateProviderConfigPatch({ primaryProvider: 'evil_provider' }));
    assert.throws(() => validateProviderConfigPatch({ local: { baseUrl: 'http://127.0.0.1:11434?leak=1' } }));
    const okPatch = validateProviderConfigPatch({ primaryProvider: 'gemini', autoFailover: true });
    assert.equal(okPatch.primaryProvider, 'gemini');

    const fakeWebContents = { id: 1 };
    const fakeWin = { isDestroyed: () => false, webContents: fakeWebContents };
    assert.doesNotThrow(() =>
      assertTrustedIpcSender({ sender: fakeWebContents, senderFrame: { url: 'file:///app/index.html' } }, fakeWin)
    );
    assert.throws(() =>
      assertTrustedIpcSender({ sender: { id: 99 }, senderFrame: { url: 'file:///app/index.html' } }, fakeWin)
    );
    assert.throws(() =>
      assertTrustedIpcSender({ sender: fakeWebContents, senderFrame: { url: 'https://evil.example/x' } }, fakeWin)
    );
  });

  it('OpenJarvisLocalBackend blocks HTTP redirects and oversized responses', async () => {
    const { OpenJarvisLocalBackend } = require('../src/main/services/localBackend');

    const redirectBackend = new OpenJarvisLocalBackend({
      getConfig: () => ({
        enabled: true,
        kind: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        model: 'qwen3.5:2b',
        timeoutMs: 3000,
      }),
      fetchImpl: async (_url: string, init?: RequestInit) => {
        assert.equal(init?.redirect, 'error');
        throw new TypeError('Failed to fetch: redirect mode is error');
      },
    });
    const redirRes = await redirectBackend.generate({ messages: [{ role: 'user', content: 'Hi' }] });
    assert.equal(redirRes.success, false);
    assert.equal(redirRes.error?.code, 'NON_LOOPBACK_REJECTED');

    const hugeBackend = new OpenJarvisLocalBackend({
      getConfig: () => ({
        enabled: true,
        kind: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        model: 'qwen3.5:2b',
        timeoutMs: 3000,
      }),
      fetchImpl: async () =>
        new Response('A'.repeat(3 * 1024 * 1024), { status: 200 }),
    });
    const hugeRes = await hugeBackend.generate({ messages: [{ role: 'user', content: 'Hi' }] });
    assert.equal(hugeRes.success, false);
  });
});
