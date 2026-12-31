import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createAdminClient } from '../_shared/supabase.ts';
import { corsHeaders } from '../_shared/utils.ts';

const respond = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return respond({ error: 'Method not allowed' }, 405);
  }

  try {
    const authorization = req.headers.get('Authorization');

    if (!authorization?.startsWith('Bearer ')) {
      return respond({ error: 'Authentication required' }, 401);
    }

    const admin = createAdminClient();

    const { data: auth, error: authError } =
      await admin.auth.getUser(authorization.slice(7));

    if (authError || !auth.user) {
      return respond({ error: 'Invalid authentication' }, 401);
    }

    const body = await req.json();
    const lawyerId = body?.lawyer_id;
    const bookingType = body?.booking_type;
    const dealId = body?.deal_id ?? null;

    if (
      typeof lawyerId !== 'string' ||
      !['deal_review', 'consultation'].includes(bookingType)
    ) {
      return respond({ error: 'Invalid booking details' }, 400);
    }

    if (bookingType === 'deal_review' && typeof dealId !== 'string') {
      return respond({ error: 'A valid deal is required' }, 400);
    }

    if (bookingType === 'consultation' && dealId !== null) {
      return respond({ error: 'Consultations cannot reference a deal' }, 400);
    }

    const { data: lawyer, error: lawyerError } = await admin
      .from('lawyer_verifications')
      .select('user_id, default_fee, status')
      .eq('user_id', lawyerId)
      .eq('status', 'approved')
      .maybeSingle();

    if (lawyerError || !lawyer) {
      return respond({ error: 'Lawyer is not approved' }, 404);
    }

    const lawyerFee = Number(lawyer.default_fee);
    const platformFee = 500;

    if (!Number.isSafeInteger(lawyerFee) || lawyerFee < 1000) {
      return respond({ error: 'Invalid lawyer fee configuration' }, 409);
    }

    // Lawyer payouts use a dedicated, admin-approved Paystack subaccount.
    // Never fall back to the general profile transfer-recipient flow.
    const { data: payoutAccount, error: payoutError } = await admin
      .from('lawyer_payout_accounts')
      .select('paystack_subaccount_code, verification_status')
      .eq('lawyer_id', lawyerId)
      .eq('verification_status', 'approved')
      .maybeSingle();

    if (payoutError) throw payoutError;

    if (!payoutAccount?.paystack_subaccount_code) {
      return respond({
        error: 'This lawyer cannot currently receive payments through Handova. Please choose another lawyer.'
      }, 409);
    }

    if (bookingType === 'deal_review') {
      const { data: deal, error: dealError } = await admin
        .from('deals')
        .select('id, tenant_id, status')
        .eq('id', dealId)
        .maybeSingle();

      if (dealError || !deal) {
        return respond({ error: 'Deal not found' }, 404);
      }

      if (deal.tenant_id !== auth.user.id) {
        return respond({ error: 'Only the tenant can request this review' }, 403);
      }

      if (!['pending_payment', 'agreement_pending'].includes(deal.status)) {
        return respond({ error: 'Deal is not eligible for lawyer review' }, 409);
      }
    }

    const { data: existing, error: existingError } = await admin
      .from('lawyer_review_bookings')
      .select('id')
      .eq('requested_by', auth.user.id)
      .eq('lawyer_id', lawyerId)
      .eq('booking_type', bookingType)
      .eq('status', 'pending_payment')
      .limit(1)
      .maybeSingle();

    if (existingError) throw existingError;

    if (existing) {
      return respond({
        error: 'You already have a pending payment for this lawyer.',
        booking_id: existing.id,
      }, 409);
    }

    const secret = Deno.env.get('PAYSTACK_SECRET_KEY');

    if (!secret) {
      return respond({ error: 'Payment service unavailable' }, 503);
    }

    const { data: customer, error: customerError } =
      await admin.auth.admin.getUserById(auth.user.id);

    if (customerError || !customer?.user?.email) {
      return respond({ error: 'Verified customer email unavailable' }, 409);
    }

    const reference = `HND_LAW_${crypto.randomUUID()}`;
    const amountKobo = (platformFee + lawyerFee) * 100;

    const { data: booking, error: bookingError } = await admin
      .from('lawyer_review_bookings')
      .insert({
        deal_id: dealId,
        booking_type: bookingType,
        requested_by: auth.user.id,
        lawyer_id: lawyerId,
        platform_fee: platformFee,
        lawyer_fee: lawyerFee,
        paystack_reference: reference,
        status: 'pending_payment',
      })
      .select('id')
      .single();

    if (bookingError || !booking) {
      throw new Error('Could not create lawyer booking');
    }

    const siteUrl = Deno.env.get('SITE_URL') || 'https://handova.ng';

    const paystackResponse = await fetch(
      'https://api.paystack.co/transaction/initialize',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${secret}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email: customer.user.email,
          amount: amountKobo,
          currency: 'NGN',
          reference,
          // Paystack settles the lawyer's share to their approved subaccount.
          // The fixed platform fee is retained by Handova's main account.
          subaccount: payoutAccount.paystack_subaccount_code,
          transaction_charge: platformFee * 100,
          callback_url: `${siteUrl}/dashboard`,
          metadata: {
            payment_type: 'lawyer_review',
            booking_id: booking.id,
            requested_by: auth.user.id,
            lawyer_id: lawyerId,
            booking_type: bookingType,
            deal_id: dealId,
          },
        }),
      },
    );

    const result = await paystackResponse.json();

    if (
      !paystackResponse.ok ||
      result?.status !== true ||
      !result?.data?.authorization_url
    ) {
      await admin
        .from('lawyer_review_bookings')
        .delete()
        .eq('id', booking.id)
        .eq('status', 'pending_payment');

      throw new Error(result?.message || 'Paystack initialization failed');
    }

    return respond({
      booking_id: booking.id,
      reference,
      authorization_url: result.data.authorization_url,
      access_code: result.data.access_code,
    });
  } catch (error) {
    console.error('Lawyer payment initialization failed:', error);

    return respond({
      error: error instanceof Error
        ? error.message
        : 'Payment initialization failed',
    }, 400);
  }
});
