import { runtimeConfig } from '../config/runtimeConfig.ts';

export const GEMINI_TTS_VOICES = ['Kore', 'Fola', 'Puck', 'Aoede', 'Charon'] as const;
export type GeminiTtsVoice = (typeof GEMINI_TTS_VOICES)[number];

export const DEFAULT_GEMINI_TTS_VOICE: GeminiTtsVoice = 'Kore';
export const DEFAULT_GEMINI_TTS_MODEL = 'gemini-3.8-flash-lite-tts';

export interface TtsSynthesisRequest {
  text: string;
  voice?: GeminiTtsVoice;
  style?: string;
  model?: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts';
  endpoint?: string;
  signal?: AbortSignal;
}

export interface TtsSynthesisResponse {
  audioBase64: string;
  mimeType: string;
  model: string;
  voice: string;
}

export async function synthesizeGeminiSpeech({
  text,
  voice = DEFAULT_GEMINI_TTS_VOICE,
  style = 'clear, natural, and conversational',
  model = DEFAULT_GEMINI_TTS_MODEL,
  endpoint = `${runtimeConfig.httpUrl}/api/tts`,
  signal,
}: TtsSynthesisRequest): Promise<TtsSynthesisResponse> {
  const trimmed = text.trim();
  if (!trimmed) {
    throw Object.assign(new Error('Answer text is empty.'), {
      classification: 'TTS_BAD_REQUEST',
    });
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: trimmed,
      voice,
      style,
      model,
    }),
    signal,
  });

  let data: {
    audioBase64?: unknown;
    mimeType?: unknown;
    model?: unknown;
    voice?: unknown;
    error?: string;
    detail?: string;
    classification?: string;
  } = {};

  try {
    data = await response.json();
  } catch {
    data = {};
  }

  if (!response.ok) {
    throw Object.assign(
      new Error(data.error || data.detail || `Speech synthesis failed (${response.status}).`),
      {
        status: response.status,
        classification: data.classification || 'TTS_UNKNOWN',
      },
    );
  }

  if (typeof data.audioBase64 !== 'string' || !data.audioBase64) {
    throw Object.assign(new Error('Gemini TTS response did not contain audio.'), {
      classification: 'TTS_EMPTY_AUDIO',
    });
  }

  return {
    audioBase64: data.audioBase64,
    mimeType: typeof data.mimeType === 'string' && data.mimeType ? data.mimeType : 'audio/wav',
    model: typeof data.model === 'string' && data.model ? data.model : model,
    voice: typeof data.voice === 'string' && data.voice ? data.voice : voice,
  };
}

export function base64ToAudioBlobUrl(audioBase64: string, mimeType = 'audio/wav'): string {
  const binary = atob(audioBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  const blob = new Blob([bytes], { type: mimeType });
  return URL.createObjectURL(blob);
}
