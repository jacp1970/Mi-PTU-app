import { useEffect, useRef } from 'react';
import { getIdToken, isExternalSupabase, supabase } from '../lib/supabase';

interface UseRealtimeGroupOptions {
  familyGroupId: string | null;
  enabled: boolean;
  onSync: () => void;
}

/**
 * Maintains real-time subscription to the active family group (via Supabase
 * Realtime postgres_changes when connected to external Supabase, or /ws in local mode).
 */
export function useRealtimeGroup({
  familyGroupId,
  enabled,
  onSync,
}: UseRealtimeGroupOptions) {
  const onSyncRef = useRef(onSync);
  onSyncRef.current = onSync;

  useEffect(() => {
    if (!enabled || !familyGroupId) return;

    if (isExternalSupabase) {
      const channel = supabase
        .channel(`family-group-${familyGroupId}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'patients' }, () => {
          onSyncRef.current();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'medications' }, () => {
          onSyncRef.current();
        })
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'medication_boxes' },
          () => {
            onSyncRef.current();
          },
        )
        .on('postgres_changes', { event: '*', schema: 'public', table: 'family_groups' }, () => {
          onSyncRef.current();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'family_members' }, () => {
          onSyncRef.current();
        })
        .subscribe();

      return () => {
        void supabase.removeChannel(channel);
      };
    }

    let cancelled = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    const connect = async () => {
      if (cancelled) return;
      try {
        const token = await getIdToken();
        if (cancelled) return;

        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const url = `${protocol}//${window.location.host}/ws`;
        ws = new WebSocket(url);

        ws.onopen = () => {
          attempt = 0;
          ws?.send(
            JSON.stringify({
              type: 'subscribe',
              token,
              familyGroupId,
            }),
          );
        };

        ws.onmessage = (event) => {
          try {
            const data = JSON.parse(String(event.data)) as {
              type?: string;
              familyGroupId?: string;
            };
            if (data.type === 'sync' && data.familyGroupId === familyGroupId) {
              onSyncRef.current();
            }
          } catch {
            // Ignore malformed messages
          }
        };

        ws.onclose = () => {
          if (cancelled) return;
          const delay = Math.min(15000, 1200 * Math.pow(1.6, attempt));
          attempt += 1;
          reconnectTimer = window.setTimeout(connect, delay);
        };

        ws.onerror = () => {
          ws?.close();
        };
      } catch {
        if (!cancelled) {
          const delay = Math.min(15000, 2000 * Math.pow(1.5, attempt));
          attempt += 1;
          reconnectTimer = window.setTimeout(connect, delay);
        }
      }
    };

    void connect();

    return () => {
      cancelled = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
    };
  }, [familyGroupId, enabled]);
}
