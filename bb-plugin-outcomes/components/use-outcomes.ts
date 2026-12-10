// use-outcomes.ts — the Outcomes frontend's RPC plumbing: one typed client
// plus a small query hook with manual reload, mirroring the Question
// Library's pattern.

import { useCallback, useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "@/contract.js";

export function useOutcomesRpc() {
  return useRpc<typeof rpcContract>();
}

export type OutcomesRpc = ReturnType<typeof useOutcomesRpc>;

export interface QueryState<T> {
  data: T | null;
  error: string | null;
  isLoading: boolean;
}

/** Loads once per `key` change; `reload()` re-runs it in place. */
export function useOutcomesQuery<T>(
  load: () => Promise<T>,
  key: string,
): QueryState<T> & { reload: () => void } {
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<QueryState<T>>({
    data: null,
    error: null,
    isLoading: true,
  });

  const reload = useCallback(() => {
    setNonce((current) => current + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setState((current) => ({ ...current, isLoading: true }));
    load().then(
      (data) => {
        if (cancelled) return;
        setState({ data, error: null, isLoading: false });
      },
      (error: unknown) => {
        if (cancelled) return;
        setState({
          data: null,
          error: error instanceof Error ? error.message : String(error),
          isLoading: false,
        });
      },
    );
    return () => {
      cancelled = true;
    };
    // `load` is recreated every render; `key` is the real dependency.
  }, [key, nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  return { ...state, reload };
}

export function rpcErrorMessage(error: string | null): string {
  if (error === null) return "";
  try {
    const parsed = JSON.parse(error) as { error?: { message?: string } };
    if (typeof parsed?.error?.message === "string") return parsed.error.message;
  } catch {
    // Plain error text.
  }
  return error;
}
