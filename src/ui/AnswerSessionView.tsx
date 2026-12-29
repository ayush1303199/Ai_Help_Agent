import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Square, Volume2 } from 'lucide-react';
import { renderAnswerMarkdown } from './answerMarkdown';
import {
  base64ToAudioBlobUrl,
  DEFAULT_GEMINI_TTS_VOICE,
  GEMINI_TTS_VOICES,
  synthesizeGeminiSpeech,
  type GeminiTtsVoice,
} from '../audio/ttsService';

interface AnswerSegment {
  question: string;
  answer: string;
}

interface AnswerSessionViewProps {
  lastQuestion: string;
  lastAnswer: string;
  answeredSegments: AnswerSegment[];
}

export function AnswerSessionView({ lastQuestion, lastAnswer, answeredSegments }: AnswerSessionViewProps) {
  const [selectedVoice, setSelectedVoice] = useState<GeminiTtsVoice>(DEFAULT_GEMINI_TTS_VOICE);
  const [loadingIndex, setLoadingIndex] = useState<number | null>(null);
  const [playingIndex, setPlayingIndex] = useState<number | null>(null);
  const [ttsError, setTtsError] = useState('');

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const stopPlayback = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = '';
      audioRef.current = null;
    }
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    setLoadingIndex(null);
    setPlayingIndex(null);
  }, []);

  useEffect(() => () => stopPlayback(), [stopPlayback]);

  const handleReadAloud = useCallback(async (index: number, answerText: string) => {
    if (playingIndex === index || loadingIndex === index) {
      stopPlayback();
      return;
    }

    stopPlayback();
    setTtsError('');
    setLoadingIndex(index);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const result = await synthesizeGeminiSpeech({
        text: answerText,
        voice: selectedVoice,
        signal: controller.signal,
      });

      if (controller.signal.aborted) return;

      const audioUrl = base64ToAudioBlobUrl(result.audioBase64, result.mimeType);
      objectUrlRef.current = audioUrl;
      const audio = new Audio(audioUrl);
      audioRef.current = audio;

      audio.onended = () => {
        if (audioRef.current === audio) {
          stopPlayback();
        }
      };
      audio.onerror = () => {
        if (audioRef.current === audio) {
          stopPlayback();
          setTtsError('Could not play synthesized audio.');
        }
      };

      setLoadingIndex(null);
      setPlayingIndex(index);
      await audio.play();
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      stopPlayback();
      setTtsError(error instanceof Error ? error.message : 'Failed to synthesize speech.');
    }
  }, [loadingIndex, playingIndex, selectedVoice, stopPlayback]);

  const latestAnsweredSegment = answeredSegments[answeredSegments.length - 1];
  const latestIsInHistory = latestAnsweredSegment
    && latestAnsweredSegment.question === lastQuestion
    && latestAnsweredSegment.answer === lastAnswer;
  const conversation = latestIsInHistory || !lastQuestion
    ? answeredSegments
    : [...answeredSegments, { question: lastQuestion, answer: lastAnswer }];
  const displayedConversation = [...conversation].reverse();

  if (displayedConversation.length === 0) return null;

  return (
    <section aria-label="Meeting questions and answers" className="flex-1 rounded-2xl border border-emerald-500/20 bg-slate-900/80 p-4 shadow-xl sm:p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Questions &amp; answers</p>
        <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
          <span>Gemini Voice</span>
          <select
            aria-label="Gemini Read Aloud voice"
            value={selectedVoice}
            onChange={(event) => setSelectedVoice(event.target.value as GeminiTtsVoice)}
            className="rounded-md border border-slate-700 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80"
          >
            {GEMINI_TTS_VOICES.map((voice) => (
              <option key={voice} value={voice}>
                {voice}
              </option>
            ))}
          </select>
        </label>
      </div>
      {ttsError && (
        <p role="alert" className="mb-3 rounded-lg border border-rose-500/30 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
          {ttsError}
        </p>
      )}
      <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
        {displayedConversation.map((segment, index) => {
          const isLoading = loadingIndex === index;
          const isPlaying = playingIndex === index;
          return (
            <article key={`${segment.question}-${index}`} className="rounded-xl border border-slate-700/80 bg-slate-950/50 p-4">
              <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-sky-300">Question</p>
              <p className="text-sm leading-relaxed text-slate-200">{segment.question}</p>
              {segment.answer && (
                <>
                  <div className="mb-1 mt-4 flex items-center justify-between gap-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-300">Answer</p>
                    <button
                      type="button"
                      onClick={() => void handleReadAloud(index, segment.answer)}
                      aria-label={isPlaying || isLoading ? 'Stop reading answer' : 'Read answer aloud with Gemini'}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900/90 px-2 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:border-emerald-500/40 hover:text-emerald-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/80"
                    >
                      {isLoading ? (
                        <>
                          <Loader2 className="h-3 w-3 animate-spin" />
                          <span>Synthesizing</span>
                        </>
                      ) : isPlaying ? (
                        <>
                          <Square className="h-3 w-3 fill-current" />
                          <span>Stop</span>
                        </>
                      ) : (
                        <>
                          <Volume2 className="h-3 w-3" />
                          <span>Read aloud</span>
                        </>
                      )}
                    </button>
                  </div>
                  <div className="space-y-3 text-base leading-relaxed text-slate-100">{renderAnswerMarkdown(segment.answer)}</div>
                </>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
