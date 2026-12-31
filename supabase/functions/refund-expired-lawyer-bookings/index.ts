import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createAdminClient, getServiceRoleKey } from '../_shared/supabase.ts';
import { corsHeaders } from '../_shared/utils.ts';

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  // The existing pg_cron job sends the service-role key as a Bearer token.
  // Compare it server-side; never accept a caller-supplied secret or user JWT.
  const authorization = req.headers.get('Authorization');
  const serviceRoleKey = getServiceRoleKey();

  if (
    !serviceRoleKey ||
    authorization !== `Bearer ${serviceRoleKey}`
  ) {
    return new Response(JSON.stringify({ error: 'Not allowed' }), {
      status: 403,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  try {
    const supabase = createAdminClient();
    const paystackSecret = Deno.env.get('PAYSTACK_SECRET_KEY');
    if (!paystackSecret) throw new Error('PAYSTACK_SECRET_KEY not set');

    const now = new Date().toISOString();
    const { data: expiredBookings, error: fetchError } = await supabase
      .from('lawyer_review_bookings')
      .select('id, deal_id, booking_type, requested_by, lawyer_id, lawyer_fee, paystack_reference')
      .eq('status', 'paid')
      .eq('refund_status', 'not_requested')
      .lt('response_deadline', now);

    if (fetchError) throw fetchError;

    const results: Array<{ id: string; status: string }> = [];

    for (const booking of expiredBookings ?? []) {
      try {
        // Compare-and-set: only one worker can claim a booking.
        const claimedAt = new Date().toISOString();
        const { data: claimed, error: claimError } = await supabase
          .from('lawyer_review_bookings')
          .update({
            refund_status: 'requesting',
            refund_requested_at: claimedAt,
            updated_at: claimedAt,
          })
          .eq('id', booking.id)
          .eq('status', 'paid')
          .eq('refund_status', 'not_requested')
          .lt('response_deadline', claimedAt)
          .select('id')
          .maybeSingle();

        if (claimError) throw claimError;
        if (!claimed) continue;

        const refundAmountKobo = Math.round(Number(booking.lawyer_fee) * 100);
        if (!Number.isSafeInteger(refundAmountKobo) || refundAmountKobo <= 0) {
          await supabase.from('lawyer_review_bookings')
            .update({
              refund_status: 'failed',
              refund_failure_reason: 'Invalid lawyer fee refund amount',
              updated_at: new Date().toISOString(),
            })
            .eq('id', booking.id)
            .eq('refund_status', 'requesting');
          results.push({ id: booking.id, status: 'refund_failed_invalid_amount' });
          continue;
        }

        // Only the lawyer fee is refunded. The ₦500 platform fee is retained.
        const response = await fetch('https://api.paystack.co/refund', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${paystackSecret}`,
          },
          body: JSON.stringify({
            transaction: booking.paystack_reference,
            amount: refundAmountKobo,
          }),
        });

        const refundData = await response.json();

        if (!response.ok || refundData?.status !== true) {
          const reason = String(refundData?.message || 'Paystack rejected the refund request').slice(0, 1000);
          await supabase.from('lawyer_review_bookings')
            .update({
              refund_status: 'failed',
              refund_failure_reason: reason,
              updated_at: new Date().toISOString(),
            })
            .eq('id', booking.id)
            .eq('refund_status', 'requesting');

          await supabase.from('notifications').insert({
            user_id: booking.requested_by,
            title: 'Lawyer Review Refund Needs Attention',
            body: 'Your lawyer review refund could not be initiated automatically. Handova is reviewing it.',
            type: 'refund_attention',
            link: booking.booking_type === 'consultation'
              ? '/dashboard'
              : `/deals/${booking.deal_id}`,
          });

          results.push({ id: booking.id, status: 'refund_failed' });
          continue;
        }

        const { data: updated, error: updateError } = await supabase
          .from('lawyer_review_bookings')
          .update({
            status: 'expired',
            refund_status: 'pending',
            refund_failure_reason: null,
            paystack_refund_reference: refundData.data?.reference ?? null,
            updated_at: new Date().toISOString(),
          })
          .eq('id', booking.id)
          .eq('status', 'paid')
          .eq('refund_status', 'requesting')
          .select('id')
          .maybeSingle();

        if (updateError) throw updateError;
        if (!updated) {
          console.error('Paystack accepted refund but booking state update needs reconciliation:', booking.id);
          results.push({ id: booking.id, status: 'reconciliation_required' });
          continue;
        }

        const link = booking.booking_type === 'consultation'
          ? '/dashboard'
          : `/deals/${booking.deal_id}`;

        await supabase.from('notifications').insert([
          {
            user_id: booking.requested_by,
            title: 'Lawyer Review Refund Requested',
            body: 'The lawyer did not respond in time. Your lawyer fee refund has been requested from Paystack and will be confirmed once processed.',
            type: 'lawyer_review_expired',
            link,
          },
          {
            user_id: booking.lawyer_id,
            title: 'Missed Review Deadline',
            body: 'A lawyer review request expired because no verdict was submitted in time. A refund has been requested for the requester.',
            type: 'lawyer_review_expired',
            link: '/lawyer/bookings',
          },
        ]);

        results.push({ id: booking.id, status: 'refund_requested' });
      } catch (err) {
        // Leave 'requesting' untouched on network/unknown errors. Retrying
        // blindly could issue a second refund if Paystack received the first.
        console.error(`Lawyer refund requires reconciliation for ${booking.id}:`, err);
        results.push({ id: booking.id, status: 'reconciliation_required' });
      }
    }

    return new Response(JSON.stringify({ success: true, results }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    });
  } catch (error) {
    console.error('Refund expired lawyer bookings error:', error);
    return new Response(JSON.stringify({
      error: error instanceof Error ? error.message : String(error),
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 500,
    });
  }
});
