import { useEffect, useRef, useState, type FormEvent } from "react";
import { MAX_CHAT_LENGTH, type ChatMessage } from "../../shared/protocol.ts";

interface Props {
  messages: ChatMessage[];
  you: string;
  /** Returns false if the message couldn't be sent, so that the text is kept. */
  onSend: (text: string) => boolean;
  onVisible: (visible: boolean) => void;
}

export function Chat({ messages, you, onSend, onVisible }: Props) {
  const [text, setText] = useState("");
  const [failed, setFailed] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  /** True while the newest message is in view: then new ones scroll in. Someone reading older ones isn't disturbed. */
  const atEnd = useRef(true);
  const report = useRef(onVisible);
  report.current = onVisible;

  useEffect(() => {
    if (atEnd.current) list.current!.scrollTop = list.current!.scrollHeight;
  }, [messages]);
  useEffect(() => {
    const watcher = new IntersectionObserver(([entry]) => report.current(entry!.intersectionRatio > 0.6), { threshold: 0.6 });
    watcher.observe(list.current!);
    return () => watcher.disconnect();
  }, []);

  function send(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    atEnd.current = true;
    const sent = onSend(text);
    setFailed(!sent);
    if (sent) setText("");
  }

  return (
    <section className="chat" aria-label="Chat">
      <ol
        ref={list}
        tabIndex={0}
        aria-live="polite"
        aria-label="Messages"
        onScroll={(e) => { const l = e.currentTarget; atEnd.current = l.scrollHeight - l.scrollTop - l.clientHeight < 40; }}
      >
        {messages.length === 0 && <li className="hint">No messages yet.</li>}
        {messages.map((m) => (
          <li key={m.id} className={m.memberId === you ? "mine" : undefined}><strong>{m.memberId === you ? "You" : m.name}</strong> {m.text}</li>
        ))}
      </ol>
      <form onSubmit={send}>
        <input value={text} onChange={(e) => setText(e.target.value)} maxLength={MAX_CHAT_LENGTH} placeholder="Message" aria-label="Message" enterKeyHint="send" autoComplete="off" />
        <button className="button">Send</button>
      </form>
      {failed && <p className="error" role="alert">Not sent. The connection is down. Try again in a moment.</p>}
    </section>
  );
}
