import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createAdminClient } from '../_shared/supabase.ts';
import { corsHeaders } from '../_shared/utils.ts';

const respond = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

function calculateHandovaFee(fee: number): number {
  return Math.min(5000, Math.max(100, Math.round(fee * 0.005)));
}

// Gross up the local Paystack charge so the estimated processing cost is
// covered by the amount charged to the client. Actual fees are verified later.
function calculateProcessingFee(baseAmount: number): number {
  let grossAmount = baseAmount;

  for (let i = 0; i < 20; i++) {
    const fee = grossAmount < 2500
      ? Math.round(grossAmount * 0.015)
      : Math.min(2000, Math.round(grossAmount * 0.015 + 100));

    const nextAmount = baseAmount + fee;
    if (nextAmount === grossAmount) return fee;
    grossAmount = nextAmount;
  }

  return Math.max(0, grossAmount - baseAmount);
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return respond({ error: 'Method not allowed' }, 405);

  try {
    const authorization = req.headers.get('Authorization');
    if (!authorization?.startsWith('Bearer ')) {
      return respond({ error: 'Authentication required' }, 401);
    }

    const admin = createAdminClient();
    const { data: auth, error: authError } =
      await admin.auth.getUser(authorization.slice(7));

    if (authError || !auth.user) return respond({ error: 'Invalid authentication' }, 401);

    const { offer_id: offerId } = await req.json();
    if (typeof offerId !== 'string') {
      return respond({ error: 'A valid proposal is required' }, 400);
    }

    const { data: offer, error: offerError } = await admin
      .from('legal_service_offers')
      .select('id, request_id, lawyer_id, fee_ngn, status')
      .eq('id', offerId)
      .eq('status', 'accepted')
      .maybeSingle();

    if (offerError) throw offerError;
    if (!offer) return respond({ error: 'Accepted proposal not found' }, 404);

    const { data: request, error: requestError } = await admin
      .from('legal_service_requests')
      .select('id, client_id, lawyer_id, status')
      .eq('id', offer.request_id)
      .maybeSingle();

    if (requestError) throw requestError;
    if (!request || request.client_id !== auth.user.id ||
        request.lawyer_id !== offer.lawyer_id || request.status !== 'engaged') {
      return respond({ error: 'You cannot pay for this proposal' }, 403);
    }

    const { data: engagement, error: engagementError } = await admin
      .from('legal_engagements')
      .select('id, status, agreed_fee_ngn')
      .eq('offer_id', offer.id)
      .eq('client_id', auth.user.id)
      .maybeSingle();

    if (engagementError) throw engagementError;
    if (!engagement) return respond({ error: 'Engagement not found' }, 404);
    if (engagement.status === 'active') {
      return respond({ already_paid: true, engagement_id: engagement.id });
    }
    if (engagement.status !== 'awaiting_payment') {
      return respond({ error: 'This engagement is not awaiting payment' }, 409);
    }

    const lawyerFee = Number(offer.fee_ngn);
    if (!Number.isSafeInteger(lawyerFee) || lawyerFee <= 0 ||
        lawyerFee !== Number(engagement.agreed_fee_ngn)) {
      return respond({ error: 'The agreed professional fee is invalid' }, 409);
    }

    const { data: lawyer, error: lawyerError } = await admin
      .from('lawyer_verifications')
      .select('user_id')
      .eq('user_id', offer.lawyer_id)
      .eq('status', 'approved')
      .maybeSingle();

    if (lawyerError) throw lawyerError;
    if (!lawyer) return respond({ error: 'Lawyer is no longer approved' }, 409);

    const { data: payout, error: payoutError } = await admin
      .from('lawyer_payout_accounts')
      .select('paystack_subaccount_code')
      .eq('lawyer_id', offer.lawyer_id)
      .eq('verification_status', 'approved')
      .maybeSingle();

    if (payoutError) throw payoutError;
    if (!payout?.paystack_subaccount_code) {
      return respond({ error: 'Lawyer payout account is not approved' }, 409);
    }

    const { data: customer, error: customerError } =
      await admin.auth.admin.getUserById(auth.user.id);

    if (customerError || !customer?.user?.email) {
      return respond({ error: 'Customer email unavailable' }, 409);
    }

    const secret = Deno.env.get('PAYSTACK_SECRET_KEY');
    if (!secret) return respond({ error: 'Payment service unavailable' }, 503);

    const platformFee = calculateHandovaFee(lawyerFee);
    const baseAmount = lawyerFee + platformFee;
    const processingFee = calculateProcessingFee(baseAmount);
    const totalNaira = baseAmount + processingFee;

    // Reuse a pending payment and its reference/checkout URL on retries.
    const { data: existing, error: existingError } = await admin
      .from('legal_service_payments')
      .select('id, paystack_reference, authorization_url, subaccount_code, lawyer_fee_ngn, platform_fee_ngn, processing_fee_ngn, amount_kobo, status')
      .eq('engagement_id', engagement.id)
      .eq('status', 'pending')
      .maybeSingle();

    if (existingError) throw existingError;

    let payment = existing;

    if (payment) {
      const check = await fetch('https://api.paystack.co/transaction/verify/' + encodeURIComponent(payment.paystack_reference),
        { headers: { Authorization: 'Bearer ' + secret } });
      const tx = (await check.json())?.data;
      if (tx?.status === 'success') {
        if (tx.reference !== payment.paystack_reference || tx.currency !== 'NGN' || Number(tx.amount) !== Number(payment.amount_kobo)) {
          return respond({ error: 'Do not pay again. Saved ' + payment.amount_kobo + ', asked ' + tx.requested_amount + ', charged ' + tx.amount + ', fee ' + tx.fees + ', split ' + JSON.stringify(tx.fees_split) }, 409);
        }
        const { error: doneError } = await admin.rpc('complete_legal_service_payment', {
          p_reference: payment.paystack_reference,
          p_transaction_id: Number(tx.id),
          p_subaccount_code: tx.subaccount?.subaccount_code,
          p_split_subaccount_kobo: Number(tx.fees_split?.subaccount),
          p_split_integration_kobo: Number(tx.fees_split?.integration),
          p_split_paystack_kobo: Number(tx.fees_split?.paystack),
          p_paystack_fee_kobo: Number(tx.fees),
          p_processing_fee_kobo: Number(payment.processing_fee_ngn) * 100,
        });
        if (doneError) {
          return respond({ error: 'Paid, not recorded: ' + doneError.message + ' ' + JSON.stringify(tx.fees_split) }, 409);
        }
        return respond({ already_paid: true, engagement_id: engagement.id });
      }
    }

    if (payment) {
      if (
        Number(payment.lawyer_fee_ngn) !== lawyerFee ||
        Number(payment.platform_fee_ngn) !== platformFee ||
        Number(payment.processing_fee_ngn) !== processingFee ||
        Number(payment.amount_kobo) !== totalNaira * 100 ||
        payment.subaccount_code !== payout.paystack_subaccount_code
      ) {
        return respond({ error: 'An existing checkout has different payment terms. Contact support.' }, 409);
      }

      if (payment.authorization_url) {
        return respond({
          payment_id: payment.id,
          reference: payment.paystack_reference,
          lawyer_fee: lawyerFee,
          handova_fee: platformFee,
          processing_fee: processingFee,
          total: totalNaira,
          authorization_url: payment.authorization_url,
          reused: true,
        });
      }
    } else {
      const reference = `HND_LEGAL_${crypto.randomUUID()}`;

      const { data: created, error: createError } = await admin
        .from('legal_service_payments')
        .insert({
          offer_id: offer.id,
          engagement_id: engagement.id,
          client_id: auth.user.id,
          lawyer_id: offer.lawyer_id,
          lawyer_fee_ngn: lawyerFee,
          platform_fee_ngn: platformFee,
          processing_fee_ngn: processingFee,
          amount_kobo: totalNaira * 100,
          paystack_reference: reference,
          subaccount_code: payout.paystack_subaccount_code,
          status: 'pending',
        })
        .select('id, paystack_reference, authorization_url, subaccount_code, lawyer_fee_ngn, platform_fee_ngn, processing_fee_ngn, amount_kobo, status')
        .single();

      if (createError) {
        // A concurrent request may have created the unique pending payment.
        const { data: concurrent } = await admin
          .from('legal_service_payments')
          .select('id, paystack_reference, authorization_url, subaccount_code, lawyer_fee_ngn, platform_fee_ngn, processing_fee_ngn, amount_kobo, status')
          .eq('engagement_id', engagement.id)
          .eq('status', 'pending')
          .maybeSingle();

        if (!concurrent) throw createError;
        payment = concurrent;
      } else {
        payment = created;
      }
    }

    const response = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secret}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: customer.user.email,
        amount: totalNaira * 100,
        currency: 'NGN',
        reference: payment.paystack_reference,
        subaccount: payout.paystack_subaccount_code,
        transaction_charge: (platformFee + processingFee) * 100,
        callback_url: `${Deno.env.get('SITE_URL') || 'https://handova.ng'}/legal/requests`,
        metadata: {
          payment_type: 'legal_service',
          payment_id: payment.id,
          offer_id: offer.id,
          engagement_id: engagement.id,
          client_id: auth.user.id,
          lawyer_id: offer.lawyer_id,
          lawyer_fee_ngn: lawyerFee,
          handova_fee_ngn: platformFee,
          processing_fee_ngn: processingFee,
        },
      }),
    });

    const result = await response.json();
    if (!response.ok || result?.status !== true || !result?.data?.authorization_url) {
      throw new Error(result?.message || 'Paystack initialization failed');
    }

    const { error: saveError } = await admin
      .from('legal_service_payments')
      .update({
        authorization_url: result.data.authorization_url,
        updated_at: new Date().toISOString(),
      })
      .eq('id', payment.id)
      .eq('status', 'pending');

    if (saveError) throw saveError;

    return respond({
      payment_id: payment.id,
      reference: payment.paystack_reference,
      lawyer_fee: lawyerFee,
      handova_fee: platformFee,
      processing_fee: processingFee,
      total: totalNaira,
      authorization_url: result.data.authorization_url,
      reused: false,
    });
  } catch (error) {
    console.error('Legal-service payment initialization failed:', error);
    return respond({
      error: error instanceof Error ? error.message : 'Payment initialization failed',
    }, 400);
  }
});
