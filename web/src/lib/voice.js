export const VOICE_LANG = 'en-IN';

const MESSAGES = {
  'not-allowed': 'Microphone access was denied. Allow the microphone in your browser settings, or type your question.',
  'service-not-allowed': 'Voice input is not allowed on this browser or device. Type your question instead.',
  'audio-capture': 'No microphone was found. Check that one is connected, or type your question.',
  network: 'Voice input needs a network connection. Check your connection or type your question.',
  'no-speech': 'No speech was heard. Press the microphone and try again, or type your question.',
  aborted: 'Voice input was stopped before it finished. Press the microphone to try again.',
};

/** Pure: map a SpeechRecognition error code to a readable message. */
export function voiceErrorMessage(code) {
  return MESSAGES[code] ?? 'Voice input failed. Type your question instead.';
}

/** Returns the SpeechRecognition constructor, or null when unsupported. */
export function getRecognitionCtor(win = typeof window === 'undefined' ? undefined : window) {
  return win?.SpeechRecognition ?? win?.webkitSpeechRecognition ?? null;
}

export function isVoiceSupported(win) {
  return getRecognitionCtor(win) !== null;
}

/**
 * Start a one-shot recognition. Callbacks: onResult(text), onError(code), onEnd().
 * Returns { stop() }, or null when unsupported. `Ctor` is injectable for tests.
 */
export function startRecognition({ onResult, onError, onEnd, Ctor = getRecognitionCtor(), lang = VOICE_LANG }) {
  if (!Ctor) return null;
  const rec = new Ctor();
  rec.lang = lang;
  rec.interimResults = false;
  rec.continuous = false;
  rec.maxAlternatives = 1;
  rec.onresult = (ev) => {
    const parts = [];
    for (let i = 0; i < (ev?.results?.length ?? 0); i += 1) parts.push(ev.results[i]?.[0]?.transcript ?? '');
    const text = parts.join(' ').replace(/\s+/g, ' ').trim();
    if (text) onResult?.(text);
  };
  rec.onerror = (ev) => onError?.(ev?.error ?? 'unknown');
  rec.onend = () => onEnd?.();
  try {
    rec.start();
  } catch {
    onError?.('aborted');
    onEnd?.();
    return null;
  }
  return {
    stop() {
      try {
        rec.stop();
      } catch {
        /* already stopped */
      }
    },
  };
}
