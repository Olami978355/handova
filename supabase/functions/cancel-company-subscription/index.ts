import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createAdminClient } from '../_shared/supabase.ts';
import { corsHeaders } from '../_shared/utils.ts';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  try {
    const db = createAdminClient();
    const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '');
    const { data: auth } = await db.auth.getUser(token);
    if (!auth?.user) return json({ error: 'Sign in again' }, 401);

    const { data: sub, error } = await db.from('company_subscriptions')
      .select('id, provider_subscription_code')
      .eq('company_user_id', auth.user.id).eq('billing_method', 'automatic')
      .eq('auto_renew_enabled', true).in('status', ['active', 'past_due']).maybeSingle();
    if (error) throw error;
    if (!sub?.provider_subscription_code) return json({ error: 'No renewing plan found' }, 404);

    const { data: secret, error: secretError } = await db.from('company_subscription_provider_credentials')
      .select('email_token').eq('subscription_id', sub.id).single();
    if (secretError) throw secretError;

    const res = await fetch('https://api.paystack.co/subscription/disable', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + Deno.env.get('PAYSTACK_SECRET_KEY'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: sub.provider_subscription_code, token: secret.email_token }),
    });
    const result = await res.json();
    if (!res.ok || !result?.status) return json({ error: 'Could not cancel. Try again.' }, 502);

    const now = new Date().toISOString();
    const { error: saveError } = await db.from('company_subscriptions')
      .update({ auto_renew_enabled: false, cancel_at_period_end: true, cancelled_at: now, updated_at: now })
      .eq('id', sub.id);
    if (saveError) throw saveError;
    return json({ success: true });
  } catch (error) {
    console.error('Cancel subscription error:', error);
    return json({ error: 'Could not cancel. Try again.' }, 500);
  }
});
