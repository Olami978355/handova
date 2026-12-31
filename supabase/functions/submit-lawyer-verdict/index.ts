import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createSupabaseClient, createAdminClient, getServiceRoleKey } from '../_shared/supabase.ts';
import { corsHeaders, logAdminAction } from '../_shared/utils.ts';

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabase = createSupabaseClient(req);
    const adminSupabase = createAdminClient();
    const { bookingId, verdict, verdictNotes } = await req.json();

    if (!['fine', 'concerns'].includes(verdict)) {
      throw new Error('verdict must be "fine" or "concerns"');
    }
    if (!verdictNotes || !verdictNotes.trim()) {
      throw new Error('verdictNotes is required');
    }

    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) throw new Error('Unauthorized');

    const { data: booking, error: bookingError } = await adminSupabase
      .from('lawyer_review_bookings')
      .select('*')
      .eq('id', bookingId)
      .single();

    if (bookingError || !booking) throw new Error('Booking not found');

    if (booking.lawyer_id !== user.id) {
      throw new Error('Only the assigned lawyer can submit a verdict for this booking');
    }

    if (booking.status !== 'paid') {
      throw new Error(`This booking is not awaiting a verdict (status: ${booking.status})`);
    }

    // Lawyer fees are paid through Paystack split settlement at checkout.
    // Submitting a verdict must never initiate a transfer from Handova's balance.
    const submittedAt = new Date().toISOString();

    const { data: updatedBooking, error: updateError } = await adminSupabase
      .from('lawyer_review_bookings')
      .update({
        status: 'verdict_submitted',
        verdict,
        verdict_notes: verdictNotes.trim(),
        verdict_submitted_at: submittedAt,
        updated_at: submittedAt,
      })
      .eq('id', bookingId)
      .eq('lawyer_id', user.id)
      .eq('status', 'paid')
      .select('id')
      .maybeSingle();

    if (updateError) throw updateError;
    if (!updatedBooking) {
      throw new Error('This booking has already been completed or is no longer awaiting a verdict.');
    }

    await adminSupabase.from('notifications').insert({
      user_id: booking.requested_by,
      title: 'Lawyer Review Complete',
      body: verdict === 'fine'
        ? "The lawyer reviewed your agreement and found no issues."
        : "The lawyer reviewed your agreement and flagged some concerns. Check the deal page for details.",
      type: 'lawyer_review_submitted',
      link: booking.booking_type === 'consultation'
        ? '/dashboard'
        : `/deals/${booking.deal_id}`,
    });

    return new Response(JSON.stringify({ success: true }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    });
  } catch (error) {
    console.error('Submit lawyer verdict error:', error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 400,
    });
  }
});
