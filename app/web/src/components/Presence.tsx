'use client';

import { useEffect, useState } from 'react';

import { YjsPlugin } from '@platejs/yjs/react';
import { usePluginOption } from 'platejs/react';

// Minimal slice of the Yjs Awareness API we use (avoids pulling y-protocols
// into web deps just for a type). The instance is owned by the YjsPlugin.
export interface AwarenessLike {
  clientID: number;
  getStates(): Map<number, Record<string, unknown>>;
  setLocalStateField(key: string, value: unknown): void;
  on(event: 'change', handler: () => void): void;
  off(event: 'change', handler: () => void): void;
}

interface PresenceUser {
  name: string;
  color: string;
}

/**
 * Presence chip stack rendered from Yjs awareness. Each connected client sets
 * a `user` field ({name, color}) on its awareness local state (see the init
 * effect in App); here we list every other client's user. Must be rendered
 * inside the Plate context (reads the Yjs plugin awareness).
 */
export function Presence() {
  const awareness = usePluginOption(YjsPlugin, 'awareness') as
    | AwarenessLike
    | null;
  const [users, setUsers] = useState<PresenceUser[]>([]);

  useEffect(() => {
    if (!awareness) return;
    const update = () => {
      const states = awareness.getStates();
      const next: PresenceUser[] = [];
      states.forEach((state, clientId) => {
        if (clientId === awareness.clientID) return; // exclude self
        const u = state?.user as PresenceUser | undefined;
        if (u?.name) next.push({ name: u.name, color: u.color });
      });
      // Stable order by name so chips don't shuffle on every awareness tick.
      next.sort((a, b) => a.name.localeCompare(b.name));
      setUsers(next);
    };
    update();
    awareness.on('change', update);
    return () => awareness.off('change', update);
  }, [awareness]);

  if (users.length === 0) return null;

  return (
    <div className="flex items-center gap-1">
      {users.map((u, i) => (
        <span
          key={`${u.name}-${i}`}
          className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs"
          style={{ borderColor: u.color, color: u.color }}
          title={u.name}
        >
          <span
            className="size-2 rounded-full"
            style={{ background: u.color }}
          />
          {u.name}
        </span>
      ))}
    </div>
  );
}

/** Set this client's presence on the shared awareness (called after Yjs init). */
export function setPresenceUser(
  awareness: AwarenessLike | null,
  user: PresenceUser & { id?: string },
): void {
  if (!awareness) return;
  awareness.setLocalStateField('user', user);
}