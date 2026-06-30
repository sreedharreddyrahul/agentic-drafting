import { useState, type FormEvent } from "react";
import { ArrowUp, Square } from "lucide-react";

export function ChatInput({
  onSubmit,
  onStop,
  running,
  onClose,
}: {
  onSubmit: (message: string) => void;
  onStop?: () => void;
  running: boolean;
  onClose?: () => void;
}) {
  const [value, setValue] = useState("");

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (running) return;
    const v = value.trim();
    if (!v) return;
    onSubmit(v);
    setValue("");
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      onClose?.();
    }
  };

  return (
    <form className="chat-input-row" onSubmit={submit}>
      <input
        className="chat-input-field"
        placeholder={running ? "Agent is running…" : "Ask AI anything…"}
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={handleKeyDown}
        disabled={running}
        autoFocus
      />
      {running ? (
        <button
          type="button"
          className="chat-stop"
          onClick={() => onStop?.()}
          aria-label="Stop agent"
          title="Stop"
        >
          <Square className="size-4" fill="currentColor" />
        </button>
      ) : (
        <button
          type="submit"
          className="chat-send"
          disabled={!value.trim()}
          aria-label="Send message"
          title="Send"
        >
          <ArrowUp className="size-4" />
        </button>
      )}
    </form>
  );
}