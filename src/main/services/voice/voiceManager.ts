import { app } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { aiConfigService } from '../aiConfigService';
import { credentialStorageService } from '../credentialStorageService';
import { validateLocalBackendConfig } from '../localBackend/validation';
import {
  DEFAULT_VOICE_CONFIG,
  type TranscribeRequest,
  type TranscribeResult,
  type VoiceConfig,
  type VoiceSubsystemStatus,
} from './types';
import { VoiceSttService } from './sttService';
import { HonestLocalWakeWordAdapter } from './wakeWordService';

class VoiceManagerService {
  private config: VoiceConfig = { ...DEFAULT_VOICE_CONFIG };
  private loaded = false;

  private readonly sttService = new VoiceSttService({
    getGroqApiKey: () => credentialStorageService.getApiKey('groq'),
    getLocalConfig: () => aiConfigService.getConfig().local,
  });

  private readonly wakeWordAdapter = new HonestLocalWakeWordAdapter();

  private getConfigPath(): string {
    let dir = '';
    try {
      dir = app.getPath('userData');
    } catch {
      // fallback
    }
    if (!dir) {
      dir = path.join(process.env.APPDATA || '', 'jarvis-desktop');
    }
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return path.join(dir, 'voice-config.json');
  }

  public getConfig(): VoiceConfig {
    if (!this.loaded) {
      try {
        const p = this.getConfigPath();
        if (fs.existsSync(p)) {
          const parsed = JSON.parse(fs.readFileSync(p, 'utf-8'));
          this.config = { ...DEFAULT_VOICE_CONFIG, ...parsed };
        }
      } catch {
        // use defaults
      }
      this.loaded = true;
    }
    return { ...this.config };
  }

  public updateConfig(partial: Partial<VoiceConfig>): VoiceConfig {
    const current = this.getConfig();
    const next: VoiceConfig = {
      ...current,
      ...partial,
      speechSpeed: Math.max(0.75, Math.min(1.5, Number(partial.speechSpeed ?? current.speechSpeed) || 1.0)),
      volume: Math.max(0.0, Math.min(1.0, Number(partial.volume ?? current.volume) || 0.9)),
    };
    this.config = next;
    try {
      fs.writeFileSync(this.getConfigPath(), JSON.stringify(next, null, 2), 'utf-8');
    } catch (err: any) {
      console.error('Failed to persist voice-config.json:', err?.message);
    }
    return { ...next };
  }

  public getStatus(): VoiceSubsystemStatus {
    const cfg = this.getConfig();
    const stt = this.sttService.getAvailability(cfg.sttProvider);
    const localCfg = aiConfigService.getConfig().local;
    const localSidecarReady = Boolean(
      localCfg?.enabled &&
        localCfg.kind === 'openjarvis_sidecar' &&
        validateLocalBackendConfig(localCfg).valid
    );

    return {
      config: cfg,
      sttAvailable: stt.available,
      sttDetail: stt.detail,
      ttsAvailable: true,
      ttsDetail: localSidecarReady
        ? 'Web Speech API + optional OpenJarvis Kokoro sidecar available.'
        : 'Windows/Chromium SpeechSynthesis active (British en-GB voice used if installed, else honest en-US fallback).',
      wakeWord: this.wakeWordAdapter.getStatus(),
    };
  }

  public async transcribe(req: TranscribeRequest): Promise<TranscribeResult> {
    const cfg = this.getConfig();
    return await this.sttService.transcribe(cfg.sttProvider, req);
  }
}

export const voiceManagerService = new VoiceManagerService();
