import React, { useState, useEffect, useCallback, useRef } from 'react';
import type {
  SystemTelemetry,
  ChatMessage,
  CoreVisualState,
  DiagnosticResult,
  StreamLifecycleState,
  OrchestratorStageDTO,
  ActionApprovalPromptDTO,
  VoiceConfigDTO,
} from '@shared/types';
import { TitleBar } from './components/common/TitleBar';
import { LeftSidebar, type NavView } from './components/sidebar/LeftSidebar';
import { ChatInterface } from './components/chat/ChatInterface';
import { MonitorView } from './components/views/MonitorView';
import { ApplicationsView } from './components/views/ApplicationsView';
import { DiagnosticsView } from './components/views/DiagnosticsView';
import { SettingsView } from './components/views/SettingsView';
import { RightPanel } from './components/telemetry/RightPanel';
import { BottomCommandBar } from './components/command/BottomCommandBar';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { BackgroundParticles } from './components/common/BackgroundParticles';
import { ActionApprovalModal } from './components/common/ActionApprovalModal';
import { soundFx } from './components/common/AudioSynthesizer';
import {
  speakWithPersonality,
  startPushToTalkCapture,
  stopSpeaking,
  type PushToTalkSession,
} from './services/voiceRuntime';
import './styles/globals.css';

export const App: React.FC = () => {
  // Navigation View
  const [currentView, setCurrentView] = useState<NavView>('chat');

  // Core Visual State: 'idle' | 'listening' | 'processing' | 'speaking' | 'error'
  const [coreState, setCoreState] = useState<CoreVisualState>('idle');
  const [isVoiceActive, setIsVoiceActive] = useState<boolean>(false);
  const [micLevel, setMicLevel] = useState<number>(0);
  const [pendingApproval, setPendingApproval] = useState<ActionApprovalPromptDTO | null>(null);
  const [voiceConfig, setVoiceConfig] = useState<VoiceConfigDTO>({
    mode: 'CINEMATIC',
    activationMethod: 'push_to_talk',
    sttProvider: 'groq_whisper',
    speechSpeed: 1.0,
    volume: 0.9,
    muted: false,
    autoSpeak: true,
  });
  const [streamState, setStreamState] = useState<StreamLifecycleState>('IDLE');
  const [activeStreamProvider, setActiveStreamProvider] = useState<string | undefined>(undefined);
  const [orchestratorStage, setOrchestratorStage] = useState<OrchestratorStageDTO | undefined>(undefined);
  const [stageDetail, setStageDetail] = useState<string | undefined>(undefined);
  const activeStreamRef = useRef<{ requestId: string; messageId: string; speakReply?: boolean } | null>(null);
  const pttSessionRef = useRef<PushToTalkSession | null>(null);
  const deltaBufferRef = useRef<string>('');
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // System Telemetry
  const [telemetry, setTelemetry] = useState<SystemTelemetry | null>(null);

  // Holographic Scanlines
  const [scanlinesEnabled, setScanlinesEnabled] = useState<boolean>(true);

  // Chat Messages & History
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome-1',
      sender: 'jarvis',
      content:
        'Good morning, Sir. All Mark IV systems are online and fully operational. Local hardware telemetry is actively synced via secure IPC channels. How may I direct your workflow?',
      timestamp: new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      type: 'protocol',
      metadata: {
        confidenceScore: 0.998,
        affectedSubsystems: ['CORE_AI', 'HOST_TELEMETRY', 'AUDIO_TACTICAL'],
      },
    },
  ]);

  const [historyItems, setHistoryItems] = useState([
    { id: 'sess-1', title: 'System Diagnostics & Perimeter Scan', time: '09:22:15', active: true },
    { id: 'sess-2', title: 'Arc Reactor Flux Calibration', time: '08:45:00', active: false },
    { id: 'sess-3', title: 'Defense Clearance Protocol 4', time: 'Yesterday', active: false },
  ]);

  // Subscribe to real-time system telemetry and load persistent conversation history
  useEffect(() => {
    // Initial fetch telemetry
    if (window.jarvisAPI?.getSystemTelemetry) {
      window.jarvisAPI.getSystemTelemetry().then(setTelemetry).catch(() => {});
    }

    // Load persistent chat history if available
    if (window.jarvisAPI?.getChatHistory) {
      window.jarvisAPI.getChatHistory().then((saved) => {
        if (saved && saved.length > 0) {
          setMessages(saved);
        }
      }).catch(() => {});
    }

    if (window.jarvisAPI?.getVoiceStatus) {
      window.jarvisAPI.getVoiceStatus().then((st) => {
        if (st?.config) setVoiceConfig(st.config);
      }).catch(() => {});
    }

    const unsubApproval = window.jarvisAPI?.onActionApprovalRequest?.((prompt) => {
      setPendingApproval(prompt);
    });

    // Live stream listener
    if (window.jarvisAPI?.onTelemetryUpdate) {
      const unsubscribe = window.jarvisAPI.onTelemetryUpdate((data) => {
        setTelemetry(data);
      });
      return () => {
        unsubscribe();
        unsubApproval?.();
        pttSessionRef.current?.cancel();
        stopSpeaking();
      };
    }
    return () => {
      unsubApproval?.();
      pttSessionRef.current?.cancel();
      stopSpeaking();
    };
  }, []);

  const flushBufferedDeltas = useCallback(() => {
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    const active = activeStreamRef.current;
    const chunk = deltaBufferRef.current;
    if (!active || !chunk) return;
    deltaBufferRef.current = '';
    setMessages((prev) =>
      prev.map((m) => (m.id === active.messageId ? { ...m, content: `${m.content}${chunk}` } : m))
    );
  }, []);

  // Subscribe to streaming chat events with unmount cleanup
  useEffect(() => {
    if (!window.jarvisAPI?.onChatStreamEvent) return;
    const unsubscribe = window.jarvisAPI.onChatStreamEvent((ev) => {
      const active = activeStreamRef.current;
      if (!active || active.requestId !== ev.requestId) return;

      if (ev.type === 'start') {
        setStreamState('CONNECTING');
        setActiveStreamProvider(ev.provider);
        setCoreState('processing');
        return;
      }

      if (ev.type === 'stage') {
        setOrchestratorStage(ev.stage);
        setStageDetail(ev.stageDetail);
        if (ev.provider) setActiveStreamProvider(ev.provider);
        return;
      }

      if (ev.type === 'delta' && ev.delta) {
        setStreamState('STREAMING');
        deltaBufferRef.current += ev.delta;
        if (!flushTimerRef.current) {
          flushTimerRef.current = setTimeout(flushBufferedDeltas, 40);
        }
        return;
      }

      if (ev.type === 'complete' || ev.type === 'cancelled' || ev.type === 'error') {
        flushBufferedDeltas();
        const finalMsg = ev.message;
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id !== active.messageId) return m;
            if (finalMsg) {
              return { ...finalMsg, id: active.messageId };
            }
            if (ev.type === 'cancelled') {
              return {
                ...m,
                content: m.content ? `${m.content}\n\n_[Stream cancelled by operator]_` : '_[Stream cancelled by operator]_',
                type: 'warning',
              };
            }
            return {
              ...m,
              content: ev.error?.message || 'Neural stream failed.',
              type: 'warning',
            };
          })
        );
        const shouldSpeak = Boolean(active.speakReply && voiceConfig.autoSpeak && !voiceConfig.muted);
        activeStreamRef.current = null;
        setStreamState(ev.state);
        setActiveStreamProvider(undefined);
        setOrchestratorStage(undefined);
        setStageDetail(undefined);
        if (ev.type === 'complete') {
          soundFx.playMessageChime();
          const replyText = finalMsg?.content || '';
          if (shouldSpeak && replyText) {
            setCoreState('speaking');
            speakWithPersonality(replyText, {
              mode: voiceConfig.mode,
              speed: voiceConfig.speechSpeed,
              volume: voiceConfig.volume,
              muted: voiceConfig.muted,
              onEnd: () => setCoreState('idle'),
              onError: () => setCoreState('idle'),
            });
          } else {
            setCoreState('idle');
          }
        } else if (ev.type === 'error') {
          setCoreState('error');
          setTimeout(() => setCoreState('idle'), 2000);
        } else {
          setCoreState('idle');
        }
      }
    });

    return () => {
      unsubscribe();
      if (flushTimerRef.current) {
        clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
    };
  }, [flushBufferedDeltas]);

  const handleCancelStream = useCallback(() => {
    const active = activeStreamRef.current;
    if (!active) return;
    window.jarvisAPI?.cancelMessageStream?.(active.requestId).catch(() => {});
  }, []);

  // Handle User Message Dispatch (Streaming-first with request/response fallback)
  const handleSendMessage = useCallback(async (text: string, opts?: { speakReply?: boolean }) => {
    if (!text.trim() || activeStreamRef.current) return;

    const nowTime = new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      sender: 'user',
      content: text,
      timestamp: nowTime,
    };

    if (
      typeof window.jarvisAPI?.sendMessageStream === 'function' &&
      typeof window.jarvisAPI?.onChatStreamEvent === 'function'
    ) {
      const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const placeholderId = `jarvis-stream-${requestId}`;
      const placeholderMsg: ChatMessage = {
        id: placeholderId,
        sender: 'jarvis',
        content: '',
        timestamp: nowTime,
        type: 'text',
      };

      activeStreamRef.current = { requestId, messageId: placeholderId, speakReply: opts?.speakReply };
      deltaBufferRef.current = '';
      setStreamState('CONNECTING');
      setCoreState('processing');
      setMessages((prev) => [...prev, userMsg, placeholderMsg]);

      try {
        const res = await window.jarvisAPI.sendMessageStream(requestId, text);
        if (!res.accepted) {
          activeStreamRef.current = null;
          setStreamState('FAILED');
          setCoreState('idle');
          setMessages((prev) =>
            prev.map((m) =>
              m.id === placeholderId
                ? { ...m, content: res.error || 'Unable to start stream.', type: 'warning' }
                : m
            )
          );
        }
      } catch {
        activeStreamRef.current = null;
        setStreamState('FAILED');
        setCoreState('idle');
      }
      return;
    }

    setMessages((prev) => [...prev, userMsg]);
    setCoreState('processing');

    try {
      if (window.jarvisAPI?.sendMessage) {
        const response = await window.jarvisAPI.sendMessage(text);
        soundFx.playMessageChime();
        setMessages((prev) => [...prev, response]);
        setCoreState('idle');
      } else {
        // Fallback simulation in dev preview
        setTimeout(() => {
          soundFx.playMessageChime();
          setMessages((prev) => [
            ...prev,
            {
              id: `jarvis-${Date.now()}`,
              sender: 'jarvis',
              content: `Acknowledged, Sir. Executing directive for "${text}". Subsystems reporting normal throughput.`,
              timestamp: new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }),
              type: 'text',
              metadata: { confidenceScore: 0.99, affectedSubsystems: ['CORE_AI'] },
            },
          ]);
          setCoreState('idle');
        }, 900);
      }
    } catch {
      setCoreState('idle');
    }
  }, []);

  // Real Push-to-Talk Voice Capture -> Electron STT -> Streaming Chat -> Dual TTS
  const handleToggleVoice = useCallback(async () => {
    if (!isVoiceActive) {
      stopSpeaking();
      try {
        const latestVoice = await window.jarvisAPI?.getVoiceStatus?.();
        if (latestVoice?.config) setVoiceConfig(latestVoice.config);

        setIsVoiceActive(true);
        setCoreState('listening');

        const session = await startPushToTalkCapture({
          maxDurationMs: 30000,
          onLevel: (lvl) => setMicLevel(lvl),
          onError: (errMsg) => {
            setIsVoiceActive(false);
            setCoreState('error');
            setMessages((prev) => [
              ...prev,
              {
                id: `jarvis-voice-err-${Date.now()}`,
                sender: 'jarvis',
                content: `Voice capture error: ${errMsg}`,
                timestamp: new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }),
                type: 'warning',
                metadata: { affectedSubsystems: ['VOICE_CAPTURE'] },
              },
            ]);
            setTimeout(() => setCoreState('idle'), 2000);
          },
          onComplete: async (audioBytes, mimeType, durationMs) => {
            setIsVoiceActive(false);
            setMicLevel(0);
            if (!window.jarvisAPI?.transcribeVoiceAudio) {
              setCoreState('idle');
              return;
            }
            setCoreState('processing');
            const stt = await window.jarvisAPI.transcribeVoiceAudio(audioBytes, mimeType, durationMs);
            if (stt.success && stt.text) {
              await handleSendMessage(stt.text, { speakReply: true });
            } else {
              setCoreState('error');
              setMessages((prev) => [
                ...prev,
                {
                  id: `jarvis-stt-err-${Date.now()}`,
                  sender: 'jarvis',
                  content: `Voice recognition unavailable (${stt.errorCode || 'STT_ERROR'}): ${stt.error || 'Could not transcribe audio.'}`,
                  timestamp: new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }),
                  type: 'warning',
                  metadata: { affectedSubsystems: ['VOICE_STT'] },
                },
              ]);
              setTimeout(() => setCoreState('idle'), 2000);
            }
          },
        });
        pttSessionRef.current = session;
      } catch (err: any) {
        setIsVoiceActive(false);
        setMicLevel(0);
        setCoreState('error');
        setMessages((prev) => [
          ...prev,
          {
            id: `jarvis-mic-err-${Date.now()}`,
            sender: 'jarvis',
            content: `Microphone permission or device error: ${err?.message || 'Unable to access microphone.'}`,
            timestamp: new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }),
            type: 'warning',
            metadata: { affectedSubsystems: ['MICROPHONE'] },
          },
        ]);
        setTimeout(() => setCoreState('idle'), 2000);
      }
    } else {
      pttSessionRef.current?.stop();
      pttSessionRef.current = null;
      setIsVoiceActive(false);
      setMicLevel(0);
    }
  }, [isVoiceActive, handleSendMessage]);

  // Handle New Conversation
  const handleNewConversation = () => {
    window.jarvisAPI?.clearChatHistory?.();
    setMessages([
      {
        id: `jarvis-${Date.now()}`,
        sender: 'jarvis',
        content: 'New tactical directive buffer initialized. Standing by for instructions.',
        timestamp: new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        type: 'protocol',
        metadata: { confidenceScore: 1.0, affectedSubsystems: ['DIRECTIVE_BUFFER'] },
      },
    ]);
    const newSessionId = `sess-${Date.now()}`;
    setHistoryItems((prev) => [
      {
        id: newSessionId,
        title: `Directive Session #${prev.length + 1}`,
        time: new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit' }),
        active: true,
      },
      ...prev.map((i) => ({ ...i, active: false })),
    ]);
    setCurrentView('chat');
  };

  // Handle Clear History
  const handleClearHistory = () => {
    window.jarvisAPI?.clearChatHistory?.();
    setHistoryItems([]);
    setMessages([]);
  };

  const handleSelectHistoryItem = (id: string) => {
    setHistoryItems((prev) =>
      prev.map((item) => ({
        ...item,
        active: item.id === id,
      }))
    );
    setCurrentView('chat');
  };

  // Run Diagnostics callback for DiagnosticView
  const handleRunDiagnostics = async (): Promise<DiagnosticResult[]> => {
    if (window.jarvisAPI?.runDiagnostic) {
      return await window.jarvisAPI.runDiagnostic();
    }
    return [];
  };

  // App launch simulation
  const handleLaunchApp = (appName: string) => {
    handleSendMessage(`Initialize tactical module: ${appName}`);
    setCurrentView('chat');
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100vh',
        width: '100vw',
        backgroundColor: '#03060a',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      {/* Background HUD Grid */}
      <div className="hud-grid-background" />

      {/* Optional CRT Scanlines */}
      {scanlinesEnabled && <div className="scanline-overlay" />}

      {/* Ambient Neural Background Particles */}
      <BackgroundParticles />

      {/* Top Windows 11 HUD Title Bar */}
      <TitleBar />

      {/* Main Multi-Column HUD Layout */}
      <div
        style={{
          display: 'flex',
          flex: 1,
          overflow: 'hidden',
          position: 'relative',
          zIndex: 1,
        }}
      >
        {/* Left Sidebar */}
        <LeftSidebar
          currentView={currentView}
          onViewChange={setCurrentView}
          onNewConversation={handleNewConversation}
          onClearHistory={handleClearHistory}
          historyItems={historyItems}
          onSelectHistoryItem={handleSelectHistoryItem}
        />

        {/* Central Area: Dynamic Views */}
        <main style={{ flex: 1, height: '100%', display: 'flex', overflow: 'hidden' }}>
          <ErrorBoundary fallbackTitle={`${currentView.toUpperCase()} VIEW SUBSYSTEM FAILURE`}>
            <div key={currentView} className="view-transition-container">
              {currentView === 'chat' && (
                <ChatInterface
                  messages={messages}
                  coreState={coreState}
                  streamState={streamState}
                  activeStreamProvider={activeStreamProvider}
                  orchestratorStage={orchestratorStage}
                  stageDetail={stageDetail}
                  onCoreClick={handleToggleVoice}
                  onSelectAction={handleSendMessage}
                  onCancelStream={handleCancelStream}
                />
              )}

              {currentView === 'monitor' && <MonitorView telemetry={telemetry} />}

              {currentView === 'apps' && <ApplicationsView onLaunchApp={handleLaunchApp} />}

              {currentView === 'diagnostics' && (
                <DiagnosticsView onRunDiagnostics={handleRunDiagnostics} />
              )}

              {currentView === 'settings' && (
                <SettingsView
                  scanlinesEnabled={scanlinesEnabled}
                  onToggleScanlines={setScanlinesEnabled}
                />
              )}
            </div>
          </ErrorBoundary>
        </main>

        {/* Right Telemetry Diagnostics Panel */}
        <RightPanel telemetry={telemetry} />
      </div>

      {/* Bottom Command Omnibar & Voice Controller */}
      <BottomCommandBar
        onSendMessage={handleSendMessage}
        coreState={coreState}
        onToggleVoice={handleToggleVoice}
        isVoiceActive={isVoiceActive}
        micLevel={micLevel}
        onStopSpeaking={() => {
          stopSpeaking();
          setCoreState('idle');
        }}
      />

      <ActionApprovalModal
        prompt={pendingApproval}
        onApprove={(id) => {
          setPendingApproval(null);
          window.jarvisAPI?.respondActionApproval?.(id, true).catch(() => {});
        }}
        onReject={(id) => {
          setPendingApproval(null);
          window.jarvisAPI?.respondActionApproval?.(id, false).catch(() => {});
        }}
      />
    </div>
  );
};
export default App;
