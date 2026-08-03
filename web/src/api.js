import { useCallback, useEffect, useRef, useState } from 'react';

async function request(path, { method = 'GET', body } = {}) {
  const response = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });

  const text = await response.text();
  const data = text ? JSON.parse(text) : null;

  if (!response.ok) {
    const error = new Error(data?.error ?? `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return data;
}

export const api = {
  me: () => request('/me'),
  signup: (username, password) => request('/signup', { method: 'POST', body: { username, password } }),
  login: (username, password) => request('/login', { method: 'POST', body: { username, password } }),
  logout: () => request('/logout', { method: 'POST' }),

  machine: () => request('/machine'),
  finances: () => request('/finances'),
  status: () => request('/status'),
  purchase: (row, column) => request('/purchase', { method: 'POST', body: { row, column } }),

  broadcasts: () => request('/broadcasts?limit=20'),
  feed: () => request('/feed?limit=40'),
  grants: () => request('/grants'),
  ledger: () => request('/ledger?limit=60'),
  history: () => request('/history'),
  agent: () => request('/agent'),
  memory: () => request('/memory'),

  leaderboard: () => request('/leaderboard'),
  conversations: () => request('/conversations'),
  newConversation: () => request('/conversations', { method: 'POST' }),
  openConversation: id => request(`/conversations/${id}/select`, { method: 'POST' }),
  deleteConversation: id => request(`/conversations/${id}`, { method: 'DELETE' }),

  chatHistory: conversationId =>
    request(conversationId ? `/chat?conversation=${conversationId}` : '/chat'),
  chat: (message, conversationId) =>
    request('/chat', {
      method: 'POST',
      body: { message, conversation_id: conversationId ?? null },
    }),

  nextDay: () => request('/debug/next-day', { method: 'POST' }),
};

/**
 * Poll an endpoint. Returns `{ data, error, reload }`.
 * Skips the request while the tab is hidden so an idle tab isn't hammering the API.
 */
export function usePoll(fetcher, intervalMs, deps = []) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const reload = useCallback(async () => {
    try {
      setData(await fetcherRef.current());
      setError(null);
    } catch (caught) {
      setError(caught);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    const tick = async () => {
      if (document.hidden) return;
      try {
        const next = await fetcherRef.current();
        if (!cancelled) {
          setData(next);
          setError(null);
        }
      } catch (caught) {
        if (!cancelled) setError(caught);
      }
    };

    tick();
    const timer = setInterval(tick, intervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs, ...deps]);

  return { data, error, reload };
}
