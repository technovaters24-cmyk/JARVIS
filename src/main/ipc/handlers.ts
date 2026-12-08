import { ipcMain, BrowserWindow, app, shell } from 'electron';
import { execFile } from 'child_process';
import * as path from 'path';
import { IPC_CHANNELS } from '../../shared/constants';
import { systemService } from '../services/systemService';
import { chatService } from '../services/chatService';
import { credentialStorageService } from '../services/credentialStorageService';
import { aiProviderManager } from '../services/aiProviderManager';
import { aiConfigService } from '../services/aiConfigService';
import { voiceManagerService } from '../services/voice/voiceManager';
import { DesktopAutomationService } from '../services/automation/desktopAutomationService';
import { backgroundAgentSupervisor } from '../services/backgroundAgent/backgroundAgentSupervisor';
import { SqliteMemoryStore } from '../services/memory';
import {
  assertTrustedIpcSender,
  isValidAIProviderId,
  validateBackgroundAgentConfigPatch,
  validateChatInput,
  validateProviderConfigPatch,
  validateVoiceConfigPatch,
} from './validation';
import type { CloudProviderId } from '../../shared/types';

export function registerIpcHandlers(mainWindow: BrowserWindow): void {
  const automationService = new DesktopAutomationService({
    getTelemetry: () => systemService.getTelemetry(),
    runDiagnostics: () => systemService.runDiagnostics(),
    getAppInfo: () => ({
      name: 'J.A.R.V.I.S. Desktop',
      version: app.getVersion() || '1.0.0',
      electronVersion: process.versions.electron,
    }),
    searchMemorySafe: (query: string) =>
      chatService.getMemoryStore().retriever.retrieveContext(query, { limit: 5, includeQuarantined: false }),
    openExternalUrl: async (url: string) => {
      await shell.openExternal(url);
    },
    openApprovedApp: async (appKey: string) => {
      const exeMap: Record<string, string> = {
        notepad: 'notepad.exe',
        calc: 'calc.exe',
        mspaint: 'mspaint.exe',
      };
      const exe = exeMap[appKey];
      if (!exe) {
        throw new Error(`Unsupported approved app '${appKey}'.`);
      }
      execFile(exe, [], { windowsHide: false });
      return `Launched ${exe}`;
    },
    getApprovedNotesDir: () => {
      let dir = '';
      try {
        dir = app.getPath('userData');
      } catch {
        dir = path.join(process.env.APPDATA || '', 'jarvis-desktop');
      }
      return path.join(dir, 'notes');
    },
    recordTrace: (entry) => {
      const store = chatService.getMemoryStore();
      if (store instanceof SqliteMemoryStore) {
        store.recordTrace(entry);
      }
    },
  });

  automationService.setApprovalListener((prompt) => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IPC_CHANNELS.AUTOMATION_APPROVAL_REQUEST, prompt);
    }
  });
  chatService.setAutomationService(automationService);
  // Window management
  ipcMain.handle(IPC_CHANNELS.WINDOW_MINIMIZE, (event) => {
    assertTrustedIpcSender(event, mainWindow);
    mainWindow.minimize();
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW_MAXIMIZE, (event) => {
    assertTrustedIpcSender(event, mainWindow);
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW_CLOSE, (event) => {
    assertTrustedIpcSender(event, mainWindow);
    mainWindow.close();
  });

  ipcMain.handle(IPC_CHANNELS.WINDOW_IS_MAXIMIZED, (event) => {
    assertTrustedIpcSender(event, mainWindow);
    return mainWindow.isMaximized();
  });

  // Telemetry
  ipcMain.handle(IPC_CHANNELS.TELEMETRY_GET, (event) => {
    assertTrustedIpcSender(event, mainWindow);
    return systemService.getTelemetry();
  });

  // Chat & AI Assistant
  ipcMain.handle(IPC_CHANNELS.CHAT_SEND, async (event, text: unknown) => {
    assertTrustedIpcSender(event, mainWindow);
    const cleanText = validateChatInput(text);
    return await chatService.handleUserMessage(cleanText);
  });

  ipcMain.handle(IPC_CHANNELS.CHAT_STREAM_START, async (event, requestId: unknown, text: unknown) => {
    assertTrustedIpcSender(event, mainWindow);
    if (typeof requestId !== 'string' || !requestId.trim() || requestId.length > 128) {
      throw new Error('Invalid stream requestId.');
    }
    const cleanText = validateChatInput(text);
    return await chatService.handleUserMessageStream(requestId, cleanText, (streamEvent) => {
      if (!mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC_CHANNELS.CHAT_STREAM_EVENT, streamEvent);
      }
    });
  });

  ipcMain.handle(IPC_CHANNELS.CHAT_STREAM_CANCEL, (event, requestId: unknown) => {
    assertTrustedIpcSender(event, mainWindow);
    if (typeof requestId !== 'string' || !requestId.trim()) {
      return false;
    }
    return chatService.cancelStream(requestId.trim());
  });

  ipcMain.handle(IPC_CHANNELS.CHAT_CLEAR, (event) => {
    assertTrustedIpcSender(event, mainWindow);
    chatService.clearHistory();
    return true;
  });

  ipcMain.handle(IPC_CHANNELS.CHAT_GET_HISTORY, (event) => {
    assertTrustedIpcSender(event, mainWindow);
    return chatService.getSavedMessages();
  });

  // Diagnostics (Real live subsystem probe across Host, Providers, Memory, Voice & Automation)
  ipcMain.handle(IPC_CHANNELS.DIAGNOSTIC_RUN, (event) => {
    assertTrustedIpcSender(event, mainWindow);
    const base = systemService.runDiagnostics();
    const aiStatus = aiProviderManager.getStatus();
    const memStatus = chatService.getMemoryStatus();
    const voiceStatus = voiceManagerService.getStatus();
    const autoStatus = automationService.getStatus();

    const cloudOnline = aiStatus.providers.gemini.hasKey || aiStatus.providers.groq.hasKey;
    const localCfg = aiStatus.config.local;

    return [
      ...base,
      {
        subsystem: 'AI_PROVIDER_MATRIX',
        status: cloudOnline ? 'ONLINE' : 'DEGRADED',
        integrity: cloudOnline ? 100 : 60,
        detail: `Primary=${aiStatus.config.primaryProvider} | GeminiKey=${aiStatus.providers.gemini.hasKey} | GroqKey=${aiStatus.providers.groq.hasKey} | Local=${localCfg?.enabled ? 'ENABLED' : 'OPTIONAL_OFF'}`,
      },
      {
        subsystem: 'SQLITE_MEMORY_STORE',
        status: memStatus.available ? 'ONLINE' : 'DEGRADED',
        integrity: memStatus.fts5Enabled ? 100 : 85,
        detail: `Engine=${memStatus.engine} | FTS5=${memStatus.fts5Enabled} | Facts=${memStatus.factCount} | Quarantined=${memStatus.quarantinedCount}`,
      },
      {
        subsystem: 'VOICE_INTELLIGENCE',
        status: voiceStatus.sttAvailable ? 'ONLINE' : 'STANDBY',
        integrity: voiceStatus.sttAvailable ? 98 : 75,
        detail: `Mode=${voiceStatus.config.mode} | STT=${voiceStatus.sttDetail} | WakeWord=${voiceStatus.wakeWord.supported ? 'READY' : 'PUSH_TO_TALK_ONLY'}`,
      },
      {
        subsystem: 'TRUSTED_AUTOMATION_GATE',
        status: 'ONLINE',
        integrity: 100,
        detail: `Mode=${autoStatus.permissionMode} | Trusted=${autoStatus.trustedActions.length} | ApprovalRequired=${autoStatus.approvalRequiredActions.length} | ForbiddenBlocked=${autoStatus.forbiddenActionsCount}`,
      },
    ];
  });

  // Application Info
  ipcMain.handle(IPC_CHANNELS.APP_INFO, (event) => {
    assertTrustedIpcSender(event, mainWindow);
    return {
      name: 'J.A.R.V.I.S. Desktop',
      version: app.getVersion() || '1.0.0',
      electronVersion: process.versions.electron,
    };
  });

  // Multi-AI Neural Status & Configuration (with safeStorage DPAPI encryption)
  ipcMain.handle(IPC_CHANNELS.AI_STATUS, (event) => {
    assertTrustedIpcSender(event, mainWindow);
    return aiProviderManager.getStatus();
  });

  ipcMain.handle(IPC_CHANNELS.AI_SET_CONFIG, (event, config: unknown) => {
    assertTrustedIpcSender(event, mainWindow);
    const current = aiConfigService.getConfig();
    const validatedPatch = validateProviderConfigPatch(config, current.local);
    return aiConfigService.updateConfig(validatedPatch);
  });

  ipcMain.handle(IPC_CHANNELS.AI_SET_KEY, (event, providerOrKey: unknown, maybeKey?: unknown) => {
    assertTrustedIpcSender(event, mainWindow);
    let provider: unknown = 'gemini';
    let key: unknown = '';

    if (maybeKey !== undefined) {
      provider = providerOrKey;
      key = maybeKey;
    } else {
      key = providerOrKey;
    }

    if (provider !== 'gemini' && provider !== 'groq') {
      return { success: false, error: `Unsupported cloud credential provider '${String(provider)}'.` };
    }
    if (typeof key !== 'string') {
      return { success: false, error: 'Invalid key payload type.' };
    }
    return credentialStorageService.saveApiKey(provider as CloudProviderId, key);
  });

  ipcMain.handle(IPC_CHANNELS.AI_DELETE_KEY, (event, provider?: unknown) => {
    assertTrustedIpcSender(event, mainWindow);
    const target = provider ?? 'gemini';
    if (target !== 'gemini' && target !== 'groq') {
      return false;
    }
    return credentialStorageService.deleteApiKey(target);
  });

  ipcMain.handle(IPC_CHANNELS.AI_TEST_PROVIDER, (event, provider: unknown) => {
    assertTrustedIpcSender(event, mainWindow);
    const target = provider ?? 'gemini';
    if (!isValidAIProviderId(target)) {
      return {
        success: false,
        latencyMs: 0,
        message: 'Invalid Provider',
        error: `Unknown provider '${String(target)}'.`,
      };
    }
    return aiProviderManager.testProvider(target);
  });

  ipcMain.handle(IPC_CHANNELS.LOCAL_HEALTH, (event) => {
    assertTrustedIpcSender(event, mainWindow);
    return aiProviderManager.checkLocalBackendHealth();
  });

  // Persistent Memory Operations
  ipcMain.handle(IPC_CHANNELS.MEMORY_STATUS, (event) => {
    assertTrustedIpcSender(event, mainWindow);
    return chatService.getMemoryStatus();
  });

  ipcMain.handle(IPC_CHANNELS.MEMORY_LIST_FACTS, (event) => {
    assertTrustedIpcSender(event, mainWindow);
    return chatService.listMemoryFacts();
  });

  ipcMain.handle(IPC_CHANNELS.MEMORY_ADD_FACT, (event, content: unknown, category?: unknown) => {
    assertTrustedIpcSender(event, mainWindow);
    if (typeof content !== 'string' || !content.trim() || content.length > 500) {
      return { accepted: false, reason: 'Invalid fact content (1-500 chars required).' };
    }
    const validCat =
      category === 'preference' || category === 'project' || category === 'context' || category === 'note'
        ? category
        : 'note';
    return chatService.addMemoryFact(content, validCat);
  });

  ipcMain.handle(IPC_CHANNELS.MEMORY_REMOVE_FACT, (event, factId: unknown) => {
    assertTrustedIpcSender(event, mainWindow);
    if (typeof factId !== 'string' || !factId.trim()) return false;
    return chatService.removeMemoryFact(factId.trim());
  });

  ipcMain.handle(IPC_CHANNELS.MEMORY_LIST_QUARANTINE, (event) => {
    assertTrustedIpcSender(event, mainWindow);
    return chatService.listQuarantinedMemory();
  });

  ipcMain.handle(IPC_CHANNELS.MEMORY_DISMISS_QUARANTINE, (event, id: unknown) => {
    assertTrustedIpcSender(event, mainWindow);
    if (typeof id !== 'string' || !id.trim()) return false;
    return chatService.dismissQuarantinedMemory(id.trim());
  });

  ipcMain.handle(IPC_CHANNELS.MEMORY_BACKUP, (event) => {
    assertTrustedIpcSender(event, mainWindow);
    return chatService.exportMemoryBackup();
  });

  // Voice Intelligence Operations
  ipcMain.handle(IPC_CHANNELS.VOICE_STATUS, (event) => {
    assertTrustedIpcSender(event, mainWindow);
    return voiceManagerService.getStatus();
  });

  ipcMain.handle(IPC_CHANNELS.VOICE_SET_CONFIG, (event, rawConfig: unknown) => {
    assertTrustedIpcSender(event, mainWindow);
    const validatedPatch = validateVoiceConfigPatch(rawConfig);
    return voiceManagerService.updateConfig(validatedPatch);
  });

  ipcMain.handle(
    IPC_CHANNELS.VOICE_TRANSCRIBE,
    async (event, audioBytes: unknown, mimeType: unknown, durationMs?: unknown) => {
      assertTrustedIpcSender(event, mainWindow);
      if (!(audioBytes instanceof Uint8Array)) {
        return {
          success: false,
          text: '',
          provider: voiceManagerService.getConfig().sttProvider,
          latencyMs: 0,
          errorCode: 'ERR_INVALID_AUDIO_PAYLOAD',
          error: 'Expected Uint8Array audio payload.',
        };
      }
      const cleanMime = typeof mimeType === 'string' && mimeType.length < 64 ? mimeType : 'audio/webm';
      const cleanDur = typeof durationMs === 'number' && Number.isFinite(durationMs) ? durationMs : undefined;
      return await voiceManagerService.transcribe({
        audioBytes,
        mimeType: cleanMime,
        durationMs: cleanDur,
      });
    }
  );

  // Trusted Desktop Automation Operations
  ipcMain.handle(IPC_CHANNELS.AUTOMATION_STATUS, (event) => {
    assertTrustedIpcSender(event, mainWindow);
    return automationService.getStatus();
  });

  ipcMain.handle(IPC_CHANNELS.AUTOMATION_SET_MODE, (event, mode: unknown) => {
    assertTrustedIpcSender(event, mainWindow);
    if (mode === 'TRUSTED' || mode === 'STRICT_APPROVAL') {
      automationService.setPermissionMode(mode);
    }
    return automationService.getStatus();
  });

  ipcMain.handle(
    IPC_CHANNELS.AUTOMATION_EXECUTE,
    async (event, actionName: unknown, args: unknown, reason?: unknown) => {
      assertTrustedIpcSender(event, mainWindow);
      if (typeof actionName !== 'string' || !actionName.trim() || actionName.length > 100) {
        throw new Error('Invalid automation action name.');
      }
      const cleanArgs =
        args && typeof args === 'object' && !Array.isArray(args)
          ? (args as Record<string, unknown>)
          : {};
      const cleanReason = typeof reason === 'string' ? reason.slice(0, 200) : undefined;
      return await automationService.executeAction(actionName, cleanArgs, { reason: cleanReason });
    }
  );

  ipcMain.handle(
    IPC_CHANNELS.AUTOMATION_APPROVAL_RESPONSE,
    (event, approvalId: unknown, approved: unknown) => {
      assertTrustedIpcSender(event, mainWindow);
      if (typeof approvalId !== 'string' || typeof approved !== 'boolean') {
        return false;
      }
      return automationService.resolveApproval(approvalId, approved);
    }
  );

  // Cloud Brain & Windows Background Agent Operations
  ipcMain.handle(IPC_CHANNELS.BG_AGENT_STATUS, async (event) => {
    assertTrustedIpcSender(event, mainWindow);
    return await backgroundAgentSupervisor.getStatus();
  });

  ipcMain.handle(IPC_CHANNELS.BG_AGENT_SET_CONFIG, (event, rawConfig: unknown) => {
    assertTrustedIpcSender(event, mainWindow);
    const validatedPatch = validateBackgroundAgentConfigPatch(rawConfig);
    return backgroundAgentSupervisor.updateConfig(validatedPatch);
  });

  ipcMain.handle(IPC_CHANNELS.BG_AGENT_START, async (event) => {
    assertTrustedIpcSender(event, mainWindow);
    return await backgroundAgentSupervisor.startWorker();
  });

  ipcMain.handle(IPC_CHANNELS.BG_AGENT_STOP, async (event) => {
    assertTrustedIpcSender(event, mainWindow);
    await backgroundAgentSupervisor.stopWorker();
    return true;
  });

  ipcMain.handle(IPC_CHANNELS.CLOUD_SESSION_CONTROL, async (event, action: unknown) => {
    assertTrustedIpcSender(event, mainWindow);
    if (action !== 'start' && action !== 'stop' && action !== 'restart') {
      throw new Error(`Invalid cloud session control action '${String(action)}'.`);
    }
    return await backgroundAgentSupervisor.controlCloudSession(action);
  });

  // Broadcast telemetry update stream every 2 seconds
  const telemetryInterval = setInterval(() => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send(IPC_CHANNELS.TELEMETRY_STREAM, systemService.getTelemetry());
    }
  }, 2000);

  mainWindow.on('closed', () => {
    clearInterval(telemetryInterval);
    chatService.cancelAllStreams();
  });
}
