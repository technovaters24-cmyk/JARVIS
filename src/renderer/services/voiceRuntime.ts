import type { VoicePersonalityMode } from '@shared/types';

export interface TtsSpeakOptions {
  mode: VoicePersonalityMode;
  speed: number;
  volume: number;
  muted: boolean;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (reason: string) => void;
}

export interface TtsVoiceDiagnostics {
  available: boolean;
  hasBritishVoice: boolean;
  selectedVoiceName: string | null;
  availableVoiceCount: number;
}

/**
 * Inspects actual installed Chromium/Windows speechSynthesis voices without fabricating British voice support.
 */
export function inspectBrowserTtsVoices(mode: VoicePersonalityMode): TtsVoiceDiagnostics {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return {
      available: false,
      hasBritishVoice: false,
      selectedVoiceName: null,
      availableVoiceCount: 0,
    };
  }

  const voices = window.speechSynthesis.getVoices();
  const british = voices.find((v) => v.lang.toLowerCase().startsWith('en-gb'));
  const usMale = voices.find(
    (v) => v.lang.toLowerCase().startsWith('en-us') && /david|mark|guy|andrew/i.test(v.name)
  );
  const usAny = voices.find((v) => v.lang.toLowerCase().startsWith('en'));

  const chosen =
    mode === 'CINEMATIC'
      ? british || usMale || usAny || voices[0] || null
      : usAny || voices[0] || null;

  return {
    available: true,
    hasBritishVoice: Boolean(british),
    selectedVoiceName: chosen?.name ?? null,
    availableVoiceCount: voices.length,
  };
}

export function stopSpeaking(): void {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

export function speakWithPersonality(text: string, options: TtsSpeakOptions): void {
  if (options.muted || !text.trim()) {
    options.onEnd?.();
    return;
  }

  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    options.onError?.('Web Speech synthesis unavailable.');
    options.onEnd?.();
    return;
  }

  window.speechSynthesis.cancel();
  const cleanText = text.replace(/[`*_#>-]/g, ' ').replace(/\s+/g, ' ').trim();
  const utterance = new SpeechSynthesisUtterance(cleanText);
  const voices = window.speechSynthesis.getVoices();
  const british = voices.find((v) => v.lang.toLowerCase().startsWith('en-gb'));
  const enMale = voices.find((v) => /david|george|ryan|mark/i.test(v.name));
  const enNatural = voices.find((v) => v.lang.toLowerCase().startsWith('en'));

  if (options.mode === 'CINEMATIC') {
    if (british) {
      utterance.voice = british;
      utterance.pitch = 0.96;
    } else if (enMale) {
      utterance.voice = enMale;
      utterance.pitch = 0.9;
    }
    utterance.rate = Math.max(0.75, Math.min(1.5, options.speed * 0.96));
  } else {
    if (enNatural) {
      utterance.voice = enNatural;
    }
    utterance.pitch = 1.0;
    utterance.rate = Math.max(0.75, Math.min(1.5, options.speed * 1.02));
  }

  utterance.volume = Math.max(0, Math.min(1, options.volume));
  utterance.onstart = () => options.onStart?.();
  utterance.onend = () => options.onEnd?.();
  utterance.onerror = () => {
    options.onError?.('Speech synthesis interrupted or failed.');
    options.onEnd?.();
  };

  window.speechSynthesis.speak(utterance);
}

export interface PushToTalkSession {
  stop: () => void;
  cancel: () => void;
}

/**
 * Real microphone push-to-talk capture using MediaRecorder + Web Audio AnalyserNode RMS level meter.
 */
export async function startPushToTalkCapture(callbacks: {
  maxDurationMs?: number;
  onLevel: (rmsNormalized: number) => void;
  onComplete: (audioBytes: Uint8Array, mimeType: string, durationMs: number) => void;
  onError: (message: string) => void;
}): Promise<PushToTalkSession> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone capture API (getUserMedia) unavailable in this environment.');
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });

  const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    ? 'audio/webm;codecs=opus'
    : 'audio/webm';
  const recorder = new MediaRecorder(stream, { mimeType });
  const chunks: Blob[] = [];
  const startedAt = Date.now();
  let cancelled = false;
  let cleanedUp = false;

  const audioCtx = new AudioContext();
  const source = audioCtx.createMediaStreamSource(stream);
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 256;
  source.connect(analyser);
  const dataArray = new Uint8Array(analyser.frequencyBinCount);

  const levelTimer = setInterval(() => {
    analyser.getByteTimeDomainData(dataArray);
    let sumSq = 0;
    for (let i = 0; i < dataArray.length; i++) {
      const norm = (dataArray[i] - 128) / 128;
      sumSq += norm * norm;
    }
    const rms = Math.sqrt(sumSq / dataArray.length);
    callbacks.onLevel(Math.min(1, rms * 3.5));
  }, 60);

  const maxMs = callbacks.maxDurationMs ?? 30000;
  const maxTimer = setTimeout(() => {
    if (recorder.state === 'recording') {
      recorder.stop();
    }
  }, maxMs);

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    clearInterval(levelTimer);
    clearTimeout(maxTimer);
    callbacks.onLevel(0);
    stream.getTracks().forEach((t) => t.stop());
    audioCtx.close().catch(() => {});
  };

  stream.getAudioTracks().forEach((track) => {
    track.onended = () => {
      if (!cleanedUp && recorder.state === 'recording') {
        cancelled = true;
        recorder.stop();
        callbacks.onError('Microphone disconnected during recording.');
      }
    };
  });

  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) {
      chunks.push(ev.data);
    }
  };

  recorder.onerror = () => {
    cleanup();
    callbacks.onError('Microphone recorder encountered an error.');
  };

  recorder.onstop = async () => {
    const durationMs = Date.now() - startedAt;
    cleanup();
    if (cancelled) return;
    const blob = new Blob(chunks, { type: mimeType });
    const buf = new Uint8Array(await blob.arrayBuffer());
    callbacks.onComplete(buf, mimeType, durationMs);
  };

  recorder.start(250);

  return {
    stop: () => {
      if (recorder.state === 'recording') {
        recorder.stop();
      }
    },
    cancel: () => {
      cancelled = true;
      if (recorder.state === 'recording') {
        recorder.stop();
      } else {
        cleanup();
      }
    },
  };
}
