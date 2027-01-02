import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createAdminClient } from '../_shared/supabase.ts';
import { corsHeaders } from '../_shared/utils.ts';
import { closeUnpaidCheckout } from '../_shared/checkout.ts';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

const PRICES: Record<string, Record<string, number>> = {
  pro: { monthly: 9500, yearly: 95000 },
  pro_max: { monthly: 24500, yearly: 245000 },
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const supabase = createAdminClient();

  try {
    const authHeader = req.headers.get('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return json({ error: 'Authentication required' }, 401);
    }

    const { data: auth, error: authError } =
      await supabase.auth.getUser(authHeader.slice(7));

    if (authError || !auth.user) {
      return json({ error: 'Authentication failed' }, 401);
    }

    const body = await req.json();
    const plan = body?.plan_code;
    const interval = body?.billing_interval;
    const billingMethod = body?.billing_method ?? 'manual';

    if (
      typeof plan !== 'string' ||
      !Object.hasOwn(PRICES, plan) ||
      typeof interval !== 'string' ||
      !Object.hasOwn(PRICES[plan], interval) ||
      !['manual', 'automatic'].includes(billingMethod)
    ) {
      return json({
        error: 'Choose a valid plan, billing interval, and billing method.',
      }, 400);
    }

    const { data: account, error: accountError } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', auth.user.id)
      .single();
    if (accountError) throw accountError;

    const role = String(account?.role ?? '');
    if (!['company', 'agent', 'landlord'].includes(role)) {
      return json({ error: 'Your account does not need a plan.' }, 403);
    }
    const individual = role !== 'company';
    if (individual && (plan !== 'pro' || billingMethod !== 'manual')) {
      return json({ error: 'This plan is for company accounts.' }, 403);
    }

    const amount = individual
      ? (interval === 'monthly' ? 4500 : 45000)
      : PRICES[plan][interval];
    const amountKobo = amount * 100;

    const planSecretNames: Record<string, Record<string, string>> = {
      pro: {
        monthly: 'PAYSTACK_PLAN_PRO_MONTHLY',
        yearly: 'PAYSTACK_PLAN_PRO_YEARLY',
      },
      pro_max: {
        monthly: 'PAYSTACK_PLAN_PRO_MAX_MONTHLY',
        yearly: 'PAYSTACK_PLAN_PRO_MAX_YEARLY',
      },
    };

    const paystackPlanCode = billingMethod === 'automatic'
      ? Deno.env.get(planSecretNames[plan][interval])
      : null;

    if (billingMethod === 'automatic' &&
        (!paystackPlanCode || !paystackPlanCode.startsWith('PLN_'))) {
      return json({
        error: 'Automatic renewal is not configured for this plan yet.',
      }, 503);
    }

    const secretKey = Deno.env.get('PAYSTACK_SECRET_KEY');
    if (!secretKey) return json({ error: 'Payment service is unavailable' }, 503);

    const email = auth.user.email;
    if (!email) return json({ error: 'Your account needs a verified email address.' }, 400);

    let { data: liveSubscription, error: liveError } = await supabase
      .from('company_subscriptions')
      .select('id, plan_code, billing_interval, billing_method, status, current_period_end, auto_renew_enabled, amount')
      .eq('company_user_id', auth.user.id)
      .in('status', ['pending', 'active', 'past_due'])
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (liveError) throw liveError;

    if (liveSubscription && liveSubscription.status !== 'pending') {
      const automatic = liveSubscription.billing_method === 'automatic' && liveSubscription.auto_renew_enabled;
      const ended = new Date(liveSubscription.current_period_end ?? 0).getTime() <= Date.now();
      if (automatic) return json({ error: 'Your plan already renews automatically.' }, 409);
      if (ended) {
        const { error } = await supabase.from('company_subscriptions')
          .update({ status: 'cancelled', updated_at: new Date().toISOString() })
          .eq('id', liveSubscription.id);
        if (error) throw error;
        liveSubscription = null;
      }
    }

    if (liveSubscription?.status === 'pending' && (
      liveSubscription.plan_code !== plan ||
      liveSubscription.billing_interval !== interval ||
      (liveSubscription.billing_method ?? 'manual') !== billingMethod ||
      Number(liveSubscription.amount) !== amount
    )) {
      const { data: old, error: oldError } = await supabase
        .from('company_subscription_payments')
        .select('id, provider_reference, metadata')
        .eq('subscription_id', liveSubscription.id)
        .eq('status', 'pending')
        .maybeSingle();
      if (oldError) throw oldError;

      if (old) {
        const check = await fetch(
          `https://api.paystack.co/transaction/verify/${encodeURIComponent(old.provider_reference)}`,
          { headers: { Authorization: `Bearer ${secretKey}` } },
        );
        const result = await check.json().catch(() => null);
        const state = result?.data?.status;
        const missing = result?.status === false && /not found/i.test(String(result?.message ?? ''));
        if (state === 'success') {
          return json({ error: 'Your last payment is being confirmed. Refresh in a minute.' }, 409);
        }
        if (!missing && !['abandoned', 'failed'].includes(state)) {
          return json({ error: 'Your last payment is still processing. Try again shortly.' }, 409);
        }
        const { error } = await supabase.from('company_subscription_payments')
          .update({
            status: 'failed',
            failure_reason: 'Replaced by a new checkout',
            metadata: { ...(old.metadata ?? {}), replaced: true },
          })
          .eq('id', old.id)
          .eq('status', 'pending');
        if (error) throw error;
      }

      const { error } = await supabase.from('company_subscriptions')
        .update({ status: 'failed', updated_at: new Date().toISOString() })
        .eq('id', liveSubscription.id)
        .eq('status', 'pending');
      if (error) throw error;
      liveSubscription = null;
    }

    if (liveSubscription && (
      liveSubscription.plan_code !== plan ||
      liveSubscription.billing_interval !== interval ||
      (liveSubscription.billing_method ?? 'manual') !== billingMethod
    )) {
      return json({
        error: 'Your existing subscription uses a different plan or billing method. Complete or resolve it before changing plans.',
      }, 409);
    }

    let subscriptionId: string;
    let reusablePayment: {
      id: string;
      provider_reference: string;
      metadata: Record<string, unknown> | null;
    } | null = null;

    if (liveSubscription) {
      subscriptionId = liveSubscription.id;

      const { data: latestPayment, error: latestPaymentError } = await supabase
        .from('company_subscription_payments')
        .select('id, status, provider_reference, metadata')
        .eq('subscription_id', subscriptionId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (latestPaymentError) throw latestPaymentError;

      if (latestPayment?.status === 'pending' && latestPayment.metadata?.payment_type === 'company_upgrade') {
        const blocked = await closeUnpaidCheckout(supabase, latestPayment as any, secretKey);
        if (blocked) return json({ error: blocked }, 409);
        latestPayment.status = 'failed';
      }

      if (latestPayment?.status === 'pending') {
        const authorizationUrl = latestPayment.metadata &&
          typeof latestPayment.metadata.authorization_url === 'string'
          ? latestPayment.metadata.authorization_url
          : null;

        if (!authorizationUrl) {
          return json({
            error: 'A previous checkout is unresolved. Do not start another payment until this reference has been reconciled.',
            reference: latestPayment.provider_reference,
            status: 'reconciliation_required',
          }, 409);
        }

        return json({
          authorization_url: authorizationUrl,
          reference: latestPayment.provider_reference,
          subscription_id: subscriptionId,
          amount,
          currency: 'NGN',
          billing_method: billingMethod,
          reused_checkout: true,
        });
      }

      if (
        latestPayment &&
        !['failed', 'successful'].includes(latestPayment.status)
      ) {
        return json({
          error: 'The previous subscription payment needs reconciliation before another checkout can be started.',
          reference: latestPayment.provider_reference,
          status: 'reconciliation_required',
        }, 409);
      }

      if (
        latestPayment?.status === 'successful' &&
        liveSubscription.status !== 'active'
      ) {
        return json({
          error: 'The previous payment succeeded but the subscription is not active. Reconciliation is required.',
          reference: latestPayment.provider_reference,
          status: 'reconciliation_required',
        }, 409);
      }
    } else {
      const { data: subscription, error: subscriptionError } = await supabase
        .from('company_subscriptions')
        .insert({
          company_user_id: auth.user.id,
          plan_code: plan,
          billing_interval: interval,
          amount,
          currency: 'NGN',
          status: 'pending',
          provider: 'paystack',
          billing_method: billingMethod,
          paystack_plan_code: paystackPlanCode,
          auto_renew_enabled: billingMethod === 'automatic',
        })
        .select('id')
        .single();

      if (subscriptionError?.code === '23505') {
        return json({
          error: 'A subscription checkout is already being created. Refresh and check your subscription before trying again.',
          status: 'checkout_conflict',
        }, 409);
      }

      if (subscriptionError || !subscription) {
        throw subscriptionError || new Error('Could not create subscription');
      }
      subscriptionId = subscription.id;
    }

    const reference = `HND_SUB_${crypto.randomUUID()}`;

    const { data: payment, error: paymentError } = await supabase
      .from('company_subscription_payments')
      .insert({
        subscription_id: subscriptionId,
        amount,
        currency: 'NGN',
        status: 'pending',
        provider: 'paystack',
        provider_reference: reference,
        billing_method: billingMethod,
        metadata: {
          payment_type: 'company_subscription',
          billing_method: billingMethod,
          plan_code: plan,
          billing_interval: interval,
          user_id: auth.user.id,
        },
      })
      .select('id')
      .single();

    if (paymentError?.code === '23505') {
      return json({
        error: 'A payment checkout already exists for this subscription. Refresh and continue the existing checkout.',
        status: 'checkout_conflict',
      }, 409);
    }

    if (paymentError || !payment) {
      throw paymentError || new Error('Could not create subscription payment');
    }

    const { error: referenceError } = await supabase
      .from('company_subscriptions')
      .update({
        provider_reference: reference,
        paystack_plan_code: paystackPlanCode,
        amount,
        updated_at: new Date().toISOString(),
      })
      .eq('id', subscriptionId);

    if (referenceError) throw referenceError;

    let response: Response;
    try {
      response = await fetch('https://api.paystack.co/transaction/initialize', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${secretKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email,
          ...(billingMethod === 'automatic'
            ? { plan: paystackPlanCode }
            : { amount: amountKobo }),
          currency: 'NGN',
          reference,
          callback_url: `${(
            Deno.env.get('SITE_URL') ||
            'https://handova.ng'
          ).replace(/\/+$/, '')}/subscription?payment=return`,
          metadata: {
            payment_type: 'company_subscription',
            billing_method: billingMethod,
            subscription_id: subscriptionId,
            subscription_payment_id: payment.id,
            plan_code: plan,
            billing_interval: interval,
            user_id: auth.user.id,
          },
        }),
      });
    } catch (error) {
      console.error('Subscription Paystack initialization outcome unknown:', error);
      return json({
        error: 'Checkout initialization could not be confirmed. Do not retry yet; this payment needs reconciliation.',
        reference,
        status: 'reconciliation_required',
      }, 503);
    }

    const result = await response.json().catch(() => null);

    if (!response.ok || result?.status !== true || !result?.data?.authorization_url) {
      const reason = String(result?.message || 'Paystack rejected initialization').slice(0, 500);

      await supabase
        .from('company_subscription_payments')
        .update({ status: 'failed', failure_reason: reason })
        .eq('id', payment.id)
        .eq('status', 'pending');

      if (!liveSubscription) {
        await supabase
          .from('company_subscriptions')
          .update({ status: 'failed', updated_at: new Date().toISOString() })
          .eq('id', subscriptionId)
          .eq('status', 'pending');
      }

      return json({ error: result?.message || 'Paystack could not initialize payment.' }, 502);
    }

    const { data: savedCheckout, error: checkoutPersistenceError } =
      await supabase
        .from('company_subscription_payments')
        .update({
          metadata: {
            payment_type: 'company_subscription',
            plan_code: plan,
            billing_interval: interval,
            user_id: auth.user.id,
            billing_method: billingMethod,
            authorization_url: result.data.authorization_url,
            access_code: result.data.access_code ?? null,
          },
        })
        .eq('id', payment.id)
        .eq('status', 'pending')
        .select('id')
        .maybeSingle();

    const checkoutPersistenceWarning =
      Boolean(checkoutPersistenceError || !savedCheckout);

    if (checkoutPersistenceWarning) {
      console.error(
        'Paystack checkout initialized but checkout details were not persisted:',
        checkoutPersistenceError ?? 'Payment row was not updated',
        { reference, paymentId: payment.id },
      );
    }

    return json({
      authorization_url: result.data.authorization_url,
      reference,
      subscription_id: subscriptionId,
      amount,
      currency: 'NGN',
      billing_method: billingMethod,
      checkout_persistence_warning: checkoutPersistenceWarning,
    });
  } catch (error) {
    console.error('Subscription initialization error:', error);
    return json({
      error: 'Something went wrong. Please try again.',
    }, 500);
  }
});
