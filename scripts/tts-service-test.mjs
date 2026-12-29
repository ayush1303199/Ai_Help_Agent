import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const {
  DEFAULT_GEMINI_TTS_MODEL,
  DEFAULT_GEMINI_TTS_VOICE,
  GEMINI_TTS_VOICES,
  synthesizeGeminiSpeech,
} = await import('../src/audio/ttsService.ts');

const originalFetch = globalThis.fetch;

try {
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return new Response(
      JSON.stringify({
        audioBase64: 'UklGRg==',
        mimeType: 'audio/wav',
        model: DEFAULT_GEMINI_TTS_MODEL,
        voice: 'Fola',
      }),
      { status: 200 },
    );
  };

  const result = await synthesizeGeminiSpeech({
    text: 'Here is a concise explanation of event loops.',
    voice: 'Fola',
    endpoint: 'http://localhost:3001/api/tts',
  });

  assert.equal(request.url, 'http://localhost:3001/api/tts');
  assert.equal(request.options.method, 'POST');
  assert.deepEqual(JSON.parse(request.options.body), {
    text: 'Here is a concise explanation of event loops.',
    voice: 'Fola',
    style: 'clear, natural, and conversational',
    model: DEFAULT_GEMINI_TTS_MODEL,
  });
  assert.deepEqual(result, {
    audioBase64: 'UklGRg==',
    mimeType: 'audio/wav',
    model: DEFAULT_GEMINI_TTS_MODEL,
    voice: 'Fola',
  });
  assert.ok(GEMINI_TTS_VOICES.includes(DEFAULT_GEMINI_TTS_VOICE));

  globalThis.fetch = async () => new Response(
    JSON.stringify({
      error: 'No enabled Gemini provider with an API key is configured for Read Aloud.',
      classification: 'TTS_PROVIDER_UNAVAILABLE',
    }),
    { status: 503 },
  );

  await assert.rejects(
    () => synthesizeGeminiSpeech({
      text: 'Hello',
      endpoint: 'http://localhost:3001/api/tts',
    }),
    (error) => error.status === 503 && error.classification === 'TTS_PROVIDER_UNAVAILABLE',
  );

  await assert.rejects(
    () => synthesizeGeminiSpeech({
      text: '   ',
      endpoint: 'http://localhost:3001/api/tts',
    }),
    (error) => error.classification === 'TTS_BAD_REQUEST',
  );
} finally {
  globalThis.fetch = originalFetch;
}

const projectRoot = process.cwd();
const backendTtsSource = fs.readFileSync(path.join(projectRoot, 'server', 'src', 'tts_service.py'), 'utf8');
const backendIndexSource = fs.readFileSync(path.join(projectRoot, 'server', 'src', 'index.py'), 'utf8');
const answerViewSource = fs.readFileSync(path.join(projectRoot, 'src', 'ui', 'AnswerSessionView.tsx'), 'utf8');

assert.match(backendTtsSource, /gemini-3\.8-flash-lite-tts/);
assert.match(backendTtsSource, /v1beta/);
assert.match(backendTtsSource, /speech_metadata/);
assert.match(backendTtsSource, /speech_config/);
assert.match(backendIndexSource, /@app\.post\("\/api\/tts"\)/);
assert.match(answerViewSource, /synthesizeGeminiSpeech/);
assert.match(answerViewSource, /Read aloud/);

console.log(JSON.stringify({
  ttsService: true,
  requestPayload: true,
  responseErrors: true,
  emptyTextGuard: true,
  backendAndUiWiring: true,
}));
