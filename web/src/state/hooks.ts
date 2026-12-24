/** Chargement des listes paginées, relues en silence quand le serveur signale un changement. */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Page } from '@courrier/shared';
import { errorMessage } from '../api/errors';

export interface ListState<T> {
  items: T[];
  total: number;
  nextCursor: string | null;
  status: 'loading' | 'ready' | 'error';
  /** Rechargement en cours alors que des éléments sont déjà affichés. */
  refreshing: boolean;
  loadingMore: boolean;
  error: string | null;
}

export const PAGE_SIZE = 60;

function emptyList<T>(): ListState<T> {
  return { items: [], total: 0, nextCursor: null, status: 'loading', refreshing: false, loadingMore: false, error: null };
}

/**
 * @param key      identifie la requête ; un changement repart de zéro
 * @param version  compteur d'invalidation ; un changement relit sans vider la liste
 */
export function usePagedList<T>(
  key: string | null,
  fetchPage: (cursor: string | undefined, limit: number) => Promise<Page<T>>,
  version: number,
) {
  const [state, setState] = useState<ListState<T>>(emptyList);
  const [tick, setTick] = useState(0);
  const loadedKey = useRef<string | null>(null);
  const loadedCount = useRef(0);
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;

  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    const fresh = loadedKey.current !== key;
    setState((s) => (fresh && s.items.length === 0 ? { ...s, status: 'loading', error: null } : { ...s, refreshing: true }));
    const limit = fresh ? PAGE_SIZE : Math.max(PAGE_SIZE, loadedCount.current);
    const timer = setTimeout(
      () => {
        fetchRef
          .current(undefined, Math.min(200, limit))
          .then((page) => {
            if (cancelled) return;
            loadedKey.current = key;
            loadedCount.current = page.items.length;
            setState({
              items: page.items,
              total: page.total ?? page.items.length,
              nextCursor: page.nextCursor,
              status: 'ready',
              refreshing: false,
              loadingMore: false,
              error: null,
            });
          })
          .catch((error: unknown) => {
            if (cancelled) return;
            setState((s) => ({ ...s, status: s.items.length > 0 && !fresh ? 'ready' : 'error', refreshing: false, error: errorMessage(error) }));
          });
      },
      fresh ? 0 : 120,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key, version, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);

  const loadMore = useCallback(() => {
    setState((s) => {
      if (!s.nextCursor || s.loadingMore) return s;
      const cursor = s.nextCursor;
      fetchRef
        .current(cursor, PAGE_SIZE)
        .then((page) => {
          setState((cur) => {
            if (cur.nextCursor !== cursor) return cur;
            const items = [...cur.items, ...page.items];
            loadedCount.current = items.length;
            return { ...cur, items, nextCursor: page.nextCursor, loadingMore: false };
          });
        })
        .catch((error: unknown) => setState((cur) => ({ ...cur, loadingMore: false, error: errorMessage(error) })));
      return { ...s, loadingMore: true };
    });
  }, []);

  /** Retire tout de suite des éléments de la liste affichée (action optimiste). */
  const removeLocal = useCallback((predicate: (item: T) => boolean) => {
    setState((s) => ({ ...s, items: s.items.filter((item) => !predicate(item)) }));
  }, []);

  return { ...state, reload, loadMore, removeLocal };
}

/** Charge une valeur, la relit quand `version` change. */
export function useLoaded<T>(key: string | null, load: () => Promise<T>, version: number) {
  const [state, setState] = useState<{ data: T | null; status: 'loading' | 'ready' | 'error'; error: string | null }>({
    data: null,
    status: 'loading',
    error: null,
  });
  const [tick, setTick] = useState(0);
  const loadedKey = useRef<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    const fresh = loadedKey.current !== key;
    if (fresh) setState({ data: null, status: 'loading', error: null });
    const timer = setTimeout(
      () => {
        loadRef
          .current()
          .then((data) => {
            if (cancelled) return;
            loadedKey.current = key;
            setState({ data, status: 'ready', error: null });
          })
          .catch((error: unknown) => {
            if (cancelled) return;
            setState((s) => (s.data !== null && !fresh ? s : { data: null, status: 'error', error: errorMessage(error) }));
          });
      },
      fresh ? 0 : 100,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key, version, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, reload };
}

/** Vrai à partir de 900 px de large : liste et lecture côte à côte. */
export function useWide(): boolean {
  const query = '(min-width: 900px)';
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setWide(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return wide;
}
