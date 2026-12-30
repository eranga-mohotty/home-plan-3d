import type { ToolCallLogEntry } from "@hometwin/shared-schemas";
import { type FormEvent, type KeyboardEvent as ReactKeyboardEvent, useEffect, useId, useRef, useState } from "react";
import {
  ApiError,
  type AssistantChatHistoryMessage,
  type AssistantChatRequest,
  type AssistantChatResponse,
  type AssistantProviderId,
} from "../../shared/api";
import "./Assistant.css";

interface ProviderOption {
  value: AssistantProviderId;
  label: string;
  remote: boolean;
}

const PROVIDER_OPTIONS: readonly ProviderOption[] = [
  { value: "fake", label: "Local Demo (Fake)", remote: false },
  { value: "openai_compatible", label: "Local / OpenAI-Compatible", remote: false },
  { value: "gemini", label: "Gemini (Remote)", remote: true },
  { value: "anthropic", label: "Anthropic (Remote)", remote: true },
];

interface UserChatTurn {
  id: string;
  role: "user";
  content: string;
}

interface AssistantChatTurn {
  id: string;
  role: "assistant";
  content: string;
  toolCallLog: ToolCallLogEntry[];
  createdDraftScenarioId: string | null;
  assumptions: string[];
  turnsUsed: number;
  providerName: string;
  isRemote: boolean;
}

type ChatTurn = UserChatTurn | AssistantChatTurn;

interface ChatErrorState {
  code: string | null;
  message: string;
}

export interface AssistantDrawerProps {
  open: boolean;
  projectId: string;
  sendChat: (
    projectId: string,
    input: AssistantChatRequest,
    signal?: AbortSignal,
  ) => Promise<AssistantChatResponse>;
  onInspectScenarioDiff: (draftScenarioId: string) => void | Promise<void>;
  onClose: () => void;
}

function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? "null";
}

function toErrorState(error: unknown): ChatErrorState {
  if (error instanceof ApiError) {
    return { code: error.code, message: error.message };
  }
  return {
    code: null,
    message: error instanceof Error ? error.message : "Assistant request failed.",
  };
}

function ToolAuditCard({ entry }: { entry: ToolCallLogEntry }) {
  const { result } = entry;
  return (
    <details className="ht-asst-tool-card">
      <summary className="ht-asst-tool-summary">
        <span className="ht-asst-tool-name">{entry.toolName}</span>
        <span className="ht-asst-tool-badges">
          {result.warnings.length > 0 && (
            <span className="ht-asst-badge ht-asst-badge-warn">
              {result.warnings.length} warn
            </span>
          )}
          <span className={`ht-asst-badge ${result.ok ? "ht-asst-badge-ok" : "ht-asst-badge-error"}`}>
            {result.ok ? "OK" : "Error"}
          </span>
        </span>
      </summary>
      <div className="ht-asst-tool-body">
        <div>
          <span className="ht-asst-json-label">Inputs</span>
          <pre className="ht-asst-json">
            <code>{formatJson(entry.arguments)}</code>
          </pre>
        </div>
        <div>
          <span className="ht-asst-json-label">Outputs</span>
          <pre className="ht-asst-json">
            <code>{formatJson(result.data ?? null)}</code>
          </pre>
        </div>
        {result.warnings.length > 0 && (
          <div>
            <span className="ht-asst-json-label">Warnings</span>
            <ul className="ht-asst-tool-notes ht-asst-tool-warnings">
              {result.warnings.map((warning, idx) => (
                <li key={idx}>{warning}</li>
              ))}
            </ul>
          </div>
        )}
        {result.errors.length > 0 && (
          <div>
            <span className="ht-asst-json-label">Errors</span>
            <ul className="ht-asst-tool-notes ht-asst-tool-errors">
              {result.errors.map((err, idx) => (
                <li key={idx}>
                  <strong>{err.code}</strong>
                  {err.field ? ` (${err.field})` : ""}: {err.message}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </details>
  );
}

interface AssistantTurnCardProps {
  turn: AssistantChatTurn;
  inspecting: boolean;
  onInspectScenarioDiff: (draftScenarioId: string) => void;
}

function AssistantTurnCard({ turn, inspecting, onInspectScenarioDiff }: AssistantTurnCardProps) {
  const { createdDraftScenarioId } = turn;
  return (
    <article className="ht-asst-turn ht-asst-turn-assistant" aria-label="Assistant message">
      <div className="ht-asst-turn-meta">
        <span>Assistant</span>
        <span className="ht-asst-badge">{turn.providerName}</span>
        <span className={`ht-asst-badge ${turn.isRemote ? "ht-asst-badge-remote" : "ht-asst-badge-local"}`}>
          {turn.isRemote ? "Remote" : "Local"}
        </span>
        <span>
          {turn.turnsUsed} {turn.turnsUsed === 1 ? "turn" : "turns"}
        </span>
      </div>
      <p className="ht-asst-reply">{turn.content}</p>
      {turn.assumptions.length > 0 && (
        <section className="ht-asst-subblock" aria-label="Assumptions">
          <h3 className="ht-asst-subblock-label">Assumptions</h3>
          <ul className="ht-asst-assumptions">
            {turn.assumptions.map((assumption, idx) => (
              <li key={idx} className="ht-asst-assumption-chip">
                {assumption}
              </li>
            ))}
          </ul>
        </section>
      )}
      {turn.toolCallLog.length > 0 && (
        <section className="ht-asst-subblock" aria-label="Tool-call audit log">
          <h3 className="ht-asst-subblock-label">
            Tool-Call Audit Log ({turn.toolCallLog.length})
          </h3>
          <div className="ht-asst-tool-list">
            {turn.toolCallLog.map((entry) => (
              <ToolAuditCard key={entry.id} entry={entry} />
            ))}
          </div>
        </section>
      )}
      {createdDraftScenarioId !== null && (
        <div className="ht-asst-diff-row">
          <button
            type="button"
            className="ht-ws-btn ht-ws-btn-sm ht-asst-btn-diff"
            disabled={inspecting}
            onClick={() => onInspectScenarioDiff(createdDraftScenarioId)}
          >
            {inspecting ? "Loading Diff..." : "Inspect Scenario Diff"}
          </button>
        </div>
      )}
    </article>
  );
}

export function AssistantDrawer({
  open,
  projectId,
  sendChat,
  onInspectScenarioDiff,
  onClose,
}: AssistantDrawerProps) {
  const titleId = useId();
  const providerSelectId = useId();
  const allowRemoteId = useId();
  const promptId = useId();
  const endRef = useRef<HTMLDivElement | null>(null);
  const nextIdRef = useRef(1);

  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [draftPrompt, setDraftPrompt] = useState("");
  const [pendingPrompt, setPendingPrompt] = useState<string | null>(null);
  const [provider, setProvider] = useState<AssistantProviderId>("fake");
  const [allowRemoteAi, setAllowRemoteAi] = useState(false);
  const [busy, setBusy] = useState(false);
  const [inspectingDraftId, setInspectingDraftId] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<ChatErrorState | null>(null);

  const selectedOption = PROVIDER_OPTIONS.find((opt) => opt.value === provider) ?? PROVIDER_OPTIONS[0];
  const remoteNeedsOptIn = Boolean(selectedOption?.remote) && !allowRemoteAi;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (open && typeof endRef.current?.scrollIntoView === "function") {
      endRef.current.scrollIntoView({ block: "end" });
    }
  }, [open, turns.length, pendingPrompt]);

  const submitPrompt = async (): Promise<void> => {
    const trimmed = draftPrompt.trim();
    if (!trimmed || busy) return;
    const history: AssistantChatHistoryMessage[] = turns.map((turn) => ({
      role: turn.role,
      content: turn.content,
    }));
    setBusy(true);
    setPendingPrompt(trimmed);
    setErrorState(null);
    try {
      const response = await sendChat(projectId, {
        message: trimmed,
        history,
        allowRemoteAi,
        provider,
      });
      const userId = `u-${nextIdRef.current++}`;
      const assistantId = `a-${nextIdRef.current++}`;
      setTurns((prev) => [
        ...prev,
        { id: userId, role: "user", content: trimmed },
        {
          id: assistantId,
          role: "assistant",
          content: response.reply,
          toolCallLog: response.toolCallLog,
          createdDraftScenarioId: response.createdDraftScenarioId,
          assumptions: response.assumptions,
          turnsUsed: response.turnsUsed,
          providerName: response.providerName,
          isRemote: response.isRemote,
        },
      ]);
      setDraftPrompt("");
    } catch (error) {
      setErrorState(toErrorState(error));
    } finally {
      setPendingPrompt(null);
      setBusy(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void submitPrompt();
  };

  const handleTextareaKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submitPrompt();
    }
  };

  const handleInspect = (draftScenarioId: string): void => {
    if (inspectingDraftId !== null) return;
    setInspectingDraftId(draftScenarioId);
    setErrorState(null);
    void Promise.resolve(onInspectScenarioDiff(draftScenarioId))
      .catch((error: unknown) => {
        setErrorState(toErrorState(error));
      })
      .finally(() => {
        setInspectingDraftId(null);
      });
  };

  return (
    <aside
      className="ht-asst-drawer"
      role="complementary"
      aria-labelledby={titleId}
      hidden={!open}
    >
      <div className="ht-asst-header">
        <div className="ht-asst-title-group">
          <div className="ht-asst-title-row">
            <h2 id={titleId}>AI Assistant</h2>
            <span className={`ht-asst-badge ${selectedOption?.remote ? "ht-asst-badge-remote" : "ht-asst-badge-local"}`}>
              {selectedOption?.remote ? "Remote" : "Local-first"}
            </span>
          </div>
          <p className="ht-asst-subtitle">Proposes changes in draft scenarios with full tool audit logs.</p>
        </div>
        <div className="ht-asst-header-actions">
          <button
            type="button"
            className="ht-ws-btn ht-ws-btn-sm"
            disabled={turns.length === 0 && errorState === null}
            onClick={() => {
              setTurns([]);
              setErrorState(null);
            }}
          >
            Clear
          </button>
          <button type="button" className="ht-ws-btn ht-ws-btn-sm" aria-label="Close assistant" onClick={onClose}>
            Close
          </button>
        </div>
      </div>

      <div className="ht-asst-privacy">
        <div className="ht-asst-privacy-row">
          <div className="ht-asst-provider-field">
            <label htmlFor={providerSelectId}>Provider</label>
            <select
              id={providerSelectId}
              className="ht-ws-select"
              value={provider}
              disabled={busy}
              onChange={(e) => setProvider(e.target.value as AssistantProviderId)}
            >
              {PROVIDER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <label className="ht-field-check" htmlFor={allowRemoteId}>
            <input
              id={allowRemoteId}
              type="checkbox"
              checked={allowRemoteAi}
              disabled={busy}
              onChange={(e) => setAllowRemoteAi(e.target.checked)}
            />
            <span>Allow Remote AI</span>
          </label>
        </div>
        <p className="ht-asst-privacy-note">
          Remote AI calls are blocked unless &ldquo;Allow Remote AI&rdquo; is enabled. Local providers keep data on your machine.
        </p>
        {remoteNeedsOptIn && (
          <p className="ht-asst-privacy-warn">
            Remote provider selected while opt-in is off; requests will be blocked with ERR_PRIVACY_BLOCKED.
          </p>
        )}
      </div>

      <div className="ht-asst-messages" role="log" aria-live="polite" aria-label="Conversation history">
        {turns.length === 0 && pendingPrompt === null && (
          <div className="ht-asst-empty">
            <strong>Ready for planning requests</strong>
            Ask HomeTwin to inspect room dimensions, check clearances, or draft a renovation option without modifying your approved baseline.
          </div>
        )}
        {turns.map((turn) =>
          turn.role === "user" ? (
            <article key={turn.id} className="ht-asst-turn ht-asst-turn-user" aria-label="User message">
              <div className="ht-asst-turn-meta">You</div>
              <p className="ht-asst-reply">{turn.content}</p>
            </article>
          ) : (
            <AssistantTurnCard
              key={turn.id}
              turn={turn}
              inspecting={inspectingDraftId === turn.createdDraftScenarioId}
              onInspectScenarioDiff={handleInspect}
            />
          ),
        )}
        {pendingPrompt !== null && (
          <>
            <article className="ht-asst-turn ht-asst-turn-user ht-asst-turn-pending" aria-label="Sending user message">
              <div className="ht-asst-turn-meta">You</div>
              <p className="ht-asst-reply">{pendingPrompt}</p>
            </article>
            <div className="ht-asst-loading" role="status">
              Running assistant tools...
            </div>
          </>
        )}
        <div ref={endRef} />
      </div>

      {errorState && (
        <div className="ht-asst-error" role="alert">
          <div>
            {errorState.code && <span className="ht-asst-error-code">{errorState.code}</span>}
            <span>{errorState.message}</span>
          </div>
          <button
            type="button"
            className="ht-ws-btn ht-ws-btn-sm"
            aria-label="Dismiss assistant error"
            onClick={() => setErrorState(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      <form className="ht-asst-composer" onSubmit={handleSubmit}>
        <label htmlFor={promptId} className="ht-asst-sr-only">
          Assistant prompt
        </label>
        <textarea
          id={promptId}
          className="ht-asst-textarea"
          value={draftPrompt}
          disabled={busy}
          placeholder="Ask to propose a pergola draft, inspect dimensions, or check collisions..."
          onChange={(e) => setDraftPrompt(e.target.value)}
          onKeyDown={handleTextareaKeyDown}
        />
        <div className="ht-asst-composer-footer">
          <span className="ht-asst-hint">Enter to send &middot; Shift+Enter for newline</span>
          <button
            type="submit"
            className="ht-ws-btn ht-ws-btn-primary"
            disabled={busy || draftPrompt.trim().length === 0}
          >
            {busy ? "Sending..." : "Send"}
          </button>
        </div>
      </form>
    </aside>
  );
}
