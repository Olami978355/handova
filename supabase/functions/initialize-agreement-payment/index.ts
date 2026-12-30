import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const paystackSecret = Deno.env.get('PAYSTACK_SECRET_KEY');

    if (!paystackSecret) throw new Error('Payment service is unavailable');

    const authorization = req.headers.get('Authorization');
    if (!authorization) return json({ error: 'Authentication required' }, 401);

    const userClient = createClient(url, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false },
    });

    const admin = createClient(url, serviceKey, {
      auth: { persistSession: false },
    });

    const token = authorization.replace(/^Bearer\s+/i, '');
    const { data: authData, error: authError } =
      await userClient.auth.getUser(token);

    if (authError || !authData.user) {
      return json({ error: 'Invalid session' }, 401);
    }

    const user = authData.user;
    const body = await req.json();
    const dealId = String(body.deal_id || '');

    if (!dealId) return json({ error: 'Deal ID is required' }, 400);

    const { data: deal, error: dealError } = await admin
      .from('deals')
      .select('id,landlord_id,agent_id,status,agreement_source,agreement_url,agreement_path')
      .eq('id', dealId)
      .maybeSingle();

    if (dealError) throw dealError;
    if (!deal) return json({ error: 'Deal not found' }, 404);

    const isLandlord = deal.landlord_id === user.id;
    const isAgent = deal.agent_id === user.id;

    if (!isLandlord && !isAgent) {
      return json({ error: 'You are not authorised to request this agreement' }, 403);
    }

    if (!['agreement_draft', 'pending_payment'].includes(deal.status)) {
      return json({ error: 'This deal is not ready for agreement generation' }, 409);
    }

    if (
      deal.agreement_source === 'in_person' ||
      deal.agreement_source === 'uploaded' ||
      (deal.agreement_source !== 'generated' &&
        (deal.agreement_url || deal.agreement_path))
    ) {
      return json({
        error: 'This deal is not using Handova agreement generation.',
        code: 'AGREEMENT_ROUTE_ALREADY_SELECTED',
      }, 409);
    }

    const { data: successful, error: successError } = await admin
      .from('agreement_payments')
      .select('id,status,generated_at')
      .eq('deal_id', dealId)
      .eq('status', 'succeeded')
      .maybeSingle();

    if (successError) throw successError;

    if (successful) {
      return json({
        already_paid: true,
        status: 'already_paid',
        payment_id: successful.id,
        already_generated: Boolean(successful.generated_at),
      });
    }

    const { data: existing, error: existingError } = await admin
      .from('agreement_payments')
      .select('id,provider_reference,authorization_url,status')
      .eq('deal_id', dealId)
      .in('status', ['initializing', 'initialized', 'unknown'])
      .maybeSingle();

    if (existingError) throw existingError;

    if (existing?.authorization_url && existing.status === 'initialized') {
      return json({
        authorization_url: existing.authorization_url,
        reference: existing.provider_reference,
        payment_id: existing.id,
        reused: true,
      });
    }

    if (existing) {
      return json({
        error: 'A previous checkout is still being confirmed. Please try again shortly.',
        status: 'reconciliation_required',
        reference: existing.provider_reference,
      }, 409);
    }

    const reference = `HND_AGR_${crypto.randomUUID()}`;

    const { data: payment, error: insertError } = await admin
      .from('agreement_payments')
      .insert({
        deal_id: dealId,
        requested_by: user.id,
        amount_kobo: 1000000,
        currency: 'NGN',
        status: 'initializing',
        provider: 'paystack',
        provider_reference: reference,
        metadata: {
          payment_type: 'agreement_payment',
          deal_id: dealId,
          requested_by: user.id,
          requested_amount: 1000000,
        },
      })
      .select('id')
      .single();

    if (insertError || !payment) {
      if (insertError?.code === '23505') {
        return json({
          error: 'A checkout already exists for this deal. Refresh and continue the existing payment.',
        }, 409);
      }
      throw insertError || new Error('Could not reserve agreement payment');
    }

    let response: Response;

    try {
      response = await fetch('https://api.paystack.co/transaction/initialize', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${paystackSecret}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email: user.email,
          amount: 1000000,
          currency: 'NGN',
          reference,
          callback_url: `${(
            req.headers.get('origin') ||
            Deno.env.get('SITE_URL') ||
            'https://rent-easy-ruby.vercel.app'
          ).replace(/\/+$/, '')}/deals/${dealId}?agreement_payment=return`,
          metadata: {
            payment_type: 'agreement_payment',
            agreement_payment_id: payment.id,
            deal_id: dealId,
            requested_by: user.id,
            requested_amount: 1000000,
          },
        }),
      });
    } catch (error) {
      console.error('Agreement checkout initialization outcome unknown:', error);
      await admin
        .from('agreement_payments')
        .update({ status: 'unknown' })
        .eq('id', payment.id)
        .eq('status', 'initializing');

      return json({
        error: 'Checkout could not be confirmed. Please wait while the payment is reconciled.',
        reference,
        status: 'reconciliation_required',
      }, 503);
    }

    const result = await response.json().catch(() => null);

    if (!response.ok || result?.status !== true || !result?.data?.authorization_url) {
      const reason = String(result?.message || 'Paystack rejected initialization').slice(0, 500);

      await admin
        .from('agreement_payments')
        .update({ status: 'failed', failure_reason: reason })
        .eq('id', payment.id)
        .eq('status', 'initializing');

      return json({ error: 'Paystack could not initialize this payment.' }, 502);
    }

    const { error: saveError } = await admin
      .from('agreement_payments')
      .update({
        status: 'initialized',
        authorization_url: result.data.authorization_url,
        access_code: result.data.access_code ?? null,
      })
      .eq('id', payment.id)
      .eq('status', 'initializing');

    if (saveError) {
      console.error('Agreement checkout persistence failed:', saveError);
      return json({
        error: 'Checkout was created but could not be confirmed. Do not pay again yet.',
        reference,
        status: 'reconciliation_required',
      }, 503);
    }

    return json({
      authorization_url: result.data.authorization_url,
      reference,
      payment_id: payment.id,
      amount: 10000,
      currency: 'NGN',
    });
  } catch (error) {
    console.error('Agreement payment initialization error:', error);
    return json({
      error: error instanceof Error ? error.message : 'Payment initialization failed',
    }, 500);
  }
});
