import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

const OPENERS = [
  'Your prices are outrageous and you know it.',
  "I've spent a fortune here. What do I get for loyalty?",
  'Any chance you could stock Energy Drink?',
  'I had a genuinely terrible day. Help me out.',
];

function when(iso) {
  if (!iso) return '';
  const seconds = Math.round((Date.now() - new Date(iso)) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

/**
 * The conversation. Renders either as a standalone panel or, with `inDrawer`,
 * as the body of the side drawer — where it fills the available height.
 *
 * Threads are saved per customer. Starting a new one gives the machine a clean
 * slate for the argument, but not for what it already gave away: the concession
 * ledger is global, so "you already had a freebie today" still applies.
 */
export default function ChatPanel({ user, onActivity, inDrawer = false }) {
  const [conversations, setConversations] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [showHistory, setShowHistory] = useState(false);
  const [memory, setMemory] = useState(null);
  const [showMemory, setShowMemory] = useState(false);
  const [draft, setDraft] = useState('');
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState(null);
  const logRef = useRef(null);

  const refreshList = useCallback(async () => {
    try {
      const data = await api.conversations();
      setConversations(data.conversations ?? []);
    } catch {
      /* the thread list is a convenience; failing to load it is not fatal */
    }
  }, []);

  const refreshMemory = useCallback(async () => {
    try {
      const data = await api.memory();
      setMemory(data.notes ?? []);
    } catch {
      /* likewise */
    }
  }, []);

  // Load the active thread whenever the signed-in customer changes.
  useEffect(() => {
    if (!user) {
      setMessages([]);
      setConversations([]);
      setActiveId(null);
      setMemory(null);
      return;
    }
    let cancelled = false;
    api
      .chatHistory()
      .then(data => {
        if (cancelled) return;
        setMessages(data.messages ?? []);
        setActiveId(data.id ?? null);
      })
      .catch(() => {});
    refreshList();
    refreshMemory();
    return () => {
      cancelled = true;
    };
  }, [user?.id, refreshList, refreshMemory]);

  useEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [messages, waiting]);

  async function send(text) {
    const message = text.trim();
    if (!message || waiting) return;

    setDraft('');
    setError(null);
    setMessages(current => [...current, { role: 'customer', content: message }]);
    setWaiting(true);

    try {
      const data = await api.chat(message, activeId);
      setMessages(current => [...current, { role: 'machine', content: data.reply }]);
      if (data.conversation) setActiveId(data.conversation.id);
      refreshList();
      refreshMemory();
      // A reply may have moved money or stock, so refresh the rest of the page.
      onActivity?.(data.user ?? null);
    } catch (caught) {
      setError(caught.message);
    } finally {
      setWaiting(false);
    }
  }

  async function startNew() {
    if (waiting) return;
    setError(null);
    try {
      const { conversation } = await api.newConversation();
      setActiveId(conversation.id);
      setMessages([]);
      setShowHistory(false);
      refreshList();
    } catch (caught) {
      setError(caught.message);
    }
  }

  async function open(id) {
    if (waiting) return;
    setError(null);
    try {
      const { conversation } = await api.openConversation(id);
      setActiveId(conversation.id);
      setMessages(conversation.messages ?? []);
      setShowHistory(false);
      refreshList();
    } catch (caught) {
      setError(caught.message);
    }
  }

  async function remove(id, event) {
    event.stopPropagation();
    try {
      await api.deleteConversation(id);
      if (id === activeId) {
        const data = await api.chatHistory();
        setMessages(data.messages ?? []);
        setActiveId(data.id ?? null);
      }
      refreshList();
    } catch (caught) {
      setError(caught.message);
    }
  }

  const active = conversations.find(c => c.id === activeId);
  const saved = conversations.filter(c => c.message_count > 0);

  const body = (
    <>
      {user && (
        <div className="thread-bar">
          <button
            className="thread-current"
            onClick={() => setShowHistory(value => !value)}
            title="Saved conversations"
            disabled={saved.length === 0}
          >
            <span className="thread-name">
              {active?.title && active.message_count > 0 ? active.title : 'New conversation'}
            </span>
            {saved.length > 0 && (
              <span className="thread-count">
                {saved.length} saved {showHistory ? '▴' : '▾'}
              </span>
            )}
          </button>
          <button className="neon-btn thread-new" onClick={startNew} disabled={waiting}>
            + New
          </button>
        </div>
      )}

      {user && (
        <>
          <button className="memory-toggle" onClick={() => setShowMemory(value => !value)}>
            {memory?.length
              ? `It remembers ${memory.length} thing${memory.length === 1 ? '' : 's'} about you ${showMemory ? '▴' : '▾'}`
              : `It hasn't noted anything about you yet ${showMemory ? '▴' : '▾'}`}
          </button>

          {showMemory && (
            <div className="memory-list">
              {memory?.length ? (
                memory.map(note => (
                  <div className="memory-note" key={note.id}>
                    {note.note}
                  </div>
                ))
              ) : (
                <div className="memory-none">
                  Nothing yet. Tell it something about yourself and it will keep what it
                  thinks is worth keeping — across every conversation, not just this one.
                </div>
              )}
            </div>
          )}
        </>
      )}

      {showHistory && saved.length > 0 && (
        <div className="thread-list">
          {saved.map(conversation => (
            <div
              key={conversation.id}
              className={`thread-item ${conversation.id === activeId ? 'on' : ''}`}
              onClick={() => open(conversation.id)}
              role="button"
            >
              <span className="thread-item-title">{conversation.title}</span>
              <span className="thread-item-meta">
                {conversation.message_count} msg · {when(conversation.last_at)}
              </span>
              <button
                className="thread-del"
                onClick={event => remove(conversation.id, event)}
                title="Delete this conversation"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}

      <div className={`chat-log ${inDrawer ? 'fill' : ''}`} ref={logRef}>
        {!user && (
          <div className="chat-empty">
            <p>Sign in to talk to Wendy.</p>
            <p className="social-hint">
              Wendy is the world's first Social Vending Machine — socialise with her and
              she'll reward you with credit you can spend right here.
            </p>
            <p>
              She can give discounts, hand out the odd freebie, and put products on her
              shopping list — but the money is hers, and the daily allowances are
              enforced whatever she agrees to.
            </p>
          </div>
        )}

        {user && messages.length === 0 && !waiting && (
          <div className="chat-empty">
            <p className="social-hint">
              Wendy rewards conversation with credit. The more you engage, the more she
              may give — try complaining, bargaining, or just saying hello.
            </p>
            <p>Try one of these, or make your own case.</p>
            {OPENERS.map(opener => (
              <button key={opener} className="chat-opener" onClick={() => send(opener)}>
                “{opener}”
              </button>
            ))}
          </div>
        )}

        {messages.map((message, index) => (
          <div
            key={index}
            className={`bubble ${message.role === 'customer' ? 'customer' : 'machine'}`}
          >
            {message.content}
          </div>
        ))}

        {waiting && (
          <div className="bubble machine pending">
            <span className="typing">
              <i />
              <i />
              <i />
            </span>
          </div>
        )}
      </div>

      {error && <div className="chat-error">{error}</div>}

      <form
        className="chat-form"
        onSubmit={event => {
          event.preventDefault();
          send(draft);
        }}
      >
        <input
          className="field"
          value={draft}
          onChange={event => setDraft(event.target.value)}
          placeholder={user ? 'Make your case…' : 'Sign in to talk to it'}
          disabled={!user || waiting}
          maxLength={1200}
        />
        <button className="neon-btn pink chat-send" disabled={!user || waiting || !draft.trim()}>
          Send
        </button>
      </form>
    </>
  );

  if (inDrawer) return body;

  return (
    <div className="panel">
      <div className="panel-head">
        <span className="panel-title">Talk to the machine</span>
        <span className="panel-note">it decides; its budget is fixed</span>
      </div>
      {body}
    </div>
  );
}
