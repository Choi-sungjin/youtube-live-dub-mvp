export const DUBBING_MODES = Object.freeze({
  local: { translationProvider: 'ollama', ttsProvider: 'supertonic3' },
  'gemma-gpt': { translationProvider: 'ollama', ttsProvider: 'openai-realtime' },
  'gpt-local': { translationProvider: 'openai', ttsProvider: 'supertonic3' },
  gpt: { translationProvider: 'openai', ttsProvider: 'openai-realtime' },
  'gemini-local': { translationProvider: 'gemini', ttsProvider: 'supertonic3' },
  gemini: { translationProvider: 'gemini', ttsProvider: 'gemini' },
});

export function resolveDubbingMode(mode) {
  if (!Object.hasOwn(DUBBING_MODES, mode)) {
    const error = new Error('Unknown dubbing mode. Choose one of the four available modes.');
    error.statusCode = 400;
    throw error;
  }
  return DUBBING_MODES[mode];
}

const TRANSLATION_PROVIDERS = ['ollama', 'zai', 'openai', 'gemini', 'mock'];
const SPEECH_PROVIDERS = ['supertonic3', 'supertone', 'windows-sapi', 'openai-realtime', 'gemini', 'mock-wav'];

// Explicit dropdown choices win over a named preset, so translation and speech can be mixed freely.
export function resolveDubbingProviders(settings = {}) {
  const named = settings.mode == null || settings.mode === '' ? null : resolveDubbingMode(settings.mode);
  const translationProvider = TRANSLATION_PROVIDERS.includes(settings.translationProvider)
    ? settings.translationProvider
    : named?.translationProvider;
  const ttsProvider = SPEECH_PROVIDERS.includes(settings.ttsProvider)
    ? settings.ttsProvider
    : named?.ttsProvider;
  return {
    translationProvider: translationProvider || 'ollama',
    ttsProvider: ttsProvider || 'supertonic3',
  };
}
