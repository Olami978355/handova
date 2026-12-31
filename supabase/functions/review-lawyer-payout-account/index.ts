import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createAdminClient } from '../_shared/supabase.ts';
import { corsHeaders } from '../_shared/utils.ts';

const respond = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return respond({ error: 'Method not allowed' }, 405);

  try {
    const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
    if (!token) return respond({ error: 'Authentication required' }, 401);

    const admin = createAdminClient();
    const { data: auth, error: authError } = await admin.auth.getUser(token);
    if (authError || !auth.user) return respond({ error: 'Invalid authentication' }, 401);

    const { data: profile, error: profileError } = await admin.from('profiles')
      .select('role').eq('id', auth.user.id).single();
    if (profileError || profile?.role !== 'admin') {
      return respond({ error: 'Only administrators can review payout accounts' }, 403);
    }

    const body = await req.json();

    if (body?.action === 'list') {
      const { data: rows, error } = await admin.from('lawyer_payout_accounts')
        .select('id, lawyer_id, account_name, account_number, bank_code, bank_name, verification_status, review_note, created_at')
        .in('verification_status', ['pending_review', 'rejected', 'processing'])
        .order('created_at', { ascending: true });
      if (error) throw error;

      const ids = [...new Set((rows || []).map((r: any) => r.lawyer_id))];
      let profileMap: Record<string, any> = {};
      if (ids.length) {
        const { data: profiles, error: usersError } = await admin.from('profiles')
          .select('id, full_name, email')
          .in('id', ids);
        if (usersError) throw usersError;
        profileMap = Object.fromEntries((profiles || []).map((p: any) => [p.id, p]));
      }

      return respond({
        success: true,
        accounts: (rows || []).map((row: any) => ({
          ...row,
          lawyer: profileMap[row.lawyer_id] || null,
        })),
      });
    }

    const lawyerId = body?.lawyer_id;
    const decision = body?.decision;
    const reviewNote = typeof body?.review_note === 'string'
      ? body.review_note.trim().slice(0, 1000) : null;

    if (typeof lawyerId !== 'string' || !['approve', 'reject'].includes(decision)) {
      return respond({ error: 'Invalid review details' }, 400);
    }

    const { data: payout, error: payoutError } = await admin.from('lawyer_payout_accounts')
      .select('*').eq('lawyer_id', lawyerId).maybeSingle();
    if (payoutError) throw payoutError;
    if (!payout) return respond({ error: 'Payout account not found' }, 404);

    if (decision === 'reject') {
      const { data: updated, error } = await admin.from('lawyer_payout_accounts')
        .update({
          verification_status: 'rejected',
          reviewed_by: auth.user.id,
          reviewed_at: new Date().toISOString(),
          review_note: reviewNote,
          updated_at: new Date().toISOString(),
        })
        .eq('lawyer_id', lawyerId)
        .in('verification_status', ['pending_review', 'rejected'])
        .select('lawyer_id')
        .maybeSingle();
      if (error) throw error;
      if (!updated) return respond({ error: 'Account is already being processed or is no longer reviewable' }, 409);
      return respond({ success: true, verification_status: 'rejected' });
    }

    // Atomically claim the row before contacting Paystack. Concurrent approvals
    // cannot both create a subaccount for the same lawyer.
    const previousStatus = payout.verification_status;
    if (!['pending_review', 'rejected'].includes(previousStatus)) {
      return respond({ error: 'Account is not awaiting approval' }, 409);
    }

    const { data: claimed, error: claimError } = await admin.from('lawyer_payout_accounts')
      .update({ verification_status: 'processing', updated_at: new Date().toISOString() })
      .eq('lawyer_id', lawyerId)
      .eq('verification_status', previousStatus)
      .select('lawyer_id')
      .maybeSingle();

    if (claimError) throw claimError;
    if (!claimed) return respond({ error: 'Another administrator is already processing this account' }, 409);

    let subaccountCode = payout.paystack_subaccount_code;
    if (!subaccountCode) {
      const secret = Deno.env.get('PAYSTACK_SECRET_KEY');
      if (!secret) {
        await admin.from('lawyer_payout_accounts')
          .update({ verification_status: previousStatus })
          .eq('lawyer_id', lawyerId).eq('verification_status', 'processing');
        return respond({ error: 'Payment service is not configured' }, 503);
      }

      let response: Response;
      let result: any;

      try {
        response = await fetch('https://api.paystack.co/subaccount', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${secret}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            business_name: payout.account_name,
            settlement_bank: payout.bank_code,
            account_number: payout.account_number,
            percentage_charge: 0,
          }),
        });

        result = await response.json();
      } catch (error) {
        // The request may have reached Paystack even if we did not receive
        // a usable response. Keep the claim to prevent duplicate creation.
        console.error('Paystack subaccount outcome is uncertain:', error);
        return respond({
          error: 'Paystack did not return a reliable response. This account remains in processing. Reconcile it with Paystack before taking further action.',
        }, 502);
      }

      if (!response.ok) {
        const message = result?.message || 'Paystack subaccount creation failed';

        // A clear 4xx response is a rejected request. A 5xx response is
        // ambiguous: Paystack may have processed the request before failing.
        if (response.status >= 400 && response.status < 500) {
          const { error: resetError } = await admin.from('lawyer_payout_accounts')
            .update({
              verification_status: previousStatus,
              updated_at: new Date().toISOString(),
            })
            .eq('lawyer_id', lawyerId)
            .eq('verification_status', 'processing');

          if (resetError) {
            console.error('Could not restore payout review status:', resetError);
          }
        } else {
          console.error('Paystack returned an ambiguous server response:', {
            lawyerId,
            status: response.status,
          });
        }

        return respond({
          error: response.status >= 400 && response.status < 500
            ? message
            : 'Paystack returned a server error. This account remains in processing until its subaccount status is reconciled.',
        }, 502);
      }

      if (result?.status !== true || !result?.data?.subaccount_code) {
        // A successful HTTP response without a usable subaccount reference
        // is not enough evidence that no subaccount was created.
        console.error('Paystack response lacked a confirmed subaccount code:', { lawyerId });
        return respond({
          error: 'Paystack returned an incomplete response. This account remains in processing and must be reconciled before retrying.',
        }, 502);
      }

      subaccountCode = result.data.subaccount_code;
    }

    const { data: completed, error: completeError } = await admin.from('lawyer_payout_accounts')
      .update({
        verification_status: 'approved',
        paystack_subaccount_code: subaccountCode,
        reviewed_by: auth.user.id,
        reviewed_at: new Date().toISOString(),
        review_note: reviewNote,
        updated_at: new Date().toISOString(),
      })
      .eq('lawyer_id', lawyerId)
      .eq('verification_status', 'processing')
      .select('lawyer_id')
      .maybeSingle();

    if (completeError) throw completeError;
    if (!completed) {
      // Do not retry Paystack creation blindly. Reconcile the subaccount first.
      console.error('Subaccount created but payout approval could not be finalized:', {
        lawyerId, subaccountCode,
      });
      return respond({
        error: 'Paystack created the subaccount, but approval could not be saved. Contact technical support before retrying.',
      }, 500);
    }

    await admin.from('admin_audit_logs').insert({
      action: 'lawyer_payout_account_approved',
      performed_by: auth.user.id,
      target_type: 'lawyer_payout_account',
      target_id: lawyerId,
      details: { subaccount_code: subaccountCode },
    });

    return respond({ success: true, verification_status: 'approved' });
  } catch (error) {
    console.error('Review lawyer payout account failed:', error);
    return respond({ error: error instanceof Error ? error.message : 'Review failed' }, 500);
  }
});
