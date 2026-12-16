import { useEffect, useRef, useState } from 'react';

async function request(path, options = {}) {
  const result = await fetch('/api/chats' + path, options);
  const data = await result.json();
  if (!result.ok) throw new Error(data.error);
  return data;
}

export function running(chat) {
  return ['searching', 'converting', 'tagging'].includes(chat.state) || chat.lookup === 'loading';
}

export default function useChats() {
  const [chats, setChats] = useState([]);
  const [id, setId] = useState(() => localStorage.getItem('active') || '');
  const active = useRef(id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [offline, setOffline] = useState(false);
  const sequence = useRef(0);
  const chat = chats.find(c => c.id === id);
  const polling = chats.some(running);

  function openChat(next = '') {
    active.current = next;
    setId(next);
    localStorage.setItem('active', next);
    setError('');
  }

  useEffect(() => {
    let closed = false;
    let timer;
    async function refresh() {
      clearTimeout(timer);
      const current = ++sequence.current;
      try {
        const data = await request('');
        if (!closed && sequence.current === current) {
          setChats(data);
          setOffline(false);
        }
      } catch {
        if (!closed && sequence.current === current) setOffline(true);
      } finally {
        if (!closed && sequence.current === current) {
          timer = setTimeout(refresh, polling ? 850 : offline ? 4000 : 30000);
        }
      }
    }
    if (!busy) {
      refresh();
      window.addEventListener('focus', refresh);
    }
    return () => {
      closed = true;
      window.removeEventListener('focus', refresh);
      clearTimeout(timer);
    };
  }, [polling, busy, offline]);

  async function send(action, data = {}, targetId = chat?.id) {
    if (busy) return false;
    ++sequence.current;
    setBusy(true);
    setError('');
    try {
      if (action === 'delete') {
        await request('/' + targetId, { method: 'DELETE' });
        setChats(old => old.filter(c => c.id !== targetId));
        if (active.current === targetId) openChat();
      } else {
        const next = await request(targetId ? '/' + targetId : '', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, ...data }),
        });
        setChats(old => action === 'pin'
          ? old.map(c => c.id === next.id ? next : c)
          : [next, ...old.filter(c => c.id !== next.id)]);
        if (!targetId && active.current === id) openChat(next.id);
      }
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { chat, chats, busy, send, openChat, error, setError, offline };
}
