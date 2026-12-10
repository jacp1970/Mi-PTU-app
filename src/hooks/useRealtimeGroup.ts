import { useEffect, useRef } from 'react';
import { supabase } from '../lib/supabase';

interface UseRealtimeGroupOptions {
  familyGroupId: string | null;
  enabled: boolean;
  onSync: () => void;
}

/**
 * Maintains real-time subscription to the active family group directly via
 * Supabase Realtime postgres_changes.
 */
export function useRealtimeGroup({
  familyGroupId,
  enabled,
  onSync,
}: UseRealtimeGroupOptions) {
  const onSyncRef = useRef(onSync);
  onSyncRef.current = onSync;

  useEffect(() => {
    if (!enabled || !familyGroupId || !supabase) return;
    const client = supabase;

    const channel = client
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
      void client.removeChannel(channel);
    };
  }, [familyGroupId, enabled]);
}
