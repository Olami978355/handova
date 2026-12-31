import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { Conversation, Profile } from '../types';

export const useConversations = () => {
  const { user } = useAuth();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [totalUnreadCount, setTotalUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const channelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);

  const fetchConversations = useCallback(async () => {
    if (!user) return;
    try {
      const { data, error } = await supabase
        .from('conversations')
        .select('*, properties(id, title, images, address, state, lga), legal_service_requests(id, title, service_type, status)')
        .contains('participant_ids', [user.id])
        .order('last_message_at', { ascending: false, nullsFirst: false });

      if (error) throw error;
      const { data: blockedRows } = await supabase
        .from('blocked_users')
        .select('blocker_id, blocked_id')
        .or(`blocker_id.eq.${user.id},blocked_id.eq.${user.id}`);
      const blockedIds = new Set(
        (blockedRows || []).map(r => r.blocker_id === user.id ? r.blocked_id : r.blocker_id)
      );

      const enriched = await Promise.all(
        (data || []).map(async conv => {
          const otherParticipantId = conv.participant_ids.find(
            (id: string) => id !== user.id
          );

          let otherProfile: Profile | undefined;
          if (otherParticipantId) {
            const { data: profileData } = await supabase
              .from('public_profiles')
              .select('id, full_name, avatar_url, role, phone, username')
              .eq('id', otherParticipantId)
              .single();
            if (profileData) otherProfile = profileData as Profile;
          }

          const { count } = await supabase
            .from('messages')
            .select('*', { count: 'exact', head: true })
            .eq('conversation_id', conv.id)
            .eq('read', false)
            .neq('sender_id', user.id);

          return {
            ...conv,
            participants: otherProfile ? [otherProfile] : [],
            unread_count: count && count > 0 ? count : undefined,
          };
        })
      );

      const visible = enriched.filter(c => {
        const otherId = c.participant_ids.find((id: string) => id !== user.id);
        return !otherId || !blockedIds.has(otherId);
      });
      setConversations(visible);
      const total = enriched.reduce((acc, c) => acc + (c.unread_count || 0), 0);
      setTotalUnreadCount(total);
    } catch (err) {
      console.error('Error fetching conversations:', err);
    } finally {
      setLoading(false);
    }
  }, [user?.id]);

  useEffect(() => {
    if (!user) {
      setLoading(false);
      return;
    }

    if (channelRef.current) {
      supabase.removeChannel(channelRef.current);
      channelRef.current = null;
    }

    fetchConversations();

    const channel = supabase
      .channel(`conversations-${user.id}-${Date.now()}`)
      // Only re-fetch when conversations table changes (new conversation, last_message update)
      // Do NOT re-fetch on every message INSERT/UPDATE — that causes constant UI disruption
      .on('postgres_changes', { event: '*', schema: 'public', table: 'conversations' },
        () => fetchConversations()
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') console.log('Conversations realtime connected');
      });

    channelRef.current = channel;

    return () => {
      if (channelRef.current) {
        supabase.removeChannel(channelRef.current);
        channelRef.current = null;
      }
    };
  }, [user?.id]);

  const findOrCreateConversation = async (
    otherUserOrPropertyId: string,
    tenantId?: string,
    landlordId?: string
  ): Promise<string> => {
    if (!user) throw new Error('Not authenticated');

    // Supports both direct chats and existing property-page callers.
    const otherUserId = landlordId && tenantId
      ? (tenantId === user.id ? landlordId : tenantId)
      : otherUserOrPropertyId;

    if (!otherUserId || otherUserId === user.id) {
      throw new Error('A valid other participant is required.');
    }

    const { data, error } = await supabase.rpc(
      'find_or_create_direct_conversation',
      { p_other_user_id: otherUserId }
    );

    if (error) throw new Error(error.message);
    if (!data) throw new Error('Could not create conversation.');
    return data as string;
  };

  return {
    conversations,
    totalUnreadCount,
    loading,
    findOrCreateConversation,
    refresh: fetchConversations,
  };
};