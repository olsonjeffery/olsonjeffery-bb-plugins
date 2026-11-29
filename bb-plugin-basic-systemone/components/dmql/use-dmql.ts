// use-dmql.ts — the Question Library frontend's RPC plumbing: one typed
// client plus a small query hook with manual reload (mutations reload
// explicitly; the library is single-user CRUD, not live data).

import { useCallback, useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { rpcContract } from "@/contract";

export function useDmqlRpc() {
  return useRpc<typeof rpcContract>();
}

export type DmqlRpc = ReturnType<typeof useDmqlRpc>;

interface QueryState<T> {
  data: T | null;
  error: string | null;
  isLoading: boolean;
}

/** Loads once per `key` change; `reload()` re-runs it in place. */
export function useDmqlQuery<T>(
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

/** Read an RPC error down to its message, PluginRpcCallError included. */
export function rpcErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
