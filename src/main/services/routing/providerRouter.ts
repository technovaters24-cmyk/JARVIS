import type { AIProviderId, ProviderConfig } from '../../../shared/types';
import type { ConversationTurn, IAIProvider, ProviderExecutionResult } from '../providers/types';
import type {
  ProviderToolDefinition,
  ToolCompletionResult,
  ToolTurnMessage,
} from '../agents/toolSchema';
import { validateLocalBackendConfig } from '../localBackend/validation';

export interface AIResponse {
  success: boolean;
  content: string;
  latencyMs: number;
  provider: AIProviderId | 'offline_heuristic';
  providerName: string;
  modelUsed: string;
  failoverOccurred?: boolean;
  primaryAttempted?: AIProviderId;
  primaryError?: string;
  routingReason?: string;
  attemptedProviders?: AIProviderId[];
  subsystems?: string[];
  structuredError?: {
    code: string;
    message: string;
    provider: AIProviderId | 'offline_heuristic';
    statusCode?: number;
  };
}

export interface ProviderRouterDeps {
  providers: Record<AIProviderId, IAIProvider>;
  getConfig: () => ProviderConfig;
  getCloudApiKey: (id: 'gemini' | 'groq') => string | null;
  getSystemPrompt: () => string;
}

export interface RouteOptions {
  /** Optional explicit manual override for a single request. Prevents silent provider switching unless allowFallback is true. */
  explicitProvider?: AIProviderId;
  allowFallback?: boolean;
  /** Passive non-executable reference context retrieved from trusted local memory. */
  retrievedContext?: string;
}

export interface StreamRouteOptions extends RouteOptions {
  signal?: AbortSignal;
  onStart?: (meta: { provider: AIProviderId; providerName: string; modelUsed: string; failoverOccurred: boolean }) => void;
  onDelta: (delta: string) => void;
}

export interface StreamAIResponse extends AIResponse {
  cancelled?: boolean;
}

/**
 * Pure, testable provider selection and explicit fallback router supporting Gemini, Groq, and Local backends.
 */
export class ProviderRouter {
  private readonly deps: ProviderRouterDeps;

  constructor(deps: ProviderRouterDeps) {
    this.deps = deps;
  }

  public getProvider(id: AIProviderId): IAIProvider {
    const provider = this.deps.providers[id];
    if (!provider) {
      throw new Error(`Unknown AI provider '${id}'`);
    }
    return provider;
  }

  public getModelForProvider(id: AIProviderId, config: ProviderConfig): string {
    if (id === 'gemini') {
      return config.geminiModel || this.deps.providers.gemini.defaultModel;
    }
    if (id === 'groq') {
      return config.groqModel || this.deps.providers.groq.defaultModel;
    }
    return config.local?.model || this.deps.providers.local.defaultModel;
  }

  private getProviderCredentialOrReadiness(
    id: AIProviderId,
    config: ProviderConfig
  ): { ready: boolean; credential: string; reason?: string; code?: string } {
    if (id === 'local') {
      if (!config.local?.enabled) {
        return {
          ready: false,
          credential: '',
          code: 'LOCAL_BACKEND_DISABLED',
          reason: 'Local AI backend is disabled in configuration.',
        };
      }
      const validation = validateLocalBackendConfig(config.local);
      if (!validation.valid) {
        return {
          ready: false,
          credential: '',
          code: 'LOCAL_BACKEND_INVALID_CONFIG',
          reason: validation.errors.join(' '),
        };
      }
      return { ready: true, credential: 'loopback' };
    }

    const key = this.deps.getCloudApiKey(id);
    if (!key) {
      return {
        ready: false,
        credential: '',
        code: 'MISSING_API_KEY',
        reason: `Primary provider (${id}) has no API key configured.`,
      };
    }
    return { ready: true, credential: key };
  }

  private canFallbackToBackup(
    primaryId: AIProviderId,
    backupId: AIProviderId | 'none',
    config: ProviderConfig,
    allowFallback: boolean
  ): { allowed: boolean; blockedReason?: string } {
    if (!allowFallback || !config.autoFailover) {
      return { allowed: false, blockedReason: 'auto_failover_disabled' };
    }
    if (!backupId || backupId === 'none' || backupId === primaryId) {
      return { allowed: false, blockedReason: 'no_distinct_backup_configured' };
    }
    if (primaryId === 'local' && backupId !== 'local' && !config.allowLocalToCloudFallback) {
      return {
        allowed: false,
        blockedReason: 'local_to_cloud_fallback_blocked_for_privacy',
      };
    }
    return { allowed: true };
  }

  private isFailoverTrigger(primaryId: AIProviderId, result: ProviderExecutionResult): boolean {
    if (primaryId === 'local') {
      return !result.isAuthError;
    }
    return Boolean(
      result.isQuotaError ||
        result.isTemporaryServerError ||
        result.statusCode === 429 ||
        result.statusCode === 503 ||
        result.statusCode === 500
    );
  }

  public async routeAndGenerate(
    history: ConversationTurn[],
    userMessage: string,
    options?: RouteOptions
  ): Promise<AIResponse> {
    const startTime = performance.now();
    const config = this.deps.getConfig();
    const basePrompt = this.deps.getSystemPrompt();
    const systemPrompt = options?.retrievedContext
      ? `${basePrompt}\n\n${options.retrievedContext}`
      : basePrompt;

    const primaryId: AIProviderId = options?.explicitProvider ?? config.primaryProvider ?? 'gemini';
    const allowFallback =
      options?.explicitProvider !== undefined
        ? Boolean(options.allowFallback)
        : config.autoFailover;
    const backupId: AIProviderId | 'none' = options?.explicitProvider
      ? options.allowFallback
        ? config.backupProvider
        : 'none'
      : config.backupProvider;

    const primaryProvider = this.getProvider(primaryId);
    const primaryModel = this.getModelForProvider(primaryId, config);
    const primaryReadiness = this.getProviderCredentialOrReadiness(primaryId, config);
    const attemptedProviders: AIProviderId[] = [];

    // 1. Primary is unconfigured / disabled
    if (!primaryReadiness.ready) {
      const fallbackCheck = this.canFallbackToBackup(primaryId, backupId, config, allowFallback);
      if (fallbackCheck.allowed && backupId !== 'none') {
        const backupReadiness = this.getProviderCredentialOrReadiness(backupId, config);
        if (backupReadiness.ready) {
          const backupProvider = this.getProvider(backupId);
          const backupModel = this.getModelForProvider(backupId, config);
          attemptedProviders.push(primaryId, backupId);

          const backupResult = await backupProvider.generateResponse(
            backupReadiness.credential,
            backupModel,
            systemPrompt,
            history,
            userMessage
          );
          const latencyMs = Math.round(performance.now() - startTime);

          if (backupResult.success) {
            return {
              success: true,
              content: backupResult.content,
              latencyMs,
              provider: backupId,
              providerName: backupProvider.displayName,
              modelUsed: backupModel,
              failoverOccurred: true,
              primaryAttempted: primaryId,
              primaryError: primaryReadiness.reason,
              routingReason: 'explicit_fallback_primary_unready',
              attemptedProviders,
              subsystems: [
                'AUTOMATIC_FAILOVER_ENGAGED',
                'SECONDARY_UPLINK_ACTIVE',
                ...(backupResult.subsystems || []),
              ],
            };
          }
        }
      }

      const latencyMs = Math.round(performance.now() - startTime);
      const isPrivacyBlock = fallbackCheck.blockedReason === 'local_to_cloud_fallback_blocked_for_privacy';
      return {
        success: false,
        provider: primaryId === 'local' ? 'local' : 'offline_heuristic',
        providerName: primaryId === 'local' ? primaryProvider.displayName : 'Auxiliary Heuristics',
        modelUsed: primaryId === 'local' ? primaryModel : 'none',
        content:
          primaryId === 'local'
            ? `Sir, ${primaryProvider.displayName} is currently unavailable (${primaryReadiness.reason}).${
                isPrivacyBlock ? ' Local-to-cloud failover is disabled to preserve prompt privacy.' : ''
              }`
            : `Sir, the primary neural brain (${primaryProvider.displayName}) is disconnected. An active credential is required in Settings to engage full cognitive inference.\n\nStanding by on auxiliary heuristic protocols.`,
        latencyMs,
        routingReason: fallbackCheck.blockedReason || 'primary_unconfigured',
        attemptedProviders: [primaryId],
        subsystems: ['NEURAL_CORE_OFFLINE', 'HEURISTIC_BACKUP'],
        structuredError: {
          code: primaryReadiness.code || 'PROVIDER_UNAVAILABLE',
          message: primaryReadiness.reason || 'Primary provider unavailable.',
          provider: primaryId,
        },
      };
    }

    // 2. Execute Primary Provider
    attemptedProviders.push(primaryId);
    const primaryResult = await primaryProvider.generateResponse(
      primaryReadiness.credential,
      primaryModel,
      systemPrompt,
      history,
      userMessage
    );

    if (primaryResult.success) {
      return {
        success: true,
        content: primaryResult.content,
        latencyMs: Math.round(performance.now() - startTime),
        provider: primaryId,
        providerName: primaryProvider.displayName,
        modelUsed: primaryModel,
        failoverOccurred: false,
        routingReason: options?.explicitProvider ? 'manual_selection' : 'primary_selected',
        attemptedProviders,
        subsystems: primaryResult.subsystems,
      };
    }

    // 3. Evaluate Explicit Fallback
    const fallbackCheck = this.canFallbackToBackup(primaryId, backupId, config, allowFallback);
    if (
      fallbackCheck.allowed &&
      backupId !== 'none' &&
      this.isFailoverTrigger(primaryId, primaryResult)
    ) {
      const backupReadiness = this.getProviderCredentialOrReadiness(backupId, config);
      if (backupReadiness.ready) {
        const backupProvider = this.getProvider(backupId);
        const backupModel = this.getModelForProvider(backupId, config);
        attemptedProviders.push(backupId);

        const backupResult = await backupProvider.generateResponse(
          backupReadiness.credential,
          backupModel,
          systemPrompt,
          history,
          userMessage
        );
        const latencyMs = Math.round(performance.now() - startTime);

        if (backupResult.success) {
          return {
            success: true,
            content: backupResult.content,
            latencyMs,
            provider: backupId,
            providerName: backupProvider.displayName,
            modelUsed: backupModel,
            failoverOccurred: true,
            primaryAttempted: primaryId,
            primaryError: primaryResult.content,
            routingReason: 'explicit_fallback_after_primary_failure',
            attemptedProviders,
            subsystems: [
              'AUTOMATIC_FAILOVER_ENGAGED',
              `BACKUP_${backupId.toUpperCase()}_ENGAGED`,
              ...(backupResult.subsystems || []),
            ],
          };
        }

        return {
          success: false,
          content: `Sir, both neural uplinks experienced critical connectivity issues:\n\n• Primary (${primaryProvider.displayName}): ${primaryResult.content}\n• Secondary Backup (${backupProvider.displayName}): ${backupResult.content}\n\nBoth cognitive streams have been throttled. Standing by on auxiliary host diagnostics.`,
          latencyMs,
          provider: primaryId,
          providerName: primaryProvider.displayName,
          modelUsed: primaryModel,
          failoverOccurred: true,
          primaryAttempted: primaryId,
          primaryError: primaryResult.content,
          routingReason: 'dual_provider_failure',
          attemptedProviders,
          subsystems: ['DUAL_NEURAL_SATURATION', 'TACTICAL_ALERT'],
          structuredError: {
            code: 'DUAL_PROVIDER_FAILURE',
            message: `${primaryResult.content} | ${backupResult.content}`,
            provider: primaryId,
            statusCode: primaryResult.statusCode,
          },
        };
      }
    }

    // 4. Return Primary Error Directly (no silent fallback)
    return {
      success: false,
      content: primaryResult.content,
      latencyMs: Math.round(performance.now() - startTime),
      provider: primaryId,
      providerName: primaryProvider.displayName,
      modelUsed: primaryModel,
      failoverOccurred: false,
      routingReason: fallbackCheck.blockedReason || 'primary_failed_no_fallback',
      attemptedProviders,
      subsystems: primaryResult.subsystems || ['UPLINK_ANOMALY'],
      structuredError: {
        code: primaryResult.isQuotaError
          ? 'QUOTA_EXCEEDED'
          : primaryResult.isAuthError
          ? 'AUTH_ERROR'
          : primaryResult.isTemporaryServerError
          ? 'TRANSIENT_FAILURE'
          : 'PROVIDER_ERROR',
        message: primaryResult.content,
        provider: primaryId,
        statusCode: primaryResult.statusCode,
      },
    };
  }

  private async executeProviderStream(
    provider: IAIProvider,
    credential: string,
    model: string,
    systemPrompt: string,
    history: ConversationTurn[],
    userMessage: string,
    signal: AbortSignal | undefined,
    onDelta: (delta: string) => void
  ): Promise<{ result: ProviderExecutionResult; emittedDelta: boolean }> {
    let emittedDelta = false;
    const wrappedOnDelta = (delta: string) => {
      if (delta.length > 0) {
        emittedDelta = true;
        onDelta(delta);
      }
    };

    if (provider.streamResponse) {
      const result = await provider.streamResponse(
        credential,
        model,
        systemPrompt,
        history,
        userMessage,
        { signal, onDelta: wrappedOnDelta }
      );
      return { result, emittedDelta };
    }

    const result = await provider.generateResponse(
      credential,
      model,
      systemPrompt,
      history,
      userMessage
    );
    if (result.success && result.content && !signal?.aborted) {
      wrappedOnDelta(result.content);
    }
    return { result, emittedDelta };
  }

  public async routeAndStream(
    history: ConversationTurn[],
    userMessage: string,
    options: StreamRouteOptions
  ): Promise<StreamAIResponse> {
    const startTime = performance.now();
    const config = this.deps.getConfig();
    const basePrompt = this.deps.getSystemPrompt();
    const systemPrompt = options?.retrievedContext
      ? `${basePrompt}\n\n${options.retrievedContext}`
      : basePrompt;

    const primaryId: AIProviderId = options.explicitProvider ?? config.primaryProvider ?? 'gemini';
    const allowFallback =
      options.explicitProvider !== undefined
        ? Boolean(options.allowFallback)
        : config.autoFailover;
    const backupId: AIProviderId | 'none' = options.explicitProvider
      ? options.allowFallback
        ? config.backupProvider
        : 'none'
      : config.backupProvider;

    const primaryProvider = this.getProvider(primaryId);
    const primaryModel = this.getModelForProvider(primaryId, config);
    const primaryReadiness = this.getProviderCredentialOrReadiness(primaryId, config);
    const attemptedProviders: AIProviderId[] = [];

    if (!primaryReadiness.ready) {
      const fallbackCheck = this.canFallbackToBackup(primaryId, backupId, config, allowFallback);
      if (fallbackCheck.allowed && backupId !== 'none') {
        const backupReadiness = this.getProviderCredentialOrReadiness(backupId, config);
        if (backupReadiness.ready) {
          const backupProvider = this.getProvider(backupId);
          const backupModel = this.getModelForProvider(backupId, config);
          attemptedProviders.push(primaryId, backupId);
          options.onStart?.({
            provider: backupId,
            providerName: backupProvider.displayName,
            modelUsed: backupModel,
            failoverOccurred: true,
          });
          const { result: backupResult } = await this.executeProviderStream(
            backupProvider,
            backupReadiness.credential,
            backupModel,
            systemPrompt,
            history,
            userMessage,
            options.signal,
            options.onDelta
          );
          const latencyMs = Math.round(performance.now() - startTime);
          if (options.signal?.aborted) {
            return {
              success: false,
              cancelled: true,
              content: backupResult.content,
              latencyMs,
              provider: backupId,
              providerName: backupProvider.displayName,
              modelUsed: backupModel,
              failoverOccurred: true,
              primaryAttempted: primaryId,
              attemptedProviders,
            };
          }
          if (backupResult.success) {
            return {
              success: true,
              content: backupResult.content,
              latencyMs,
              provider: backupId,
              providerName: backupProvider.displayName,
              modelUsed: backupModel,
              failoverOccurred: true,
              primaryAttempted: primaryId,
              primaryError: primaryReadiness.reason,
              routingReason: 'explicit_fallback_primary_unready',
              attemptedProviders,
              subsystems: ['AUTOMATIC_FAILOVER_ENGAGED', ...(backupResult.subsystems || [])],
            };
          }
        }
      }

      const latencyMs = Math.round(performance.now() - startTime);
      return {
        success: false,
        provider: primaryId === 'local' ? 'local' : 'offline_heuristic',
        providerName: primaryId === 'local' ? primaryProvider.displayName : 'Auxiliary Heuristics',
        modelUsed: primaryId === 'local' ? primaryModel : 'none',
        content: `Sir, ${primaryProvider.displayName} is unavailable (${primaryReadiness.reason}).`,
        latencyMs,
        routingReason: fallbackCheck.blockedReason || 'primary_unconfigured',
        attemptedProviders: [primaryId],
        structuredError: {
          code: primaryReadiness.code || 'PROVIDER_UNAVAILABLE',
          message: primaryReadiness.reason || 'Primary provider unavailable.',
          provider: primaryId,
        },
      };
    }

    attemptedProviders.push(primaryId);
    options.onStart?.({
      provider: primaryId,
      providerName: primaryProvider.displayName,
      modelUsed: primaryModel,
      failoverOccurred: false,
    });

    const { result: primaryResult, emittedDelta } = await this.executeProviderStream(
      primaryProvider,
      primaryReadiness.credential,
      primaryModel,
      systemPrompt,
      history,
      userMessage,
      options.signal,
      options.onDelta
    );

    if (options.signal?.aborted) {
      return {
        success: false,
        cancelled: true,
        content: primaryResult.content,
        latencyMs: Math.round(performance.now() - startTime),
        provider: primaryId,
        providerName: primaryProvider.displayName,
        modelUsed: primaryModel,
        attemptedProviders,
        subsystems: ['STREAM_CANCELLED'],
      };
    }

    if (primaryResult.success) {
      return {
        success: true,
        content: primaryResult.content,
        latencyMs: Math.round(performance.now() - startTime),
        provider: primaryId,
        providerName: primaryProvider.displayName,
        modelUsed: primaryModel,
        failoverOccurred: false,
        routingReason: 'primary_stream',
        attemptedProviders,
        subsystems: primaryResult.subsystems,
      };
    }

    // Failover only if zero tokens were emitted so two providers never stitch partial outputs
    const fallbackCheck = this.canFallbackToBackup(primaryId, backupId, config, allowFallback);
    if (
      !emittedDelta &&
      fallbackCheck.allowed &&
      backupId !== 'none' &&
      this.isFailoverTrigger(primaryId, primaryResult)
    ) {
      const backupReadiness = this.getProviderCredentialOrReadiness(backupId, config);
      if (backupReadiness.ready) {
        const backupProvider = this.getProvider(backupId);
        const backupModel = this.getModelForProvider(backupId, config);
        attemptedProviders.push(backupId);
        options.onStart?.({
          provider: backupId,
          providerName: backupProvider.displayName,
          modelUsed: backupModel,
          failoverOccurred: true,
        });
        const { result: backupResult } = await this.executeProviderStream(
          backupProvider,
          backupReadiness.credential,
          backupModel,
          systemPrompt,
          history,
          userMessage,
          options.signal,
          options.onDelta
        );
        const latencyMs = Math.round(performance.now() - startTime);
        if (options.signal?.aborted) {
          return {
            success: false,
            cancelled: true,
            content: backupResult.content,
            latencyMs,
            provider: backupId,
            providerName: backupProvider.displayName,
            modelUsed: backupModel,
            failoverOccurred: true,
            primaryAttempted: primaryId,
            attemptedProviders,
          };
        }
        if (backupResult.success) {
          return {
            success: true,
            content: backupResult.content,
            latencyMs,
            provider: backupId,
            providerName: backupProvider.displayName,
            modelUsed: backupModel,
            failoverOccurred: true,
            primaryAttempted: primaryId,
            primaryError: primaryResult.content,
            routingReason: 'explicit_fallback_after_primary_failure',
            attemptedProviders,
            subsystems: ['AUTOMATIC_FAILOVER_ENGAGED', ...(backupResult.subsystems || [])],
          };
        }
      }
    }

    return {
      success: false,
      content: primaryResult.content,
      latencyMs: Math.round(performance.now() - startTime),
      provider: primaryId,
      providerName: primaryProvider.displayName,
      modelUsed: primaryModel,
      failoverOccurred: false,
      routingReason: fallbackCheck.blockedReason || 'primary_stream_failed',
      attemptedProviders,
      subsystems: primaryResult.subsystems || ['STREAM_ERROR'],
      structuredError: {
        code: primaryResult.isQuotaError ? 'QUOTA_EXCEEDED' : 'STREAM_ERROR',
        message: primaryResult.content,
        provider: primaryId,
        statusCode: primaryResult.statusCode,
      },
    };
  }

  public async routeWithTools(
    messages: ToolTurnMessage[],
    tools: ProviderToolDefinition[],
    options?: {
      explicitProvider?: AIProviderId;
      allowFallback?: boolean;
      signal?: AbortSignal;
      timeoutMs?: number;
    }
  ): Promise<
    ToolCompletionResult & {
      provider: AIProviderId | 'offline_heuristic';
      providerName: string;
      modelUsed: string;
      failoverOccurred: boolean;
      attemptedProviders: AIProviderId[];
    }
  > {
    const config = this.deps.getConfig();
    const primaryId: AIProviderId = options?.explicitProvider ?? config.primaryProvider ?? 'gemini';
    const allowFallback =
      options?.explicitProvider !== undefined
        ? Boolean(options.allowFallback)
        : config.autoFailover;
    const backupId: AIProviderId | 'none' = options?.explicitProvider
      ? options.allowFallback
        ? config.backupProvider
        : 'none'
      : config.backupProvider;

    const attemptedProviders: AIProviderId[] = [];
    const primaryProvider = this.getProvider(primaryId);
    const primaryModel = this.getModelForProvider(primaryId, config);
    const primaryReadiness = this.getProviderCredentialOrReadiness(primaryId, config);

    const runOne = async (id: AIProviderId, cred: string, model: string): Promise<ToolCompletionResult> => {
      const prov = this.getProvider(id);
      if (!prov.generateWithTools) {
        return {
          success: false,
          content: `Provider '${prov.displayName}' does not support structured tool calling.`,
          toolCalls: [],
        };
      }
      return await prov.generateWithTools(cred, model, messages, tools, {
        signal: options?.signal,
        timeoutMs: options?.timeoutMs,
      });
    };

    if (primaryReadiness.ready) {
      attemptedProviders.push(primaryId);
      const res = await runOne(primaryId, primaryReadiness.credential, primaryModel);
      if (res.success || options?.signal?.aborted) {
        return {
          ...res,
          provider: primaryId,
          providerName: primaryProvider.displayName,
          modelUsed: primaryModel,
          failoverOccurred: false,
          attemptedProviders,
        };
      }

      const fb = this.canFallbackToBackup(primaryId, backupId, config, allowFallback);
      const canTrigger =
        fb.allowed &&
        backupId !== 'none' &&
        (primaryId === 'local'
          ? !res.isAuthError
          : Boolean(res.isQuotaError || res.isTemporaryServerError || res.statusCode === 429 || res.statusCode === 500 || res.statusCode === 503));

      if (canTrigger) {
        const backupReadiness = this.getProviderCredentialOrReadiness(backupId, config);
        if (backupReadiness.ready) {
          const backupProvider = this.getProvider(backupId);
          const backupModel = this.getModelForProvider(backupId, config);
          attemptedProviders.push(backupId);
          const fbRes = await runOne(backupId, backupReadiness.credential, backupModel);
          return {
            ...fbRes,
            provider: backupId,
            providerName: backupProvider.displayName,
            modelUsed: backupModel,
            failoverOccurred: true,
            attemptedProviders,
          };
        }
      }

      return {
        ...res,
        provider: primaryId,
        providerName: primaryProvider.displayName,
        modelUsed: primaryModel,
        failoverOccurred: false,
        attemptedProviders,
      };
    }

    // Primary not ready -> try explicit fallback if permitted
    const fb = this.canFallbackToBackup(primaryId, backupId, config, allowFallback);
    if (fb.allowed && backupId !== 'none') {
      const backupReadiness = this.getProviderCredentialOrReadiness(backupId, config);
      if (backupReadiness.ready) {
        const backupProvider = this.getProvider(backupId);
        const backupModel = this.getModelForProvider(backupId, config);
        attemptedProviders.push(primaryId, backupId);
        const fbRes = await runOne(backupId, backupReadiness.credential, backupModel);
        return {
          ...fbRes,
          provider: backupId,
          providerName: backupProvider.displayName,
          modelUsed: backupModel,
          failoverOccurred: true,
          attemptedProviders,
        };
      }
    }

    return {
      success: false,
      content: `Sir, ${primaryProvider.displayName} is unavailable (${primaryReadiness.reason}).`,
      toolCalls: [],
      provider: primaryId === 'local' ? 'local' : 'offline_heuristic',
      providerName: primaryId === 'local' ? primaryProvider.displayName : 'Auxiliary Heuristics',
      modelUsed: primaryId === 'local' ? primaryModel : 'none',
      failoverOccurred: false,
      attemptedProviders: [primaryId],
    };
  }
}
