'use client';

// Live collaboration plugin (Yjs + Hocuspocus). Unlike the other kits, this is
// a *factory* rather than a static array: the YjsPlugin config must bake in the
// joining user's identity (name + color for the caret/selection, and the user id
// sent on the ws URL so the server can stamp the author + record session
// membership) AND the session id (the Yjs room name = the Canvas doc name).
// The editor mounts only after identity is known, so this is safe.
//
// Everyone on the same `?s=<id>` URL joins the same Yjs room. The backend seeds
// that room's doc from Canvas markdown and persists edits back (single writer),
// so CanvasMCP stays the source of truth.
import { YjsPlugin } from '@platejs/yjs/react';

import { RemoteCursorOverlay } from '@/components/ui/remote-cursor-overlay';
import type { Identity } from '@/hooks/useIdentity';

/** WebSocket path on the server (matches `config.collabPath` + the vite proxy). */
const COLLAB_PATH = '/collaboration';

export function createCollaborationPlugin(
  identity: Identity,
  sessionId: string,
) {
  const wsScheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
  // name + id travel as query params so the server's onConnect can set the
  // author context and call join_session. (v4 Hocuspocus has no `parameters`
  // option, so we append them to the ws URL directly.)
  const url =
    `${wsScheme}://${window.location.host}${COLLAB_PATH}` +
    `?name=${encodeURIComponent(identity.name)}&id=${encodeURIComponent(identity.id)}`;

  return YjsPlugin.configure({
    render: {
      afterEditable: () => <RemoteCursorOverlay />,
    },
    options: {
      cursors: {
        data: { name: identity.name, color: identity.color },
      },
      providers: [
        {
          type: 'hocuspocus',
          options: {
            // The session id is the room/doc name the server keys on.
            name: sessionId,
            url,
          },
        },
      ],
    },
  });
}