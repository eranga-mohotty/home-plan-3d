import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type AutosaveStatus = "idle" | "dirty" | "saving" | "saved" | "error";

export interface UseAutosaveOptions<T> {
  value: T;
  onSave: (value: T, signal: AbortSignal) => Promise<void>;
  delayMs?: number;
  enabled?: boolean;
  resetKey?: string | number;
  serializeKey?: (value: T) => string;
}

export interface UseAutosaveResult {
  status: AutosaveStatus;
  errorMessage: string | null;
  saveNow: () => Promise<void>;
}

const DEFAULT_AUTOSAVE_DELAY_MS = 600;

function defaultSerializeKey<T>(value: T): string {
  return JSON.stringify(value) ?? "";
}

function isAbortError(error: unknown, signal: AbortSignal): boolean {
  return (
    signal.aborted ||
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

export function useAutosave<T>(options: UseAutosaveOptions<T>): UseAutosaveResult {
  const {
    value,
    onSave,
    delayMs = DEFAULT_AUTOSAVE_DELAY_MS,
    enabled = true,
    resetKey,
    serializeKey,
  } = options;

  const [status, setStatus] = useState<AutosaveStatus>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const currentKey = useMemo(
    () => (serializeKey ?? defaultSerializeKey)(value),
    [serializeKey, value],
  );

  const mountedRef = useRef(true);
  const onSaveRef = useRef(onSave);
  const latestValueRef = useRef(value);
  const latestKeyRef = useRef(currentKey);
  const lastSavedKeyRef = useRef(currentKey);
  const prevResetKeyRef = useRef(resetKey);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const activeSeqRef = useRef(0);
  const statusRef = useRef<AutosaveStatus>("idle");

  useEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);

  useEffect(() => {
    latestValueRef.current = value;
    latestKeyRef.current = currentKey;
  }, [value, currentKey]);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  const clearScheduledTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const abortInFlight = useCallback(() => {
    if (controllerRef.current) {
      controllerRef.current.abort();
      controllerRef.current = null;
    }
  }, []);

  const runSave = useCallback(async () => {
    clearScheduledTimer();
    if (!enabled || !mountedRef.current) {
      return;
    }

    const keyToSave = latestKeyRef.current;
    const valueToSave = latestValueRef.current;
    if (keyToSave === lastSavedKeyRef.current && statusRef.current !== "error") {
      return;
    }

    abortInFlight();
    const controller = new AbortController();
    controllerRef.current = controller;
    const seq = activeSeqRef.current + 1;
    activeSeqRef.current = seq;

    setStatus("saving");
    setErrorMessage(null);

    try {
      await onSaveRef.current(valueToSave, controller.signal);
      if (!mountedRef.current || seq !== activeSeqRef.current || controller.signal.aborted) {
        return;
      }
      controllerRef.current = null;
      lastSavedKeyRef.current = keyToSave;
      if (latestKeyRef.current === keyToSave) {
        setStatus("saved");
      } else {
        setStatus("dirty");
      }
    } catch (error) {
      if (
        !mountedRef.current ||
        seq !== activeSeqRef.current ||
        isAbortError(error, controller.signal)
      ) {
        return;
      }
      controllerRef.current = null;
      setErrorMessage(error instanceof Error ? error.message : "Failed to save changes");
      setStatus("error");
    }
  }, [abortInFlight, clearScheduledTimer, enabled]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeSeqRef.current += 1;
      clearScheduledTimer();
      abortInFlight();
    };
  }, [abortInFlight, clearScheduledTimer]);

  useEffect(() => {
    if (Object.is(prevResetKeyRef.current, resetKey)) {
      return;
    }
    prevResetKeyRef.current = resetKey;
    activeSeqRef.current += 1;
    clearScheduledTimer();
    abortInFlight();
    lastSavedKeyRef.current = currentKey;
    setErrorMessage(null);
    setStatus("idle");
  }, [abortInFlight, clearScheduledTimer, currentKey, resetKey]);

  useEffect(() => {
    if (!enabled) {
      clearScheduledTimer();
      return;
    }
    if (currentKey === lastSavedKeyRef.current) {
      return;
    }

    setStatus("dirty");
    setErrorMessage(null);
    clearScheduledTimer();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void runSave();
    }, delayMs);

    return clearScheduledTimer;
  }, [clearScheduledTimer, currentKey, delayMs, enabled, runSave]);

  return {
    status,
    errorMessage,
    saveNow: runSave,
  };
}
