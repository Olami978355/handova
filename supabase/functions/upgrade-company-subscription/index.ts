import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createAdminClient } from '../_shared/supabase.ts';
import { corsHeaders } from '../_shared/utils.ts';
import { closeUnpaidCheckout } from '../_shared/checkout.ts';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

const PRICE = { monthly: { pro: 9500, pro_max: 24500, days: 30.44 }, yearly: { pro: 95000, pro_max: 245000, days: 365.25 } };

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const supabase = createAdminClient();
  try {
    const token = req.headers.get('Authorization')?.replace(/^Bearer /, '') ?? '';
    const { data: auth, error: authError } = await supabase.auth.getUser(token);
    if (authError || !auth.user) return json({ error: 'Sign in again.' }, 401);

    const { data: account, error: accountError } = await supabase
      .from('profiles').select('role').eq('id', auth.user.id).single();
    if (accountError) throw accountError;
    if (String(account?.role) !== 'company') return json({ error: 'Pro Max is for company accounts.' }, 403);

    const { data: sub, error: subError } = await supabase.from('company_subscriptions')
      .select('id, billing_interval, current_period_end')
      .eq('company_user_id', auth.user.id).eq('plan_code', 'pro').eq('status', 'active')
      .eq('billing_method', 'manual').gt('current_period_end', new Date().toISOString())
      .maybeSingle();
    if (subError) throw subError;
    if (!sub) return json({ error: 'An active Pro plan is needed to upgrade.' }, 409);

    const price = PRICE[sub.billing_interval as 'monthly' | 'yearly'];
    const daysLeft = (new Date(sub.current_period_end).getTime() - Date.now()) / 86400000;
    const amount = Math.max(100, Math.round((price.pro_max - price.pro) * daysLeft / price.days));

    const body = await req.json().catch(() => ({}));
    if (body?.preview === true) return json({ amount });

    const secretKey = Deno.env.get('PAYSTACK_SECRET_KEY');
    const email = auth.user.email;
    if (!secretKey || !email) return json({ error: 'Payment is unavailable.' }, 503);

    const { data: open, error: openError } = await supabase.from('company_subscription_payments')
      .select('id, provider_reference, metadata')
      .eq('subscription_id', sub.id).eq('status', 'pending').maybeSingle();
    if (openError) throw openError;
    if (open) {
      const blocked = await closeUnpaidCheckout(supabase, open, secretKey);
      if (blocked) return json({ error: blocked }, 409);
    }

    const reference = `HND_UPG_${crypto.randomUUID()}`;
    const { data: payment, error: paymentError } = await supabase.from('company_subscription_payments')
      .insert({
        subscription_id: sub.id, amount, currency: 'NGN', status: 'pending',
        provider: 'paystack', provider_reference: reference, billing_method: 'manual',
        metadata: {
          payment_type: 'company_upgrade', user_id: auth.user.id,
          period_end: sub.current_period_end, new_amount: price.pro_max,
        },
      })
      .select('id').single();
    if (paymentError) throw paymentError;

    const response = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email, amount: amount * 100, currency: 'NGN', reference,
        callback_url: `${(Deno.env.get('SITE_URL') || 'https://handova.ng').replace(/\/+$/, '')}/subscription?payment=return`,
        metadata: { payment_type: 'company_upgrade' },
      }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result?.data?.authorization_url) {
      await supabase.from('company_subscription_payments')
        .update({ status: 'failed', failure_reason: 'Paystack rejected initialization' })
        .eq('id', payment.id);
      return json({ error: 'Checkout could not start. Try again.' }, 502);
    }
    return json({ authorization_url: result.data.authorization_url, amount });
  } catch (error) {
    console.error('Upgrade error:', error);
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
});
