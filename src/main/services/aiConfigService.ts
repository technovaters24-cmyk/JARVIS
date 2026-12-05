import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import type { ProviderConfig } from '../../shared/types';
import { DEFAULT_LOCAL_BACKEND_CONFIG, validateLocalBackendConfig } from './localBackend';

const DEFAULT_CONFIG: ProviderConfig = {
  primaryProvider: 'gemini',
  backupProvider: 'groq',
  autoFailover: true,
  allowLocalToCloudFallback: false,
  geminiModel: 'gemini-3.8-flash',
  groqModel: 'llama-3.3-70b-versatile',
  local: { ...DEFAULT_LOCAL_BACKEND_CONFIG },
};

class AIConfigService {
  private config: ProviderConfig = { ...DEFAULT_CONFIG };
  private configLoaded = false;

  private getConfigPath(): string {
    let userDataDir = '';
    try {
      userDataDir = app.getPath('userData');
    } catch {
      // fallback
    }

    const appData = process.env.APPDATA || '';
    const jarvisAppData = path.join(appData, 'jarvis-desktop');

    if (userDataDir && fs.existsSync(userDataDir)) {
      return path.join(userDataDir, 'ai-config.json');
    }

    if (!fs.existsSync(jarvisAppData)) {
      try {
        fs.mkdirSync(jarvisAppData, { recursive: true });
      } catch {
        // ignore
      }
    }
    return path.join(jarvisAppData, 'ai-config.json');
  }

  public getConfig(): ProviderConfig {
    if (!this.configLoaded) {
      this.loadConfig();
    }
    return {
      ...this.config,
      local: {
        ...DEFAULT_LOCAL_BACKEND_CONFIG,
        ...(this.config.local || {}),
      },
    };
  }

  public loadConfig(): void {
    try {
      const configPath = this.getConfigPath();
      if (fs.existsSync(configPath)) {
        const raw = fs.readFileSync(configPath, 'utf-8');
        const parsed = JSON.parse(raw);
        const mergedLocal = {
          ...DEFAULT_LOCAL_BACKEND_CONFIG,
          ...(parsed?.local && typeof parsed.local === 'object' ? parsed.local : {}),
        };
        const localValidation = validateLocalBackendConfig(mergedLocal);
        this.config = {
          ...DEFAULT_CONFIG,
          ...parsed,
          local: localValidation.valid ? mergedLocal : { ...DEFAULT_LOCAL_BACKEND_CONFIG, enabled: false },
        };
      }
    } catch (err: any) {
      console.warn('Could not read ai-config.json, using defaults:', err.message);
    }
    this.configLoaded = true;
  }

  public updateConfig(partial: Partial<ProviderConfig>): ProviderConfig {
    const current = this.getConfig();
    const mergedLocal = partial.local
      ? {
          ...DEFAULT_LOCAL_BACKEND_CONFIG,
          ...(current.local || {}),
          ...partial.local,
        }
      : current.local;

    if (mergedLocal) {
      const validation = validateLocalBackendConfig(mergedLocal);
      if (!validation.valid) {
        throw new Error(`Invalid local backend configuration: ${validation.errors.join(' ')}`);
      }
    }

    this.config = {
      ...current,
      ...partial,
      local: mergedLocal,
    };

    try {
      const configPath = this.getConfigPath();
      fs.writeFileSync(configPath, JSON.stringify(this.config, null, 2), 'utf-8');
    } catch (err: any) {
      console.error('Failed to save ai-config.json:', err.message);
    }

    return this.getConfig();
  }
}

export const aiConfigService = new AIConfigService();
