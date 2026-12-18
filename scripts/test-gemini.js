import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { resolveDubbingMode, resolveDubbingProviders } from '../backend/dubbing-modes.js';
import { translateGemini, synthesizeGeminiSpeech, wavFromGeminiParts, resolveGeminiVoice } from '../backend/gemini-audio.js';
import { createApiSettingsHandler, loadPanelApiKey } from '../backend/api-settings.js';

const request = (body, headers = {}) => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
  method: 'POST', headers: { host: '127.0.0.1:18789', 'content-type': 'application/json', 'x-yld-settings': '1', ...headers },
});

test('gemini modes choose gemini translation without changing the original four modes', () => {
  assert.deepEqual(resolveDubbingMode('gemini-local'), { translationProvider: 'gemini', ttsProvider: 'supertonic3' });
  assert.deepEqual(resolveDubbingMode('gemini'), { translationProvider: 'gemini', ttsProvider: 'gemini' });
  assert.equal(resolveDubbingMode('local').translationProvider, 'ollama');
  assert.equal(resolveGeminiVoice({ voice: 'Puck' }), 'Puck');
  assert.equal(resolveGeminiVoice({ voice: 'auto' }), 'Kore');
  assert.deepEqual(resolveDubbingProviders({ mode: 'gpt' }), { translationProvider: 'openai', ttsProvider: 'openai-realtime' });
  assert.deepEqual(resolveDubbingProviders({ mode: 'local', translationProvider: 'gemini', ttsProvider: 'openai-realtime' }), { translationProvider: 'gemini', ttsProvider: 'openai-realtime' });
});

test('gemini translation reads only the caption text and voice wraps PCM as wav', async () => {
  const seen = [];
  const fetchImpl = async (_url, options) => {
    seen.push(JSON.parse(options.body));
    assert.equal(options.headers['x-goog-api-key'], 'AQ.fixtureGeminiKey0123456789abcd');
    const audio = seen.length > 1;
    return new Response(JSON.stringify(audio ? {
      candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.from([1, 0, 2, 0, 3, 0, 4, 0]).toString('base64') } }] } }],
    } : {
      candidates: [{ content: { parts: [{ text: '앞으로 움직입니다.' }] } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const translated = await translateGemini([{ index: 0, start: 0, end: 2, text: 'Move forward.' }], { targetLang: 'ko' }, {}, {
    fetchImpl, apiKey: 'AQ.fixtureGeminiKey0123456789abcd',
  });
  assert.equal(translated.get(0), '앞으로 움직입니다.');
  assert.match(seen[0].systemInstruction.parts[0].text, /ONLY the translation/);
  const dir = await mkdtemp(path.join(tmpdir(), 'yld-gemini-'));
  try {
    const output = path.join(dir, 'line.wav');
    const voice = await synthesizeGeminiSpeech({ text: '앞으로 움직입니다.', settings: { voice: 'Kore', targetLang: 'ko' }, outputPath: output }, {
      fetchImpl, apiKey: 'AQ.fixtureGeminiKey0123456789abcd',
    });
    assert.equal(seen.at(-1).contents[0].parts[0].text, '앞으로 움직입니다.');
    assert.equal(seen.at(-1).generationConfig.speechConfig.languageCode, 'ko-KR');
    const wav = await readFile(output);
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.ok(voice.duration > 0);
    assert.equal(voice.voiceId, 'Kore');
  } finally { await rm(dir, { recursive: true, force: true }); }
  assert.equal(wavFromGeminiParts([]), null);
});

test('gemini key save keeps an existing OpenAI key and never returns the secret', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'yld-gemini-key-'));
  const filename = path.join(dir, '.env.panel.local');
  const env = {};
  const geminiKey = 'AQ.fixtureGeminiKey0123456789abcd';
  const openaiKey = 'sk-fixture-only-not-a-real-api-key';
  try {
    const handler = createApiSettingsHandler({ filename, env, testConnection: async () => ({ ok: true }), testGemini: async () => ({ ok: true, translatedText: '한국어' }) });
    await handler(request({ action: 'save', key: openaiKey }));
    const saved = await handler(request({ action: 'save', provider: 'gemini', key: geminiKey }));
    assert.equal(saved.configured, true);
    assert.equal(saved.geminiConfigured, true);
    assert.ok(!JSON.stringify(saved).includes(geminiKey));
    assert.equal(env.OPENAI_API_KEY, openaiKey);
    assert.equal(env.GEMINI_API_KEY, geminiKey);
    const restarted = {};
    await loadPanelApiKey(filename, restarted);
    assert.equal(restarted.GEMINI_API_KEY, geminiKey);
    assert.equal(restarted.OPENAI_API_KEY, openaiKey);
    await handler(request({ action: 'delete', provider: 'gemini' }));
    assert.equal(env.GEMINI_API_KEY, '');
    assert.equal(env.OPENAI_API_KEY, openaiKey);
    await assert.rejects(handler(request({ action: 'save', provider: 'gemini', key: 'not-a-key' })), /형식/);
    await assert.rejects(handler(request({ action: 'test', provider: 'gemini' })), /먼저 저장/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
