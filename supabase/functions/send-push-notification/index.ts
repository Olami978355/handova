import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import webpush from 'npm:web-push@3.6.7';
import { createAdminClient, getServiceRoleKey } from '../_shared/supabase.ts';
import { corsHeaders } from '../_shared/utils.ts';

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const callerToken = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const triggerSecret = Deno.env.get('PUSH_TRIGGER_SECRET');
    if (callerToken !== getServiceRoleKey() && !(triggerSecret && callerToken === triggerSecret)) {
      return new Response(JSON.stringify({ error: 'Not allowed' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 403,
      });
    }
    const { user_id, title, body, url } = await req.json();

    if (!user_id || !title || !body) {
      throw new Error('Missing required fields: user_id, title, body');
    }

    const vapidPublicKey = Deno.env.get('VAPID_PUBLIC_KEY');
    const vapidPrivateKey = Deno.env.get('VAPID_PRIVATE_KEY');
    const vapidEmail = Deno.env.get('VAPID_EMAIL');

    if (!vapidPublicKey || !vapidPrivateKey || !vapidEmail) {
      throw new Error('VAPID keys not configured');
    }

    const vapidSubject = vapidEmail.startsWith('mailto:') ? vapidEmail : `mailto:${vapidEmail}`;
    webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);

    const adminSupabase = createAdminClient();

    const { data: subscriptions, error } = await adminSupabase
      .from('push_subscriptions')
      .select('*')
      .eq('user_id', user_id);

    if (error) throw error;

    if (!subscriptions || subscriptions.length === 0) {
      return new Response(JSON.stringify({ success: true, sent: 0, message: 'No subscriptions found' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      });
    }

    const payload = JSON.stringify({ title, body, url: url || '/dashboard' });

    let sent = 0;
    let failed = 0;

    for (const sub of subscriptions) {
      try {
        await webpush.sendNotification(sub.subscription, payload);
        sent++;
      } catch (err: any) {
        failed++;
        // Clean up expired/invalid subscriptions
        if (err.statusCode === 404 || err.statusCode === 410) {
          await adminSupabase.from('push_subscriptions').delete().eq('id', sub.id);
        }
        console.error('PUSH_PROVIDER_ERROR', {
          subscription_id: sub.id,
          statusCode: err.statusCode ?? null,
          message: err.message ?? String(err),
          body: err.body ?? null,
          headers: err.headers ?? null,
        });
      }
    }

    return new Response(JSON.stringify({ success: true, sent, failed }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    });
  } catch (error) {
    console.error('send-push-notification error:', error);
    return new Response(JSON.stringify({ error: error.message }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 400,
    });
  }
});