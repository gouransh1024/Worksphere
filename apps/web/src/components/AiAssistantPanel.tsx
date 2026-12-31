'use client';

import { Sparkles, ThumbsDown, ThumbsUp, XCircle } from 'lucide-react';
import { useRef, useState } from 'react';
import { apiRequest, getApiBaseUrl } from '@/lib/apiClient';
import type { AiCitation, AiQueryResponse } from '@/lib/types';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  citations?: AiCitation[];
  confidence?: number;
  advisoryNotice?: string;
  feedback?: 'up' | 'down';
}

interface AiAssistantPanelProps {
  token: string;
  aiEnabled: boolean;
  onSelectCitation: (sourceId: string) => void;
}

export function AiAssistantPanel({
  token,
  aiEnabled,
  onSelectCitation,
}: AiAssistantPanelProps) {
  const [question, setQuestion] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [conversationId] = useState(() => `conv-${Date.now()}`);
  const [correctionForId, setCorrectionForId] = useState<string | null>(null);
  const [correctionText, setCorrectionText] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  const submitQuestion = async () => {
    const trimmed = question.trim();
    if (!trimmed || isStreaming) return;

    setErrorMsg(null);
    const userMsg: ChatMessage = { id: `u-${Date.now()}`, role: 'user', text: trimmed };
    const assistantId = `a-${Date.now()}`;
    setMessages((prev) => [...prev, userMsg, { id: assistantId, role: 'assistant', text: '' }]);
    setQuestion('');
    setIsStreaming(true);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const response = await fetch(`${getApiBaseUrl()}/api/v1/ai/query/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ question: trimmed }),
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        const errPayload = await response.json().catch(() => ({}));
        throw new Error(errPayload?.error?.message ?? `AI request failed (${response.status})`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';

        for (const frame of frames) {
          const lines = frame.split('\n');
          const eventLine = lines.find((l) => l.startsWith('event:'));
          const dataLine = lines.find((l) => l.startsWith('data:'));
          if (!eventLine || !dataLine) continue;

          const eventName = eventLine.replace('event:', '').trim();
          const data = JSON.parse(dataLine.replace('data:', '').trim()) as Record<string, unknown>;

          if (eventName === 'delta' && typeof data.delta === 'string') {
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, text: m.text + data.delta } : m)),
            );
          } else if (eventName === 'done') {
            const donePayload = data as unknown as AiQueryResponse;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      id: donePayload.messageId ?? assistantId,
                      text: donePayload.answer,
                      citations: donePayload.citations,
                      confidence: donePayload.confidence,
                      advisoryNotice: donePayload.advisoryNotice,
                    }
                  : m,
              ),
            );
          } else if (eventName === 'error') {
            throw new Error(String(data.message ?? 'Streaming error'));
          }
        }
      }
    } catch (err) {
      if (controller.signal.aborted) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId ? { ...m, text: m.text || '[Request cancelled by user]' } : m,
          ),
        );
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'AI assistant is currently unreachable');
        setMessages((prev) => prev.filter((m) => m.id !== assistantId));
      }
    } finally {
      setIsStreaming(false);
      abortRef.current = null;
    }
  };

  const sendFeedback = async (messageId: string, rating: 'up' | 'down', correction?: string) => {
    try {
      await apiRequest('/api/v1/ai/feedback', {
        method: 'POST',
        token,
        body: {
          conversationId,
          messageId,
          rating,
          ...(correction ? { correctionText: correction } : {}),
        },
      });
      setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, feedback: rating } : m)));
      setCorrectionForId(null);
      setCorrectionText('');
    } catch {
      setErrorMsg('Failed to submit feedback');
    }
  };

  return (
    <aside
      aria-label="WorkSphere AI Assistant"
      className="flex h-full flex-col rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
    >
      <div className="flex items-center justify-between border-b border-slate-200 pb-3">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-blue-700" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-slate-900">WorkSphere AI Assistant</h2>
        </div>
        <span
          className={`rounded-full px-2 py-0.5 text-xs font-medium ${
            aiEnabled ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800'
          }`}
        >
          {aiEnabled ? 'Grounded RAG' : 'Disabled'}
        </span>
      </div>

      {!aiEnabled && (
        <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          AI Assistant is disabled by administrator flag. Core project management workflows remain 100% operational.
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="mt-3 rounded-md border border-red-200 bg-red-50 p-2.5 text-xs text-red-800">
          {errorMsg}
        </div>
      )}

      <div className="my-3 flex-1 space-y-3 overflow-y-auto pr-1" style={{ maxHeight: '420px' }}>
        {messages.length === 0 && (
          <p className="text-xs text-slate-500">
            Ask about tasks, blockers, optimistic locking, or milestones. Answers are strictly scoped to your tenant and role.
          </p>
        )}
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`rounded-lg p-3 text-xs ${
              msg.role === 'user'
                ? 'ml-6 bg-blue-700 text-white'
                : 'mr-2 border border-slate-200 bg-slate-50 text-slate-800'
            }`}
          >
            <p className="whitespace-pre-wrap leading-relaxed">{msg.text || '...'}</p>

            {msg.citations && msg.citations.length > 0 && (
              <div className="mt-2 border-t border-slate-200 pt-2">
                <p className="mb-1 text-[11px] font-semibold text-slate-600">
                  Authorized Sources (Confidence: {Math.round((msg.confidence ?? 0) * 100)}%):
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {msg.citations.map((cit) => (
                    <button
                      key={cit.sourceId}
                      type="button"
                      title={`${cit.sourceType}: ${cit.title}`}
                      onClick={() => onSelectCitation(cit.sourceId)}
                      className="max-w-full truncate rounded border border-blue-200 bg-blue-50 px-2 py-0.5 text-left text-[11px] font-medium text-blue-800 hover:bg-blue-100"
                    >
                      {cit.sourceType}: {cit.title}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {msg.role === 'assistant' && msg.text && (
              <div className="mt-2 flex items-center justify-between border-t border-slate-200 pt-2">
                <span className="text-[10px] text-slate-500">
                  {msg.advisoryNotice ?? 'Advisory AI response'}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label="Thumbs up"
                    aria-pressed={msg.feedback === 'up'}
                    onClick={() => void sendFeedback(msg.id, 'up')}
                    className={`rounded p-1 ${msg.feedback === 'up' ? 'bg-emerald-100 text-emerald-700' : 'text-slate-500 hover:bg-slate-200'}`}
                  >
                    <ThumbsUp className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label="Thumbs down"
                    aria-pressed={msg.feedback === 'down'}
                    onClick={() => setCorrectionForId(msg.id)}
                    className={`rounded p-1 ${msg.feedback === 'down' ? 'bg-red-100 text-red-700' : 'text-slate-500 hover:bg-slate-200'}`}
                  >
                    <ThumbsDown className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}

            {correctionForId === msg.id && (
              <div className="mt-2 space-y-2 border-t border-slate-200 pt-2">
                <label htmlFor={`corr-${msg.id}`} className="block text-[11px] font-medium text-slate-700">
                  Correction note (optional):
                </label>
                <input
                  id={`corr-${msg.id}`}
                  type="text"
                  value={correctionText}
                  onChange={(e) => setCorrectionText(e.target.value)}
                  className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void sendFeedback(msg.id, 'down', correctionText)}
                    className="rounded bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-white"
                  >
                    Submit Feedback
                  </button>
                  <button
                    type="button"
                    onClick={() => setCorrectionForId(null)}
                    className="rounded border border-slate-300 px-2.5 py-1 text-[11px]"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submitQuestion();
        }}
        className="space-y-2 border-t border-slate-200 pt-3"
      >
        <label htmlFor="ai-question-input" className="block text-xs font-medium text-slate-700">
          Ask WorkSphere AI
        </label>
        <textarea
          id="ai-question-input"
          rows={2}
          disabled={!aiEnabled}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submitQuestion();
            }
          }}
          placeholder="e.g. Which tasks require optimistic locking?"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs disabled:bg-slate-100"
        />
        <div className="flex gap-2">
          <button
            type="submit"
            disabled={!aiEnabled || isStreaming || !question.trim()}
            className="flex-1 rounded-md bg-blue-700 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
          >
            {isStreaming ? 'Streaming...' : 'Ask AI'}
          </button>
          {isStreaming && (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              className="inline-flex items-center gap-1 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs font-medium text-red-700"
            >
              <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
              Cancel
            </button>
          )}
        </div>
      </form>
    </aside>
  );
}
