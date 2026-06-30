import { useState, type FormEvent } from "react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * Shown on first visit (no identity in localStorage). Collects name + email,
 * POSTs to /api/register_user, and hands the resulting identity back to the
 * app so it can open the Yjs room with a name + user id.
 */
export function IdentityModal({
  open,
  onJoin,
}: {
  open: boolean;
  onJoin: (name: string, email: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    const m = email.trim();
    if (!n || !m) {
      setError("Name and email are required.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onJoin(n, m);
    } catch (err) {
      setError(String((err as Error).message ?? err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open}>
      <DialogContent
        className="sm:max-w-md"
        // Prevent closing until the user has joined (no close affordance).
        onEscapeKeyDown={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>Join the session</DialogTitle>
          <DialogDescription>
            Enter your name and email so others can see who's editing. This is
            saved on this device for next time.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="flex flex-col gap-3 pt-2">
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Name</span>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ada Lovelace"
              autoFocus
              disabled={busy}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Email</span>
            <Input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="ada@example.com"
              disabled={busy}
            />
          </label>

          {error && (
            <p className="text-sm text-[var(--red)]">{error}</p>
          )}

          <Button type="submit" disabled={busy} className="mt-1">
            {busy ? "Joining…" : "Join session"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}