import React, { useState, useEffect } from 'react';
import {
  Settings,
  Volume2,
  Monitor,
  Shield,
  Info,
  Check,
  Key,
  Sparkles,
  RefreshCw,
  Trash2,
  ShieldCheck,
  Activity,
  ArrowRightLeft,
  Zap,
  Server,
  Mic,
  Database,
  Cpu,
} from 'lucide-react';
import { soundFx } from '../common/AudioSynthesizer';
import { inspectBrowserTtsVoices, speakWithPersonality } from '../../services/voiceRuntime';
import type {
  MultiAIStatus,
  AIProviderId,
  CloudProviderId,
  LocalBackendHealth,
  LocalBackendKind,
  ProviderConfig,
  TestProviderResult,
  VoiceStatusDTO,
  VoicePersonalityMode,
  SttProviderKind,
  MemoryStatusDTO,
  MemoryFactDTO,
  QuarantinedRecordDTO,
  AutomationStatusDTO,
  BackgroundAgentStatusDTO,
} from '@shared/types';

interface SettingsViewProps {
  scanlinesEnabled: boolean;
  onToggleScanlines: (enabled: boolean) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  scanlinesEnabled,
  onToggleScanlines,
}) => {
  const [soundEnabled, setSoundEnabled] = useState(!soundFx.getMuted());
  const [appInfo, setAppInfo] = useState({
    name: 'J.A.R.V.I.S. Desktop',
    version: '1.0.0',
    electronVersion: 'v35.x',
  });

  const [aiStatus, setAiStatus] = useState<MultiAIStatus>({
    config: {
      primaryProvider: 'gemini',
      backupProvider: 'groq',
      autoFailover: true,
      allowLocalToCloudFallback: false,
      geminiModel: 'gemini-3.8-flash',
      groqModel: 'llama-3.3-70b-versatile',
      local: {
        enabled: false,
        kind: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        model: 'qwen3.5:2b',
        timeoutMs: 20000,
      },
    },
    providers: {
      gemini: {
        id: 'gemini',
        name: 'Google Gemini',
        model: 'gemini-3.8-flash',
        hasKey: false,
        maskedKey: null,
        isEncrypted: false,
        storageType: 'NONE',
      },
      groq: {
        id: 'groq',
        name: 'Groq Cloud',
        model: 'llama-3.3-70b-versatile',
        hasKey: false,
        maskedKey: null,
        isEncrypted: false,
        storageType: 'NONE',
      },
      local: {
        id: 'local',
        name: 'Local AI (OpenJarvis / Ollama)',
        model: 'qwen3.5:2b',
        hasKey: false,
        maskedKey: null,
        isEncrypted: false,
        storageType: 'NONE',
        available: false,
        detail: 'Disabled (Optional)',
      },
    },
  });

  const [inputKeys, setInputKeys] = useState<Record<CloudProviderId, string>>({
    gemini: '',
    groq: '',
  });

  const [saveStatuses, setSaveStatuses] = useState<
    Record<CloudProviderId, 'idle' | 'saving' | 'saved' | 'error'>
  >({
    gemini: 'idle',
    groq: 'idle',
  });

  const [errorMessages, setErrorMessages] = useState<Record<CloudProviderId, string | null>>({
    gemini: null,
    groq: null,
  });

  const [purgeStatuses, setPurgeStatuses] = useState<Record<CloudProviderId, string | null>>({
    gemini: null,
    groq: null,
  });

  const [testResults, setTestResults] = useState<
    Record<AIProviderId, { testing: boolean; result?: TestProviderResult }>
  >({
    gemini: { testing: false },
    groq: { testing: false },
    local: { testing: false },
  });

  const [localUrlInput, setLocalUrlInput] = useState('http://127.0.0.1:11434');
  const [localModelInput, setLocalModelInput] = useState('qwen3.5:2b');
  const [localKindInput, setLocalKindInput] = useState<LocalBackendKind>('ollama');
  const [localConfigError, setLocalConfigError] = useState<string | null>(null);
  const [localHealthResult, setLocalHealthResult] = useState<{
    checking: boolean;
    health?: LocalBackendHealth;
  }>({ checking: false });

  // Mission 06: Voice, Memory, and Automation State
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatusDTO | null>(null);
  const [memoryStatus, setMemoryStatus] = useState<MemoryStatusDTO | null>(null);
  const [memoryFacts, setMemoryFacts] = useState<MemoryFactDTO[]>([]);
  const [quarantinedRecords, setQuarantinedRecords] = useState<QuarantinedRecordDTO[]>([]);
  const [newFactInput, setNewFactInput] = useState('');
  const [memoryNotice, setMemoryNotice] = useState<string | null>(null);
  const [automationStatus, setAutomationStatus] = useState<AutomationStatusDTO | null>(null);
  const [automationNotice, setAutomationNotice] = useState<string | null>(null);
  const [bgAgentStatus, setBgAgentStatus] = useState<BackgroundAgentStatusDTO | null>(null);
  const [cloudEndpointInput, setCloudEndpointInput] = useState('');
  const [bgAgentNotice, setBgAgentNotice] = useState<string | null>(null);

  const fetchAIStatus = async () => {
    try {
      if (window.jarvisAPI?.getAIStatus) {
        const status = await window.jarvisAPI.getAIStatus();
        if (status && status.providers && status.config) {
          setAiStatus(status);
          if (status.config.local) {
            setLocalUrlInput(status.config.local.baseUrl);
            setLocalModelInput(status.config.local.model);
            setLocalKindInput(status.config.local.kind);
          }
        }
      }
    } catch (err) {
      console.error('Failed to query AI status:', err);
    }
  };

  const fetchMission06Statuses = async () => {
    try {
      if (window.jarvisAPI?.getVoiceStatus) {
        setVoiceStatus(await window.jarvisAPI.getVoiceStatus());
      }
      if (window.jarvisAPI?.getMemoryStatus) {
        setMemoryStatus(await window.jarvisAPI.getMemoryStatus());
      }
      if (window.jarvisAPI?.listMemoryFacts) {
        setMemoryFacts(await window.jarvisAPI.listMemoryFacts());
      }
      if (window.jarvisAPI?.listQuarantinedMemory) {
        setQuarantinedRecords(await window.jarvisAPI.listQuarantinedMemory());
      }
      if (window.jarvisAPI?.getAutomationStatus) {
        setAutomationStatus(await window.jarvisAPI.getAutomationStatus());
      }
      if (window.jarvisAPI?.getBackgroundAgentStatus) {
        const bg = await window.jarvisAPI.getBackgroundAgentStatus();
        setBgAgentStatus(bg);
        setCloudEndpointInput(bg.config.cloudEndpointUrl || '');
      }
    } catch {
      // ignore initial load errors
    }
  };

  useEffect(() => {
    if (window.jarvisAPI?.getAppInfo) {
      window.jarvisAPI.getAppInfo().then(setAppInfo).catch(() => {});
    }
    fetchAIStatus();
    fetchMission06Statuses();
  }, []);

  const handleToggleSound = () => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    soundFx.setMuted(!next);
    if (next) soundFx.playClick();
  };

  const handleToggleScan = () => {
    soundFx.playClick();
    onToggleScanlines(!scanlinesEnabled);
  };

  const handleUpdateConfig = async (partial: Partial<ProviderConfig>) => {
    soundFx.playClick();
    setLocalConfigError(null);
    try {
      if (window.jarvisAPI?.setAIConfig) {
        const updated = await window.jarvisAPI.setAIConfig(partial);
        setAiStatus((prev) => ({
          ...prev,
          config: updated,
        }));
      }
    } catch (err: any) {
      const msg = err?.message || 'Failed to update AI config.';
      setLocalConfigError(msg);
      console.error('Failed to update AI config:', err);
    }
  };

  const handleSaveLocalConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    const currentLocal = aiStatus.config.local || {
      enabled: false,
      kind: 'ollama' as LocalBackendKind,
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen3.5:2b',
      timeoutMs: 20000,
    };
    await handleUpdateConfig({
      local: {
        ...currentLocal,
        kind: localKindInput,
        baseUrl: localUrlInput.trim(),
        model: localModelInput.trim(),
      },
    });
    await fetchAIStatus();
  };

  const handleCheckLocalHealth = async () => {
    soundFx.playClick();
    setLocalHealthResult({ checking: true });
    try {
      if (!window.jarvisAPI?.checkLocalBackendHealth) {
        throw new Error('checkLocalBackendHealth IPC channel not available.');
      }
      const health = await window.jarvisAPI.checkLocalBackendHealth();
      setLocalHealthResult({ checking: false, health });
    } catch (err: any) {
      setLocalHealthResult({
        checking: false,
        health: {
          available: false,
          kind: localKindInput,
          baseUrl: localUrlInput,
          latencyMs: 0,
          models: [],
          activeModel: localModelInput,
          checkedAt: new Date().toISOString(),
          errorCode: 'IPC_ERROR',
          error: err?.message || 'Health probe failed',
        },
      });
    }
  };

  const handleSaveKey = async (provider: CloudProviderId, e: React.FormEvent) => {
    e.preventDefault();
    const cleanKey = inputKeys[provider].trim();
    if (!cleanKey || saveStatuses[provider] === 'saving') return;

    setSaveStatuses((prev) => ({ ...prev, [provider]: 'saving' }));
    setErrorMessages((prev) => ({ ...prev, [provider]: null }));
    soundFx.playClick();

    try {
      if (!window.jarvisAPI?.setApiKey) {
        throw new Error('IPC Bridge unavailable.');
      }

      const result = await window.jarvisAPI.setApiKey(provider, cleanKey);
      if (result && result.success) {
        setSaveStatuses((prev) => ({ ...prev, [provider]: 'saved' }));
        soundFx.playMessageChime();
        setInputKeys((prev) => ({ ...prev, [provider]: '' }));
        await fetchAIStatus();
        setTimeout(() => {
          setSaveStatuses((prev) => ({ ...prev, [provider]: 'idle' }));
        }, 3000);
      } else {
        setSaveStatuses((prev) => ({ ...prev, [provider]: 'error' }));
        setErrorMessages((prev) => ({
          ...prev,
          [provider]: result?.error || 'Failed to encrypt credential with Windows DPAPI.',
        }));
      }
    } catch (err: any) {
      setSaveStatuses((prev) => ({ ...prev, [provider]: 'error' }));
      setErrorMessages((prev) => ({
        ...prev,
        [provider]: err?.message || 'Error communicating with Electron main process.',
      }));
    } finally {
      setTimeout(() => {
        setSaveStatuses((prev) => (prev[provider] === 'error' ? { ...prev, [provider]: 'idle' } : prev));
      }, 4000);
    }
  };

  const handlePurgeKey = async (provider: CloudProviderId) => {
    soundFx.playClick();
    try {
      if (window.jarvisAPI?.deleteApiKey) {
        const ok = await window.jarvisAPI.deleteApiKey(provider);
        if (ok) {
          setPurgeStatuses((prev) => ({ ...prev, [provider]: 'CREDENTIAL PURGED' }));
          await fetchAIStatus();
          setTimeout(() => {
            setPurgeStatuses((prev) => ({ ...prev, [provider]: null }));
          }, 3000);
        }
      }
    } catch {
      setPurgeStatuses((prev) => ({ ...prev, [provider]: 'PURGE FAILED' }));
      setTimeout(() => {
        setPurgeStatuses((prev) => ({ ...prev, [provider]: null }));
      }, 3000);
    }
  };

  const handleTestConnection = async (provider: AIProviderId) => {
    soundFx.playClick();
    setTestResults((prev) => ({
      ...prev,
      [provider]: { testing: true },
    }));

    try {
      if (!window.jarvisAPI?.testProvider) {
        throw new Error('testProvider IPC channel not available.');
      }
      const res = await window.jarvisAPI.testProvider(provider);
      setTestResults((prev) => ({
        ...prev,
        [provider]: { testing: false, result: res },
      }));
      if (res.success) {
        soundFx.playMessageChime();
      }
    } catch (err: any) {
      setTestResults((prev) => ({
        ...prev,
        [provider]: {
          testing: false,
          result: {
            success: false,
            latencyMs: 0,
            message: 'Probe Error',
            error: err?.message || 'Diagnostic failed',
          },
        },
      }));
    }
  };

  const gemini = aiStatus.providers.gemini;
  const groq = aiStatus.providers.groq;
  const config = aiStatus.config;

  return (
    <div
      style={{
        flex: 1,
        height: '100%',
        overflowY: 'auto',
        padding: '24px 32px',
        display: 'flex',
        flexDirection: 'column',
        gap: '18px',
        backgroundColor: 'rgba(3, 7, 13, 0.5)',
      }}
    >
      {/* Header */}
      <div
        className="hud-panel hud-corner-cut-sm"
        style={{
          padding: '18px 22px',
          border: '1px solid rgba(0, 243, 255, 0.25)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Settings size={20} color="#00f3ff" />
            <h2
              style={{
                fontFamily: 'var(--font-orbitron)',
                fontSize: '18px',
                fontWeight: 800,
                color: '#e6f9ff',
                letterSpacing: '1.5px',
              }}
            >
              SYSTEM CONFIGURATION & PREFERENCES
            </h2>
          </div>
          <p
            style={{
              fontFamily: 'var(--font-rajdhani)',
              fontSize: '14px',
              color: '#6aa3bd',
              marginTop: '4px',
            }}
          >
            Manage Multi-AI Neural Uplinks, automatic failover orchestration, and Windows DPAPI credential vaults.
          </p>
        </div>
      </div>

      {/* Main Multi-AI Neural Deck */}
      <div
        className="hud-panel hud-corner-cut-sm"
        style={{
          padding: '20px',
          backgroundColor: 'rgba(6, 14, 25, 0.85)',
          border: '1px solid rgba(0, 243, 255, 0.3)',
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
          boxShadow: '0 0 16px rgba(0, 243, 255, 0.08)',
        }}
      >
        {/* Deck Header & Failover Master Controls */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div
              style={{
                padding: '8px',
                borderRadius: '4px',
                backgroundColor: 'rgba(0, 243, 255, 0.1)',
                border: '1px solid rgba(0, 243, 255, 0.3)',
              }}
            >
              <Zap size={18} color="#00f3ff" />
            </div>
            <div>
              <h4 style={{ fontFamily: 'var(--font-orbitron)', fontSize: '14px', color: '#e6f9ff', letterSpacing: '1px' }}>
                MULTI-AI NEURAL ARCHITECTURE
              </h4>
              <p style={{ fontFamily: 'var(--font-rajdhani)', fontSize: '13px', color: '#7ba9c2', marginTop: '2px' }}>
                Primary cognition core with automatic secondary failover on HTTP 429 quota exhaustion or server spikes.
              </p>
            </div>
          </div>

          {/* Master Routing Configuration Controls */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            {/* Primary Selector */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#6ba4c4' }}>PRIMARY:</span>
              <select
                value={config.primaryProvider}
                onChange={(e) => handleUpdateConfig({ primaryProvider: e.target.value as AIProviderId })}
                style={{
                  background: 'rgba(3, 8, 16, 0.9)',
                  border: '1px solid rgba(0, 243, 255, 0.3)',
                  color: '#00f3ff',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '11px',
                  padding: '4px 8px',
                  borderRadius: '3px',
                  outline: 'none',
                  cursor: 'pointer',
                }}
              >
                <option value="gemini">Google Gemini</option>
                <option value="groq">Groq Cloud</option>
                <option value="local">Local AI (OpenJarvis / Ollama)</option>
              </select>
            </div>

            {/* Backup Selector */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#6ba4c4' }}>BACKUP:</span>
              <select
                value={config.backupProvider}
                onChange={(e) => handleUpdateConfig({ backupProvider: e.target.value as AIProviderId | 'none' })}
                style={{
                  background: 'rgba(3, 8, 16, 0.9)',
                  border: '1px solid rgba(0, 243, 255, 0.3)',
                  color: '#00f3ff',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '11px',
                  padding: '4px 8px',
                  borderRadius: '3px',
                  outline: 'none',
                  cursor: 'pointer',
                }}
              >
                <option value="groq">Groq Cloud</option>
                <option value="gemini">Google Gemini</option>
                <option value="local">Local AI (OpenJarvis / Ollama)</option>
                <option value="none">None (Disabled)</option>
              </select>
            </div>

            {/* Auto-Failover Toggle */}
            <button
              onClick={() => handleUpdateConfig({ autoFailover: !config.autoFailover })}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '5px',
                padding: '4px 10px',
                borderRadius: '3px',
                backgroundColor: config.autoFailover ? 'rgba(0, 255, 170, 0.15)' : 'rgba(255, 42, 75, 0.15)',
                border: config.autoFailover ? '1px solid #00ffaa' : '1px solid #ff2a4b',
                color: config.autoFailover ? '#00ffaa' : '#ff2a4b',
                fontFamily: 'var(--font-mono)',
                fontSize: '10px',
                fontWeight: 700,
                cursor: 'pointer',
                letterSpacing: '1px',
              }}
            >
              <ArrowRightLeft size={12} />
              <span>AUTO-FAILOVER: {config.autoFailover ? 'ENABLED' : 'DISABLED'}</span>
            </button>
          </div>
        </div>

        {/* Dual Provider Grid */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
          {/* 1. GOOGLE GEMINI CARD */}
          <div
            className="hud-panel hud-corner-cut-sm"
            style={{
              padding: '16px',
              backgroundColor: 'rgba(3, 8, 16, 0.7)',
              border:
                config.primaryProvider === 'gemini'
                  ? '1px solid rgba(0, 243, 255, 0.4)'
                  : '1px solid rgba(0, 243, 255, 0.15)',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
          >
            {/* Top Row: Provider identity, Role tag & Connection Badge */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Sparkles size={16} color={gemini.hasKey ? '#00ffaa' : '#ffaa00'} />
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span style={{ fontFamily: 'var(--font-orbitron)', fontSize: '12px', fontWeight: 700, color: '#e6f9ff' }}>
                      GOOGLE GEMINI
                    </span>
                    <span
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: '9px',
                        padding: '1px 5px',
                        borderRadius: '2px',
                        backgroundColor: config.primaryProvider === 'gemini' ? 'rgba(0, 243, 255, 0.15)' : 'rgba(120, 150, 170, 0.15)',
                        color: config.primaryProvider === 'gemini' ? '#00f3ff' : '#88b0c4',
                        border: config.primaryProvider === 'gemini' ? '1px solid #00f3ff' : '1px solid #507085',
                      }}
                    >
                      {config.primaryProvider === 'gemini' ? 'PRIMARY' : config.backupProvider === 'gemini' ? 'BACKUP' : 'STANDBY'}
                    </span>
                  </div>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: '11px', color: '#689bb3' }}>
                    Model: {gemini.model}
                  </span>
                </div>
              </div>

              {/* Status Badge */}
              <span
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: '9px',
                  padding: '3px 6px',
                  borderRadius: '3px',
                  backgroundColor: gemini.hasKey ? 'rgba(0, 255, 170, 0.12)' : 'rgba(255, 170, 0, 0.12)',
                  border: gemini.hasKey ? '1px solid #00ffaa' : '1px solid #ffaa00',
                  color: gemini.hasKey ? '#00ffaa' : '#ffaa00',
                  fontWeight: 700,
                  letterSpacing: '0.8px',
                }}
              >
                {gemini.hasKey ? 'CONNECTED' : 'KEY REQUIRED'}
              </span>
            </div>

            {/* Credential Status Row */}
            <div
              style={{
                padding: '8px 10px',
                backgroundColor: 'rgba(2, 5, 10, 0.6)',
                border: '1px solid rgba(0, 243, 255, 0.1)',
                borderRadius: '3px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontFamily: 'var(--font-mono)',
                fontSize: '10px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Key size={12} color="#00f3ff" />
                <span style={{ color: '#689bb3' }}>VAULT:</span>
                <span style={{ color: gemini.hasKey ? '#00ffaa' : '#ffaa00' }}>
                  {gemini.maskedKey ? `MASKED (${gemini.maskedKey})` : 'UNCONFIGURED'}
                </span>
              </div>

              {gemini.hasKey && (
                <button
                  type="button"
                  onClick={() => handlePurgeKey('gemini')}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#ff2a4b',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: '9px',
                    fontFamily: 'var(--font-mono)',
                  }}
                >
                  <Trash2 size={11} />
                  <span>{purgeStatuses.gemini || 'PURGE'}</span>
                </button>
              )}
            </div>

            {/* Key Input Form */}
            <form onSubmit={(e) => handleSaveKey('gemini', e)} style={{ display: 'flex', gap: '8px' }}>
              <input
                type="password"
                value={inputKeys.gemini}
                onChange={(e) => setInputKeys((prev) => ({ ...prev, gemini: e.target.value }))}
                disabled={saveStatuses.gemini === 'saving'}
                placeholder="Paste Gemini API Key (AIzaSy...)"
                style={{
                  flex: 1,
                  background: 'rgba(2, 5, 10, 0.8)',
                  border: errorMessages.gemini ? '1px solid #ff2a4b' : '1px solid rgba(0, 243, 255, 0.25)',
                  padding: '6px 10px',
                  borderRadius: '3px',
                  color: '#ffffff',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '11px',
                  outline: 'none',
                }}
              />
              <button
                type="submit"
                disabled={!inputKeys.gemini.trim() || saveStatuses.gemini === 'saving'}
                style={{
                  padding: '6px 12px',
                  borderRadius: '3px',
                  backgroundColor:
                    saveStatuses.gemini === 'saved'
                      ? 'rgba(0, 255, 170, 0.2)'
                      : saveStatuses.gemini === 'error'
                      ? 'rgba(255, 42, 75, 0.2)'
                      : inputKeys.gemini.trim()
                      ? 'rgba(0, 243, 255, 0.2)'
                      : 'rgba(0, 243, 255, 0.05)',
                  border:
                    saveStatuses.gemini === 'saved'
                      ? '1px solid #00ffaa'
                      : saveStatuses.gemini === 'error'
                      ? '1px solid #ff2a4b'
                      : inputKeys.gemini.trim()
                      ? '1px solid #00f3ff'
                      : '1px solid rgba(0, 243, 255, 0.15)',
                  color:
                    saveStatuses.gemini === 'saved'
                      ? '#00ffaa'
                      : saveStatuses.gemini === 'error'
                      ? '#ff2a4b'
                      : inputKeys.gemini.trim()
                      ? '#e6f9ff'
                      : '#496f82',
                  fontFamily: 'var(--font-orbitron)',
                  fontSize: '10px',
                  fontWeight: 700,
                  cursor: inputKeys.gemini.trim() && saveStatuses.gemini !== 'saving' ? 'pointer' : 'default',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                }}
              >
                {saveStatuses.gemini === 'saving' && <RefreshCw size={11} className="animate-spin-slow" />}
                {saveStatuses.gemini === 'saved' && <Check size={11} color="#00ffaa" />}
                <span>
                  {saveStatuses.gemini === 'saved'
                    ? 'ENCRYPTED'
                    : saveStatuses.gemini === 'saving'
                    ? 'ENCRYPTING...'
                    : 'ENCRYPT & SAVE'}
                </span>
              </button>
            </form>

            {/* Error Message if any */}
            {errorMessages.gemini && (
              <div style={{ color: '#ff6b82', fontFamily: 'var(--font-mono)', fontSize: '10px' }}>
                {errorMessages.gemini}
              </div>
            )}

            {/* Test Uplink Action */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 'auto', paddingTop: '4px' }}>
              <button
                type="button"
                onClick={() => handleTestConnection('gemini')}
                disabled={!gemini.hasKey || testResults.gemini.testing}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '4px 10px',
                  borderRadius: '3px',
                  backgroundColor: gemini.hasKey ? 'rgba(0, 243, 255, 0.1)' : 'rgba(50, 70, 85, 0.1)',
                  border: gemini.hasKey ? '1px solid rgba(0, 243, 255, 0.3)' : '1px solid rgba(50, 70, 85, 0.3)',
                  color: gemini.hasKey ? '#00f3ff' : '#4f6f80',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '10px',
                  cursor: gemini.hasKey && !testResults.gemini.testing ? 'pointer' : 'default',
                }}
              >
                {testResults.gemini.testing ? (
                  <RefreshCw size={11} className="animate-spin-slow" />
                ) : (
                  <Activity size={11} />
                )}
                <span>{testResults.gemini.testing ? 'PROBING...' : 'TEST UPLINK'}</span>
              </button>

              {testResults.gemini.result && (
                <span
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: '10px',
                    color: testResults.gemini.result.success ? '#00ffaa' : '#ffaa00',
                  }}
                >
                  {testResults.gemini.result.message}
                </span>
              )}
            </div>
          </div>

          {/* 2. GROQ CLOUD CARD */}
          <div
            className="hud-panel hud-corner-cut-sm"
            style={{
              padding: '16px',
              backgroundColor: 'rgba(3, 8, 16, 0.7)',
              border:
                config.primaryProvider === 'groq'
                  ? '1px solid rgba(0, 243, 255, 0.4)'
                  : '1px solid rgba(0, 243, 255, 0.15)',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
          >
            {/* Top Row: Provider identity, Role tag & Connection Badge */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Zap size={16} color={groq.hasKey ? '#00ffaa' : '#ffaa00'} />
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span style={{ fontFamily: 'var(--font-orbitron)', fontSize: '12px', fontWeight: 700, color: '#e6f9ff' }}>
                      GROQ CLOUD
                    </span>
                    <span
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: '9px',
                        padding: '1px 5px',
                        borderRadius: '2px',
                        backgroundColor: config.primaryProvider === 'groq' ? 'rgba(0, 243, 255, 0.15)' : 'rgba(120, 150, 170, 0.15)',
                        color: config.primaryProvider === 'groq' ? '#00f3ff' : '#88b0c4',
                        border: config.primaryProvider === 'groq' ? '1px solid #00f3ff' : '1px solid #507085',
                      }}
                    >
                      {config.primaryProvider === 'groq' ? 'PRIMARY' : config.backupProvider === 'groq' ? 'BACKUP' : 'STANDBY'}
                    </span>
                  </div>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: '11px', color: '#689bb3' }}>
                    Model: {groq.model}
                  </span>
                </div>
              </div>

              {/* Status Badge */}
              <span
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: '9px',
                  padding: '3px 6px',
                  borderRadius: '3px',
                  backgroundColor: groq.hasKey ? 'rgba(0, 255, 170, 0.12)' : 'rgba(255, 170, 0, 0.12)',
                  border: groq.hasKey ? '1px solid #00ffaa' : '1px solid #ffaa00',
                  color: groq.hasKey ? '#00ffaa' : '#ffaa00',
                  fontWeight: 700,
                  letterSpacing: '0.8px',
                }}
              >
                {groq.hasKey ? 'CONNECTED' : 'KEY REQUIRED'}
              </span>
            </div>

            {/* Credential Status Row */}
            <div
              style={{
                padding: '8px 10px',
                backgroundColor: 'rgba(2, 5, 10, 0.6)',
                border: '1px solid rgba(0, 243, 255, 0.1)',
                borderRadius: '3px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontFamily: 'var(--font-mono)',
                fontSize: '10px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Key size={12} color="#00f3ff" />
                <span style={{ color: '#689bb3' }}>VAULT:</span>
                <span style={{ color: groq.hasKey ? '#00ffaa' : '#ffaa00' }}>
                  {groq.maskedKey ? `MASKED (${groq.maskedKey})` : 'UNCONFIGURED'}
                </span>
              </div>

              {groq.hasKey && (
                <button
                  type="button"
                  onClick={() => handlePurgeKey('groq')}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#ff2a4b',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: '9px',
                    fontFamily: 'var(--font-mono)',
                  }}
                >
                  <Trash2 size={11} />
                  <span>{purgeStatuses.groq || 'PURGE'}</span>
                </button>
              )}
            </div>

            {/* Key Input Form */}
            <form onSubmit={(e) => handleSaveKey('groq', e)} style={{ display: 'flex', gap: '8px' }}>
              <input
                type="password"
                value={inputKeys.groq}
                onChange={(e) => setInputKeys((prev) => ({ ...prev, groq: e.target.value }))}
                disabled={saveStatuses.groq === 'saving'}
                placeholder="Paste Groq API Key (gsk_...)"
                style={{
                  flex: 1,
                  background: 'rgba(2, 5, 10, 0.8)',
                  border: errorMessages.groq ? '1px solid #ff2a4b' : '1px solid rgba(0, 243, 255, 0.25)',
                  padding: '6px 10px',
                  borderRadius: '3px',
                  color: '#ffffff',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '11px',
                  outline: 'none',
                }}
              />
              <button
                type="submit"
                disabled={!inputKeys.groq.trim() || saveStatuses.groq === 'saving'}
                style={{
                  padding: '6px 12px',
                  borderRadius: '3px',
                  backgroundColor:
                    saveStatuses.groq === 'saved'
                      ? 'rgba(0, 255, 170, 0.2)'
                      : saveStatuses.groq === 'error'
                      ? 'rgba(255, 42, 75, 0.2)'
                      : inputKeys.groq.trim()
                      ? 'rgba(0, 243, 255, 0.2)'
                      : 'rgba(0, 243, 255, 0.05)',
                  border:
                    saveStatuses.groq === 'saved'
                      ? '1px solid #00ffaa'
                      : saveStatuses.groq === 'error'
                      ? '1px solid #ff2a4b'
                      : inputKeys.groq.trim()
                      ? '1px solid #00f3ff'
                      : '1px solid rgba(0, 243, 255, 0.15)',
                  color:
                    saveStatuses.groq === 'saved'
                      ? '#00ffaa'
                      : saveStatuses.groq === 'error'
                      ? '#ff2a4b'
                      : inputKeys.groq.trim()
                      ? '#e6f9ff'
                      : '#496f82',
                  fontFamily: 'var(--font-orbitron)',
                  fontSize: '10px',
                  fontWeight: 700,
                  cursor: inputKeys.groq.trim() && saveStatuses.groq !== 'saving' ? 'pointer' : 'default',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                }}
              >
                {saveStatuses.groq === 'saving' && <RefreshCw size={11} className="animate-spin-slow" />}
                {saveStatuses.groq === 'saved' && <Check size={11} color="#00ffaa" />}
                <span>
                  {saveStatuses.groq === 'saved'
                    ? 'ENCRYPTED'
                    : saveStatuses.groq === 'saving'
                    ? 'ENCRYPTING...'
                    : 'ENCRYPT & SAVE'}
                </span>
              </button>
            </form>

            {/* Error Message if any */}
            {errorMessages.groq && (
              <div style={{ color: '#ff6b82', fontFamily: 'var(--font-mono)', fontSize: '10px' }}>
                {errorMessages.groq}
              </div>
            )}

            {/* Test Uplink Action */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 'auto', paddingTop: '4px' }}>
              <button
                type="button"
                onClick={() => handleTestConnection('groq')}
                disabled={!groq.hasKey || testResults.groq.testing}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '4px 10px',
                  borderRadius: '3px',
                  backgroundColor: groq.hasKey ? 'rgba(0, 243, 255, 0.1)' : 'rgba(50, 70, 85, 0.1)',
                  border: groq.hasKey ? '1px solid rgba(0, 243, 255, 0.3)' : '1px solid rgba(50, 70, 85, 0.3)',
                  color: groq.hasKey ? '#00f3ff' : '#4f6f80',
                  fontFamily: 'var(--font-mono)',
                  fontSize: '10px',
                  cursor: groq.hasKey && !testResults.groq.testing ? 'pointer' : 'default',
                }}
              >
                {testResults.groq.testing ? (
                  <RefreshCw size={11} className="animate-spin-slow" />
                ) : (
                  <Activity size={11} />
                )}
                <span>{testResults.groq.testing ? 'PROBING...' : 'TEST UPLINK'}</span>
              </button>

              {testResults.groq.result && (
                <span
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: '10px',
                    color: testResults.groq.result.success ? '#00ffaa' : '#ffaa00',
                  }}
                >
                  {testResults.groq.result.message}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 3. LOCAL AI BACKEND CARD (OPTIONAL LOOPBACK / OPENJARVIS FOUNDATION) */}
        <div
          className="hud-panel hud-corner-cut-sm"
          style={{
            padding: '16px',
            backgroundColor: 'rgba(3, 8, 16, 0.7)',
            border: config.local?.enabled
              ? '1px solid rgba(0, 255, 170, 0.35)'
              : '1px solid rgba(0, 243, 255, 0.15)',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Server size={16} color={config.local?.enabled ? '#00ffaa' : '#689bb3'} />
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <span style={{ fontFamily: 'var(--font-orbitron)', fontSize: '12px', fontWeight: 700, color: '#e6f9ff' }}>
                    LOCAL AI BACKEND (OPENJARVIS / OLLAMA LOOPBACK)
                  </span>
                  <span
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: '9px',
                      padding: '1px 5px',
                      borderRadius: '2px',
                      backgroundColor: 'rgba(0, 243, 255, 0.1)',
                      color: '#6aa3bd',
                      border: '1px solid rgba(0, 243, 255, 0.25)',
                    }}
                  >
                    OPTIONAL
                  </span>
                </div>
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#689bb3' }}>
                  Restricted to 127.0.0.1 / localhost. Cloud Gemini & Groq remain primary unless changed above.
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                const currentLocal = config.local || {
                  enabled: false,
                  kind: 'ollama' as LocalBackendKind,
                  baseUrl: 'http://127.0.0.1:11434',
                  model: 'qwen3.5:2b',
                  timeoutMs: 20000,
                };
                handleUpdateConfig({
                  local: { ...currentLocal, enabled: !currentLocal.enabled },
                });
              }}
              style={{
                padding: '4px 10px',
                borderRadius: '3px',
                backgroundColor: config.local?.enabled ? 'rgba(0, 255, 170, 0.15)' : 'rgba(80, 110, 130, 0.15)',
                border: config.local?.enabled ? '1px solid #00ffaa' : '1px solid #506e82',
                color: config.local?.enabled ? '#00ffaa' : '#88b0c4',
                fontFamily: 'var(--font-mono)',
                fontSize: '10px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {config.local?.enabled ? 'ENABLED' : 'DISABLED'}
            </button>
          </div>

          <form
            onSubmit={handleSaveLocalConfig}
            style={{ display: 'grid', gridTemplateColumns: '160px 1fr 160px auto', gap: '8px', alignItems: 'center' }}
          >
            <select
              value={localKindInput}
              onChange={(e) => setLocalKindInput(e.target.value as LocalBackendKind)}
              style={{
                background: 'rgba(2, 5, 10, 0.85)',
                border: '1px solid rgba(0, 243, 255, 0.25)',
                padding: '6px 8px',
                borderRadius: '3px',
                color: '#00f3ff',
                fontFamily: 'var(--font-mono)',
                fontSize: '11px',
                outline: 'none',
              }}
            >
              <option value="ollama">Ollama Native</option>
              <option value="openjarvis_sidecar">OpenJarvis Sidecar</option>
              <option value="openai_compat">OpenAI-Compat</option>
            </select>

            <input
              type="text"
              value={localUrlInput}
              onChange={(e) => setLocalUrlInput(e.target.value)}
              placeholder="http://127.0.0.1:11434"
              style={{
                background: 'rgba(2, 5, 10, 0.8)',
                border: localConfigError ? '1px solid #ff2a4b' : '1px solid rgba(0, 243, 255, 0.25)',
                padding: '6px 10px',
                borderRadius: '3px',
                color: '#ffffff',
                fontFamily: 'var(--font-mono)',
                fontSize: '11px',
                outline: 'none',
              }}
            />

            <input
              type="text"
              value={localModelInput}
              onChange={(e) => setLocalModelInput(e.target.value)}
              placeholder="qwen3.5:2b"
              style={{
                background: 'rgba(2, 5, 10, 0.8)',
                border: '1px solid rgba(0, 243, 255, 0.25)',
                padding: '6px 10px',
                borderRadius: '3px',
                color: '#ffffff',
                fontFamily: 'var(--font-mono)',
                fontSize: '11px',
                outline: 'none',
              }}
            />

            <button
              type="submit"
              style={{
                padding: '6px 12px',
                borderRadius: '3px',
                backgroundColor: 'rgba(0, 243, 255, 0.15)',
                border: '1px solid #00f3ff',
                color: '#e6f9ff',
                fontFamily: 'var(--font-orbitron)',
                fontSize: '10px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              SAVE LOCAL
            </button>
          </form>

          {localConfigError && (
            <div style={{ color: '#ff6b82', fontFamily: 'var(--font-mono)', fontSize: '10px' }}>
              {localConfigError}
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
            <button
              type="button"
              onClick={handleCheckLocalHealth}
              disabled={localHealthResult.checking}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '5px',
                padding: '4px 10px',
                borderRadius: '3px',
                backgroundColor: 'rgba(0, 243, 255, 0.1)',
                border: '1px solid rgba(0, 243, 255, 0.3)',
                color: '#00f3ff',
                fontFamily: 'var(--font-mono)',
                fontSize: '10px',
                cursor: localHealthResult.checking ? 'default' : 'pointer',
              }}
            >
              {localHealthResult.checking ? (
                <RefreshCw size={11} className="animate-spin-slow" />
              ) : (
                <Activity size={11} />
              )}
              <span>{localHealthResult.checking ? 'CHECKING...' : 'CHECK LOCAL HEALTH'}</span>
            </button>

            {localHealthResult.health && (
              <span
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: '10px',
                  color: localHealthResult.health.available ? '#00ffaa' : '#ffaa00',
                }}
              >
                {localHealthResult.health.available
                  ? `ONLINE (${localHealthResult.health.kind}, ${localHealthResult.health.latencyMs}ms, ${localHealthResult.health.models.length} model(s))`
                  : `${localHealthResult.health.errorCode || 'UNAVAILABLE'}: ${localHealthResult.health.error}`}
              </span>
            )}
          </div>
        </div>

        {/* Security / DPAPI Description Banner */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            fontFamily: 'var(--font-rajdhani)',
            fontSize: '12px',
            color: '#6596ad',
            paddingTop: '6px',
            borderTop: '1px solid rgba(0, 243, 255, 0.1)',
          }}
        >
          <ShieldCheck size={15} color="#00ffaa" />
          <span>
            All provider credentials are encrypted using <strong>Windows DPAPI (Data Protection API)</strong>. Ciphertext is stored exclusively in Electron user data and is inaccessible to web contexts or outside the host operating system user account.
          </span>
        </div>
      </div>

      {/* VOICE INTELLIGENCE DECK */}
      {voiceStatus && (
        <div
          className="hud-panel hud-corner-cut-sm"
          style={{
            padding: '18px 20px',
            backgroundColor: 'rgba(6, 14, 25, 0.8)',
            border: '1px solid rgba(0, 243, 255, 0.25)',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Mic size={18} color="#00f3ff" />
              <h4 style={{ fontFamily: 'var(--font-orbitron)', fontSize: '13px', color: '#e6f9ff' }}>
                VOICE INTELLIGENCE & DUAL TTS
              </h4>
            </div>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#ffaa00' }}>
              WAKE WORD ({voiceStatus.wakeWord.phrase}): {voiceStatus.wakeWord.supported ? 'ACTIVE' : 'PUSH-TO-TALK FALLBACK'}
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(150px, 1fr))', gap: '10px', fontFamily: 'var(--font-mono)', fontSize: '11px' }}>
            <div>
              <span style={{ color: '#6ba4c4' }}>PERSONALITY: </span>
              <select
                value={voiceStatus.config.mode}
                onChange={async (e) => {
                  const updated = await window.jarvisAPI.setVoiceConfig({ mode: e.target.value as VoicePersonalityMode });
                  setVoiceStatus((prev) => (prev ? { ...prev, config: updated } : prev));
                }}
                style={{ background: '#030810', color: '#00f3ff', border: '1px solid rgba(0,243,255,0.3)', padding: '3px 6px' }}
              >
                <option value="CINEMATIC">CINEMATIC (British-Inspired)</option>
                <option value="NATURAL">NATURAL (Conversational)</option>
              </select>
            </div>

            <div>
              <span style={{ color: '#6ba4c4' }}>STT ENGINE: </span>
              <select
                value={voiceStatus.config.sttProvider}
                onChange={async (e) => {
                  await window.jarvisAPI.setVoiceConfig({ sttProvider: e.target.value as SttProviderKind });
                  setVoiceStatus(await window.jarvisAPI.getVoiceStatus());
                }}
                style={{ background: '#030810', color: '#00f3ff', border: '1px solid rgba(0,243,255,0.3)', padding: '3px 6px' }}
              >
                <option value="groq_whisper">Groq Whisper (Cloud Audio)</option>
                <option value="local_sidecar">Local Sidecar (127.0.0.1)</option>
                <option value="none">Disabled</option>
              </select>
            </div>

            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <button
                type="button"
                onClick={async () => {
                  const updated = await window.jarvisAPI.setVoiceConfig({ autoSpeak: !voiceStatus.config.autoSpeak });
                  setVoiceStatus((prev) => (prev ? { ...prev, config: updated } : prev));
                }}
                style={{ padding: '4px 8px', background: 'rgba(0,243,255,0.1)', border: '1px solid #00f3ff', color: '#00f3ff', cursor: 'pointer', fontSize: '10px' }}
              >
                AUTO-SPEAK: {voiceStatus.config.autoSpeak ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                onClick={() => {
                  speakWithPersonality(
                    voiceStatus.config.mode === 'CINEMATIC'
                      ? 'Good evening, Sir. All Mark IV telemetry systems are nominal.'
                      : 'Hey there, voice output is configured and ready.',
                    {
                      mode: voiceStatus.config.mode,
                      speed: voiceStatus.config.speechSpeed,
                      volume: voiceStatus.config.volume,
                      muted: voiceStatus.config.muted,
                    }
                  );
                }}
                style={{ padding: '4px 8px', background: 'rgba(0,255,170,0.12)', border: '1px solid #00ffaa', color: '#00ffaa', cursor: 'pointer', fontSize: '10px' }}
              >
                TEST TTS
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', gap: '16px', alignItems: 'center', fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#7ba9c2', flexWrap: 'wrap' }}>
            <label>
              SPEED ({voiceStatus.config.speechSpeed.toFixed(2)}x):{' '}
              <input
                type="range"
                min="0.75"
                max="1.5"
                step="0.05"
                value={voiceStatus.config.speechSpeed}
                onChange={async (e) => {
                  const updated = await window.jarvisAPI.setVoiceConfig({ speechSpeed: Number(e.target.value) });
                  setVoiceStatus((prev) => (prev ? { ...prev, config: updated } : prev));
                }}
              />
            </label>
            <label>
              VOLUME ({Math.round(voiceStatus.config.volume * 100)}%):{' '}
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={voiceStatus.config.volume}
                onChange={async (e) => {
                  const updated = await window.jarvisAPI.setVoiceConfig({ volume: Number(e.target.value) });
                  setVoiceStatus((prev) => (prev ? { ...prev, config: updated } : prev));
                }}
              />
            </label>
            <span>
              STT: {voiceStatus.sttAvailable ? 'READY' : 'UNAVAILABLE'} ({voiceStatus.sttDetail}) | Host en-GB Voice:{' '}
              {inspectBrowserTtsVoices(voiceStatus.config.mode).hasBritishVoice ? 'DETECTED' : 'NOT INSTALLED (en-US fallback)'}
            </span>
          </div>
        </div>
      )}

      {/* PERSISTENT MEMORY DATABASE DECK */}
      {memoryStatus && (
        <div
          className="hud-panel hud-corner-cut-sm"
          style={{
            padding: '18px 20px',
            backgroundColor: 'rgba(6, 14, 25, 0.8)',
            border: '1px solid rgba(0, 243, 255, 0.25)',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Database size={18} color="#00ffaa" />
              <h4 style={{ fontFamily: 'var(--font-orbitron)', fontSize: '13px', color: '#e6f9ff' }}>
                PERSISTENT MEMORY & CONTEXT ({memoryStatus.engine.toUpperCase()})
              </h4>
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                type="button"
                onClick={async () => {
                  const res = await window.jarvisAPI.exportMemoryBackup();
                  setMemoryNotice(res.success ? `Backup saved: ${res.path}` : res.error || 'Backup failed');
                }}
                style={{ padding: '4px 10px', background: 'rgba(0,243,255,0.12)', border: '1px solid #00f3ff', color: '#00f3ff', fontFamily: 'var(--font-mono)', fontSize: '10px', cursor: 'pointer' }}
              >
                BACKUP DB
              </button>
              <button
                type="button"
                onClick={async () => {
                  if (window.confirm('Clear active conversation history? Long-term facts will remain intact.')) {
                    await window.jarvisAPI.clearChatHistory();
                    await fetchMission06Statuses();
                    setMemoryNotice('Conversation history cleared.');
                  }
                }}
                style={{ padding: '4px 10px', background: 'rgba(255,42,75,0.14)', border: '1px solid #ff2a4b', color: '#ff6b82', fontFamily: 'var(--font-mono)', fontSize: '10px', cursor: 'pointer' }}
              >
                CLEAR HISTORY
              </button>
            </div>
          </div>

          <div style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#7ba9c2' }}>
            PATH: {memoryStatus.dbPath} | MESSAGES: {memoryStatus.messageCount} | FACTS: {memoryStatus.factCount} | QUARANTINED: {memoryStatus.quarantinedCount} | FTS5: {memoryStatus.fts5Enabled ? 'ACTIVE' : 'OFF'} | MIGRATED: {memoryStatus.migrationCompleted ? 'YES' : 'NO'}
          </div>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newFactInput.trim()) return;
              const res = await window.jarvisAPI.addMemoryFact(newFactInput.trim(), 'note');
              setMemoryNotice(res.accepted ? 'Fact saved to trusted memory.' : res.reason || 'Rejected');
              if (res.accepted) setNewFactInput('');
              await fetchMission06Statuses();
            }}
            style={{ display: 'flex', gap: '8px' }}
          >
            <input
              type="text"
              value={newFactInput}
              onChange={(e) => setNewFactInput(e.target.value)}
              placeholder="Store trusted user context/preference (API keys & directives rejected)..."
              style={{ flex: 1, background: 'rgba(2,5,10,0.8)', border: '1px solid rgba(0,243,255,0.25)', padding: '6px 10px', color: '#fff', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
            />
            <button
              type="submit"
              style={{ padding: '6px 12px', background: 'rgba(0,255,170,0.15)', border: '1px solid #00ffaa', color: '#00ffaa', fontFamily: 'var(--font-orbitron)', fontSize: '10px', cursor: 'pointer' }}
            >
              STORE FACT
            </button>
          </form>

          {memoryNotice && (
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#00f3ff' }}>{memoryNotice}</div>
          )}

          {memoryFacts.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '110px', overflowY: 'auto' }}>
              {memoryFacts.slice(0, 8).map((f) => (
                <div key={f.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#bde7f7', background: 'rgba(2,5,10,0.5)', padding: '4px 8px' }}>
                  <span>[{f.trustTier}] {f.content}</span>
                  <button
                    type="button"
                    onClick={async () => {
                      await window.jarvisAPI.removeMemoryFact(f.id);
                      await fetchMission06Statuses();
                    }}
                    style={{ background: 'none', border: 'none', color: '#ff6b82', cursor: 'pointer', fontSize: '10px' }}
                  >
                    REMOVE
                  </button>
                </div>
              ))}
            </div>
          )}

          {quarantinedRecords.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', borderTop: '1px solid rgba(255,170,0,0.2)', paddingTop: '6px' }}>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#ffaa00' }}>QUARANTINED RECORDS (BLOCKED FROM PROMPTS):</span>
              {quarantinedRecords.map((q) => (
                <div key={q.id} style={{ display: 'flex', justifyContent: 'space-between', fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#ffdd88', background: 'rgba(40,20,5,0.4)', padding: '4px 8px' }}>
                  <span>{q.suspiciousContent} ({q.reason})</span>
                  <button
                    type="button"
                    onClick={async () => {
                      await window.jarvisAPI.dismissQuarantinedMemory(q.id);
                      await fetchMission06Statuses();
                    }}
                    style={{ background: 'none', border: 'none', color: '#00f3ff', cursor: 'pointer', fontSize: '10px' }}
                  >
                    DISMISS
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TRUSTED DESKTOP AUTOMATION DECK */}
      {automationStatus && (
        <div
          className="hud-panel hud-corner-cut-sm"
          style={{
            padding: '18px 20px',
            backgroundColor: 'rgba(6, 14, 25, 0.8)',
            border: '1px solid rgba(0, 243, 255, 0.25)',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Cpu size={18} color="#00f3ff" />
              <h4 style={{ fontFamily: 'var(--font-orbitron)', fontSize: '13px', color: '#e6f9ff' }}>
                TRUSTED DESKTOP AUTOMATION GATE
              </h4>
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
              <select
                value={automationStatus.permissionMode}
                onChange={async (e) => {
                  setAutomationStatus(
                    await window.jarvisAPI.setAutomationMode(e.target.value as 'TRUSTED' | 'STRICT_APPROVAL')
                  );
                }}
                style={{ background: '#030810', color: '#00f3ff', border: '1px solid rgba(0,243,255,0.3)', padding: '4px 8px', fontFamily: 'var(--font-mono)', fontSize: '10px' }}
              >
                <option value="TRUSTED">TRUSTED (Safe Allowlist Auto-Run)</option>
                <option value="STRICT_APPROVAL">STRICT (Confirm Every Action)</option>
              </select>
              <button
                type="button"
                onClick={async () => {
                  const res = await window.jarvisAPI.executeAutomationAction('telemetry.snapshot', {}, 'Settings self-check');
                  setAutomationNotice(res.success ? 'Safe telemetry action executed cleanly.' : res.blockedReason || 'Blocked');
                  await fetchMission06Statuses();
                }}
                style={{ padding: '4px 10px', background: 'rgba(0,255,170,0.12)', border: '1px solid #00ffaa', color: '#00ffaa', fontFamily: 'var(--font-mono)', fontSize: '10px', cursor: 'pointer' }}
              >
                TEST SAFE ACTION
              </button>
            </div>
          </div>

          <div style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#7ba9c2' }}>
            ALLOWLISTED SAFE: {automationStatus.trustedActions.join(', ') || 'None (Strict Mode)'} | APPROVAL REQUIRED: {automationStatus.approvalRequiredActions.join(', ')} | FORBIDDEN BLOCKED: {automationStatus.forbiddenActionsCount}
          </div>
          {automationNotice && (
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#00ffaa' }}>{automationNotice}</div>
          )}
        </div>
      )}

      {/* CLOUD BRAIN & WINDOWS BACKGROUND AGENT DECK */}
      {bgAgentStatus && (
        <div
          className="hud-panel hud-corner-cut-sm"
          style={{
            padding: '18px 20px',
            backgroundColor: 'rgba(6, 14, 25, 0.8)',
            border: '1px solid rgba(0, 243, 255, 0.25)',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Server size={18} color={bgAgentStatus.running ? '#00ffaa' : '#ffaa00'} />
              <h4 style={{ fontFamily: 'var(--font-orbitron)', fontSize: '13px', color: '#e6f9ff' }}>
                CLOUD BRAIN & WINDOWS BACKGROUND AGENT
              </h4>
            </div>
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={async () => {
                  const res = await window.jarvisAPI.controlCloudSession('start');
                  setBgAgentNotice(res.lastError || `Cloud session: ${res.state}`);
                  await fetchMission06Statuses();
                }}
                style={{ padding: '4px 8px', background: 'rgba(0,255,170,0.12)', border: '1px solid #00ffaa', color: '#00ffaa', fontFamily: 'var(--font-mono)', fontSize: '10px', cursor: 'pointer' }}
              >
                START CLOUD BRAIN
              </button>
              <button
                type="button"
                onClick={async () => {
                  const res = await window.jarvisAPI.controlCloudSession('stop');
                  setBgAgentNotice(`Cloud session: ${res.state}`);
                  await fetchMission06Statuses();
                }}
                style={{ padding: '4px 8px', background: 'rgba(255,170,0,0.12)', border: '1px solid #ffaa00', color: '#ffdd88', fontFamily: 'var(--font-mono)', fontSize: '10px', cursor: 'pointer' }}
              >
                STOP CLOUD BRAIN
              </button>
              <button
                type="button"
                onClick={async () => {
                  const ok = bgAgentStatus.running
                    ? await window.jarvisAPI.stopBackgroundAgent()
                    : await window.jarvisAPI.startBackgroundAgent();
                  setBgAgentNotice(
                    ok
                      ? bgAgentStatus.running
                        ? 'Background agent stopped.'
                        : 'Background agent worker started on Named Pipe.'
                      : 'Failed to start background agent worker.'
                  );
                  await fetchMission06Statuses();
                }}
                style={{ padding: '4px 8px', background: 'rgba(0,243,255,0.12)', border: '1px solid #00f3ff', color: '#00f3ff', fontFamily: 'var(--font-mono)', fontSize: '10px', cursor: 'pointer' }}
              >
                {bgAgentStatus.running ? 'STOP AGENT' : 'START AGENT'}
              </button>
            </div>
          </div>

          <div style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#7ba9c2' }}>
            AGENT: {bgAgentStatus.running ? `RUNNING (PID ${bgAgentStatus.pid})` : 'STOPPED'} | TRANSPORT: {bgAgentStatus.cloudConnection.transportConnected ? 'OPEN' : 'CLOSED'} | CLOUD AUTH: {bgAgentStatus.cloudConnection.authenticated ? 'AUTHENTICATED' : bgAgentStatus.cloudConnection.state} | RECONNECTS: {bgAgentStatus.cloudConnection.reconnectAttempt} | HOST: {bgAgentStatus.cloudSession.state} ({bgAgentStatus.cloudSession.providerLabel}) | TASKS: {bgAgentStatus.tasks.length}
          </div>
          {bgAgentStatus.cloudConnection.lastError && (
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#ff8a8a' }}>
              CLOUD ERROR: {bgAgentStatus.cloudConnection.lastError}
            </div>
          )}

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await window.jarvisAPI.setBackgroundAgentConfig({ cloudEndpointUrl: cloudEndpointInput.trim() });
                setBgAgentNotice('Cloud endpoint saved.');
                await fetchMission06Statuses();
              } catch (err: any) {
                setBgAgentNotice(err?.message || 'Invalid cloud endpoint URL.');
              }
            }}
            style={{ display: 'flex', gap: '8px' }}
          >
            <input
              type="text"
              value={cloudEndpointInput}
              onChange={(e) => setCloudEndpointInput(e.target.value)}
              placeholder="https://cloud-brain.example.com (optional HTTPS/WSS endpoint)"
              style={{ flex: 1, background: 'rgba(2,5,10,0.8)', border: '1px solid rgba(0,243,255,0.25)', padding: '6px 10px', color: '#fff', fontFamily: 'var(--font-mono)', fontSize: '11px' }}
            />
            <button
              type="submit"
              style={{ padding: '6px 12px', background: 'rgba(0,243,255,0.15)', border: '1px solid #00f3ff', color: '#e6f9ff', fontFamily: 'var(--font-orbitron)', fontSize: '10px', cursor: 'pointer' }}
            >
              SAVE CLOUD URL
            </button>
          </form>

          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#8ec7de' }}>
            <label>
              Lifecycle Mode:{' '}
              <select
                value={bgAgentStatus.config.lifecycleMode}
                onChange={async (e) => {
                  await window.jarvisAPI.setBackgroundAgentConfig({
                    lifecycleMode: e.target.value as 'service' | 'ui',
                  });
                  await fetchMission06Statuses();
                }}
                style={{ background: '#030810', color: '#00f3ff', border: '1px solid rgba(0,243,255,0.3)', padding: '2px 6px', fontFamily: 'var(--font-mono)', fontSize: '10px' }}
              >
                <option value="service">Service Mode (Keep Running)</option>
                <option value="ui">UI Mode (Stop on Exit)</option>
              </select>
            </label>
            <label>
              UI Close:{' '}
              <select
                value={bgAgentStatus.config.uiCloseAction}
                onChange={async (e) => {
                  await window.jarvisAPI.setBackgroundAgentConfig({
                    uiCloseAction: e.target.value as 'hide_to_background' | 'exit_app',
                  });
                  await fetchMission06Statuses();
                }}
                style={{ background: '#030810', color: '#00f3ff', border: '1px solid rgba(0,243,255,0.3)', padding: '2px 6px', fontFamily: 'var(--font-mono)', fontSize: '10px' }}
              >
                <option value="hide_to_background">Hide to Background</option>
                <option value="exit_app">Exit UI Window</option>
              </select>
            </label>
            <label>
              <input
                type="checkbox"
                checked={bgAgentStatus.config.startWithWindows}
                onChange={async (e) => {
                  await window.jarvisAPI.setBackgroundAgentConfig({ startWithWindows: e.target.checked });
                  await fetchMission06Statuses();
                }}
              />{' '}
              Start with Windows (App Config Default)
            </label>
            <label>
              <input
                type="checkbox"
                checked={bgAgentStatus.config.autoConnectCloud}
                onChange={async (e) => {
                  await window.jarvisAPI.setBackgroundAgentConfig({ autoConnectCloud: e.target.checked });
                  await fetchMission06Statuses();
                }}
              />{' '}
              Auto-Connect Cloud
            </label>
            <label>
              Shutdown Policy:{' '}
              <select
                value={bgAgentStatus.config.shutdownPolicy}
                onChange={async (e) => {
                  await window.jarvisAPI.setBackgroundAgentConfig({
                    shutdownPolicy: e.target.value as 'finish_approved_tasks' | 'cancel_immediately',
                  });
                  await fetchMission06Statuses();
                }}
                style={{ background: '#030810', color: '#00f3ff', border: '1px solid rgba(0,243,255,0.3)', fontSize: '10px' }}
              >
                <option value="finish_approved_tasks">Finish Approved Tasks</option>
                <option value="cancel_immediately">Cancel Immediately</option>
              </select>
            </label>
          </div>
          {bgAgentStatus.tasks.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#b4e4f7', borderTop: '1px solid rgba(0,243,255,0.12)', paddingTop: '6px' }}>
              {bgAgentStatus.tasks.slice(-5).map((t) => (
                <div key={t.taskId}>
                  [{t.state}] {t.taskId} — {t.goal} ({t.completedStepIds?.length ?? 0}/{t.steps?.length ?? 0})
                  {t.pendingApproval ? ` | WAITING APPROVAL: ${t.pendingApproval.toolName}` : ''}
                  {t.error ? ` | ${t.error}` : ''}
                </div>
              ))}
            </div>
          )}

          {bgAgentNotice && (
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#00f3ff' }}>{bgAgentNotice}</div>
          )}
        </div>
      )}

      {/* Audio Setting */}
      <div
        className="hud-panel hud-corner-cut-sm"
        style={{
          padding: '18px 20px',
          backgroundColor: 'rgba(6, 14, 25, 0.75)',
          border: '1px solid rgba(0, 243, 255, 0.18)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div
            style={{
              padding: '8px',
              borderRadius: '4px',
              backgroundColor: 'rgba(0, 243, 255, 0.1)',
              border: '1px solid rgba(0, 243, 255, 0.3)',
            }}
          >
            <Volume2 size={18} color="#00f3ff" />
          </div>
          <div>
            <h4 style={{ fontFamily: 'var(--font-orbitron)', fontSize: '13px', color: '#e6f9ff' }}>
              TACTICAL HUD ACOUSTIC FEEDBACK
            </h4>
            <p style={{ fontFamily: 'var(--font-rajdhani)', fontSize: '13px', color: '#7ba9c2', marginTop: '2px' }}>
              Real-time Web Audio API synthesized frequencies for clicks, alerts, and reactor pulses.
            </p>
          </div>
        </div>

        <button
          onClick={handleToggleSound}
          style={{
            padding: '6px 14px',
            borderRadius: '4px',
            backgroundColor: soundEnabled ? 'rgba(0, 255, 170, 0.15)' : 'rgba(255, 42, 75, 0.15)',
            border: soundEnabled ? '1px solid #00ffaa' : '1px solid #ff2a4b',
            color: soundEnabled ? '#00ffaa' : '#ff2a4b',
            fontFamily: 'var(--font-mono)',
            fontSize: '11px',
            fontWeight: 700,
            cursor: 'pointer',
            letterSpacing: '1px',
          }}
        >
          {soundEnabled ? 'ENABLED' : 'MUTED'}
        </button>
      </div>

      {/* Scanlines Setting */}
      <div
        className="hud-panel hud-corner-cut-sm"
        style={{
          padding: '18px 20px',
          backgroundColor: 'rgba(6, 14, 25, 0.75)',
          border: '1px solid rgba(0, 243, 255, 0.18)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div
            style={{
              padding: '8px',
              borderRadius: '4px',
              backgroundColor: 'rgba(0, 243, 255, 0.1)',
              border: '1px solid rgba(0, 243, 255, 0.3)',
            }}
          >
            <Monitor size={18} color="#00f3ff" />
          </div>
          <div>
            <h4 style={{ fontFamily: 'var(--font-orbitron)', fontSize: '13px', color: '#e6f9ff' }}>
              CRT SCANLINE & HOLOGRAPHIC FILTER
            </h4>
            <p style={{ fontFamily: 'var(--font-rajdhani)', fontSize: '13px', color: '#7ba9c2', marginTop: '2px' }}>
              Overlay subtle retro-futuristic CRT beam scanlines over the application window.
            </p>
          </div>
        </div>

        <button
          onClick={handleToggleScan}
          style={{
            padding: '6px 14px',
            borderRadius: '4px',
            backgroundColor: scanlinesEnabled ? 'rgba(0, 243, 255, 0.15)' : 'rgba(80, 110, 130, 0.15)',
            border: scanlinesEnabled ? '1px solid #00f3ff' : '1px solid #506e82',
            color: scanlinesEnabled ? '#00f3ff' : '#7ba9c2',
            fontFamily: 'var(--font-mono)',
            fontSize: '11px',
            fontWeight: 700,
            cursor: 'pointer',
            letterSpacing: '1px',
          }}
        >
          {scanlinesEnabled ? 'ACTIVE' : 'DISABLED'}
        </button>
      </div>

      {/* Security & Runtime Card */}
      <div
        className="hud-panel hud-corner-cut-sm"
        style={{
          padding: '18px 20px',
          backgroundColor: 'rgba(6, 14, 25, 0.75)',
          border: '1px solid rgba(0, 243, 255, 0.18)',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Shield size={18} color="#00ffaa" />
          <h4 style={{ fontFamily: 'var(--font-orbitron)', fontSize: '13px', color: '#e6f9ff' }}>
            ELECTRON RUNTIME SECURITY SANDBOX
          </h4>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: '12px',
            fontFamily: 'var(--font-mono)',
            fontSize: '11px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#00ffaa' }}>
            <Check size={14} />
            <span>contextIsolation: ENABLED</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#00ffaa' }}>
            <Check size={14} />
            <span>nodeIntegration: DISABLED</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#00ffaa' }}>
            <Check size={14} />
            <span>Credential Vault: WINDOWS DPAPI (safeStorage)</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', color: '#00ffaa' }}>
            <Check size={14} />
            <span>Multi-AI Automatic Failover: ARMED</span>
          </div>
        </div>
      </div>

      {/* About Card */}
      <div
        className="hud-panel hud-corner-cut-sm"
        style={{
          padding: '18px 20px',
          backgroundColor: 'rgba(6, 14, 25, 0.75)',
          border: '1px solid rgba(0, 243, 255, 0.18)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <Info size={16} color="#00f3ff" />
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: '11px', color: '#88b5cc' }}>
            {appInfo.name} — Core Build {appInfo.version} // Electron {appInfo.electronVersion}
          </span>
        </div>

        <span style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#4a748a' }}>
          WIN32 x64 DEPLOYMENT
        </span>
      </div>
    </div>
  );
};
