import { ipcMain, BrowserWindow, app } from 'electron';
import { IPC_CHANNELS } from '../../shared/constants';
import { systemService } from '../services/systemService';
import { chatService } from '../services/chatService';
import { credentialStorageService } from '../services/credentialStorageService';
import { aiProviderManager } from '../services/aiProviderManager';
import { aiConfigService } from '../services/aiConfigService';
import {
  assertTrustedIpcSender,
  isValidAIProviderId,
  validateChatInput,
  validateProviderConfigPatch,
} from './validation';
import type { CloudProviderId } from '../../shared/types';

export function registerIpcHandlers(mainWindow: BrowserWindow): void {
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

  // Diagnostics
  ipcMain.handle(IPC_CHANNELS.DIAGNOSTIC_RUN, (event) => {
    assertTrustedIpcSender(event, mainWindow);
    return systemService.runDiagnostics();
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
