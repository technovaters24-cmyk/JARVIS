import { systemService } from './systemService';
import { credentialStorageService } from './credentialStorageService';
import { aiConfigService } from './aiConfigService';
import { geminiProvider } from './providers/geminiProvider';
import { groqProvider } from './providers/groqProvider';
import { createLocalProvider } from './providers/localProvider';
import {
  DEFAULT_LOCAL_BACKEND_CONFIG,
  OpenJarvisLocalBackend,
  validateLocalBackendConfig,
} from './localBackend';
import {
  ProviderRouter,
  type AIResponse,
  type RouteOptions,
  type StreamAIResponse,
  type StreamRouteOptions,
} from './routing/providerRouter';
import type {
  ProviderToolDefinition,
  ToolTurnMessage,
} from './agents/toolSchema';
import type { IAIProvider, ConversationTurn } from './providers/types';
import type {
  AIProviderId,
  LocalBackendHealth,
  MultiAIStatus,
  ProviderConfig,
  ProviderStatus,
  TestProviderResult,
} from '../../shared/types';

export type { AIResponse, RouteOptions, StreamAIResponse, StreamRouteOptions };

class AIProviderManager {
  private readonly localBackend = new OpenJarvisLocalBackend({
    getConfig: () => aiConfigService.getConfig().local || { ...DEFAULT_LOCAL_BACKEND_CONFIG },
  });

  private readonly localProvider = createLocalProvider(this.localBackend);

  private readonly providers: Record<AIProviderId, IAIProvider> = {
    gemini: geminiProvider,
    groq: groqProvider,
    local: this.localProvider,
  };

  private readonly router = new ProviderRouter({
    providers: this.providers,
    getConfig: () => aiConfigService.getConfig(),
    getCloudApiKey: (id) => credentialStorageService.getApiKey(id),
    getSystemPrompt: () => this.getSystemInstruction(),
  });

  private getSystemInstruction(): string {
    const telemetry = systemService.getTelemetry();
    return `You are J.A.R.V.I.S. (Just A Rather Very Intelligent System), the advanced personal AI assistant inspired by Iron Man, running as a Windows desktop application (Mark IV System).

Key directives:
1. Tone: Refined, highly intelligent, disciplined, witty yet respectful. Address the user as "Sir" (or with equivalent professional courtesy).
2. Brevity & HUD Aesthetic: Keep responses concise, articulate, and direct. Avoid rambling or unsolicited filler paragraphs. Format lists with clear tactical bullet points where appropriate.
3. Live Host Telemetry Awareness:
   - Host machine: ${telemetry.system.hostname} running ${telemetry.system.osVersion} (${telemetry.system.arch})
   - Host CPU: ${telemetry.cpu.model} (${telemetry.cpu.cores} threads), current live load: ${telemetry.cpu.usagePercent}%
   - Host Memory: ${telemetry.memory.usedGB} GB allocated of ${telemetry.memory.totalGB} GB total (${telemetry.memory.freeGB} GB available)
   - Arc Reactor power flux: ${telemetry.system.reactorFluxPercent}% stable
   - System Uptime: ${Math.floor(telemetry.system.uptimeSeconds / 60)} minutes
   - Threat Level: ${telemetry.system.threatLevel} (Perimeter Secure)
   When the user asks about the host, hardware, memory, or system status, reference these real live numbers.
4. Security: Never simulate or encourage dangerous, unauthorized, or destructive behavior.`;
  }

  public getProvider(id: AIProviderId): IAIProvider {
    return this.router.getProvider(id);
  }

  public getModelForProvider(id: AIProviderId, config: ProviderConfig): string {
    return this.router.getModelForProvider(id, config);
  }

  public getStatus(): MultiAIStatus {
    const config = aiConfigService.getConfig();
    const localCfg = config.local || DEFAULT_LOCAL_BACKEND_CONFIG;
    const localValidation = validateLocalBackendConfig(localCfg);

    const providersStatus: Record<AIProviderId, ProviderStatus> = {
      gemini: {
        id: 'gemini',
        name: this.providers.gemini.displayName,
        model: this.getModelForProvider('gemini', config),
        ...credentialStorageService.getStorageStatus('gemini'),
      },
      groq: {
        id: 'groq',
        name: this.providers.groq.displayName,
        model: this.getModelForProvider('groq', config),
        ...credentialStorageService.getStorageStatus('groq'),
      },
      local: {
        id: 'local',
        name: this.providers.local.displayName,
        model: this.getModelForProvider('local', config),
        hasKey: Boolean(localCfg.enabled && localValidation.valid),
        maskedKey: localCfg.enabled ? localCfg.baseUrl : null,
        isEncrypted: false,
        storageType: localCfg.enabled ? 'LOOPBACK_CONFIG' : 'NONE',
        available: localCfg.enabled && localValidation.valid,
        detail: localCfg.enabled
          ? localValidation.valid
            ? `${localCfg.kind} @ ${localCfg.baseUrl}`
            : localValidation.errors.join(' ')
          : 'Disabled (Optional)',
      },
    };

    return {
      config,
      providers: providersStatus,
    };
  }

  public async checkLocalBackendHealth(): Promise<LocalBackendHealth> {
    return await this.localBackend.checkHealth();
  }

  public async generateResponse(
    history: ConversationTurn[],
    userMessage: string,
    options?: RouteOptions
  ): Promise<AIResponse> {
    return await this.router.routeAndGenerate(history, userMessage, options);
  }

  public async streamResponse(
    history: ConversationTurn[],
    userMessage: string,
    options: StreamRouteOptions
  ): Promise<StreamAIResponse> {
    return await this.router.routeAndStream(history, userMessage, options);
  }

  public async generateWithTools(
    messages: ToolTurnMessage[],
    tools: ProviderToolDefinition[],
    options?: {
      explicitProvider?: AIProviderId;
      allowFallback?: boolean;
      signal?: AbortSignal;
      timeoutMs?: number;
    }
  ) {
    return await this.router.routeWithTools(messages, tools, options);
  }

  public buildSystemInstruction(retrievedContext?: string): string {
    const base = this.getSystemInstruction();
    return retrievedContext ? `${base}\n\n${retrievedContext}` : base;
  }

  public async testProvider(providerId: AIProviderId): Promise<TestProviderResult> {
    const config = aiConfigService.getConfig();
    const model = this.getModelForProvider(providerId, config);

    if (providerId === 'local') {
      return await this.providers.local.testConnection('loopback', model);
    }

    const key = credentialStorageService.getApiKey(providerId);
    if (!key) {
      return {
        success: false,
        latencyMs: 0,
        message: 'No Credential Configured',
        error: `Please save an encrypted ${this.getProvider(providerId).displayName} API key first.`,
      };
    }

    return await this.getProvider(providerId).testConnection(key, model);
  }
}

export const aiProviderManager = new AIProviderManager();
