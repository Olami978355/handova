import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import {
  createAdminClient,
  getServiceRoleKey,
} from '../_shared/supabase.ts';
import {
  corsHeaders,
  logDealAction,
} from '../_shared/utils.ts';

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabase = createAdminClient();
    const authHeader = req.headers.get('Authorization');

    if (!authHeader) {
      throw new Error('Authorization required');
    }

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser(authHeader.replace('Bearer ', ''));

    if (authError || !user) {
      throw new Error('Authentication failed');
    }

    const { bookingId } = await req.json();

    if (typeof bookingId !== 'string' || !bookingId.trim()) {
      throw new Error('A valid booking ID is required');
    }

    // The database RPC performs authorization, duplicate prevention,
    // active-deal checks and atomic deal creation.
    const { data: result, error: createError } = await supabase.rpc(
      'create_deal_from_inspection_booking',
      {
        p_booking_id: bookingId,
        p_actor_id: user.id,
      },
    );

    if (createError) {
      console.error('Inspection deal creation failed:', createError);
      throw new Error(createError.message);
    }

    const dealId = result?.deal_id;
    const created = result?.created === true;

    if (!dealId) {
      throw new Error('Deal creation returned no deal ID');
    }

    if (created) {
      try {
        await logDealAction(
          supabase,
          dealId,
          'deal_created',
          user.id,
          {
            source: 'inspection_booking',
            booking_id: bookingId,
            transaction_model: 'direct_split_payment',
          },
        );
      } catch (logError) {
        console.error('Deal activity logging failed:', logError);
      }

      const parties = [
        result.tenant_id,
        result.landlord_id,
        result.agent_id,
      ].filter(
        (id: string | null | undefined): id is string => Boolean(id),
      );

      try {
        const response = await fetch(
          (Deno.env.get('SUPABASE_URL') ?? '') + '/functions/v1/send-notification',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer ' + getServiceRoleKey(),
            },
            body: JSON.stringify({
              user_ids: [...new Set(parties)],
              title: 'Deal Created',
              body: 'A deal has been created for ' + result.property_title + '. Please review the agreement.',
              link: '/deals/' + dealId,
              type: 'deal_state_change',
            }),
          },
        );

        if (!response.ok) {
          console.error('Deal notification failed:', await response.text());
        }
      } catch (notificationError) {
        console.error('Notification request failed:', notificationError);
      }
    }

    return new Response(
      JSON.stringify({ success: true, dealId, created }),
      {
        headers: {
          ...corsHeaders,
          'Content-Type': 'application/json',
        },
        status: 200,
      },
    );
  } catch (error) {
    const errorMessage =
      error instanceof Error ? error.message : String(error);

    console.error('Create deal from inspection booking error:', error);

    return new Response(
      JSON.stringify({ error: errorMessage }),
      {
        headers: {
          ...corsHeaders,
          'Content-Type': 'application/json',
        },
        status: 400,
      },
    );
  }
});
