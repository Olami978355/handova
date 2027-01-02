import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createSupabaseClient, createAdminClient, getServiceRoleKey } from '../_shared/supabase.ts';
import { corsHeaders } from '../_shared/utils.ts';

// Strict on purpose: case, punctuation, "&" vs "AND" and "LTD" vs "LIMITED" are ignored.
// Anything else is a mismatch and goes to admin review.
const normalizeName = (s: string) =>
  s.toUpperCase()
    .replace(/&/g, ' AND ')
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(/\bLIMITED\b/g, 'LTD')
    .replace(/\s+/g, ' ')
    .trim();

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabase = createSupabaseClient(req);
    const adminSupabase = createAdminClient();
    const { accountNumber: submittedAccountNumber, bankCode: submittedBankCode } = await req.json();

    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) throw new Error('Unauthorized');

    const normalizedAccountNumber = String(submittedAccountNumber ?? '').replace(/\s/g, '');
    const bankCode = String(submittedBankCode ?? '').trim();

    if (!/^\d{10}$/.test(normalizedAccountNumber)) {
      throw new Error('Account number must be 10 digits.');
    }
    if (!bankCode || bankCode.length > 20) {
      throw new Error('A valid bank code is required.');
    }

    const paystackSecret = Deno.env.get('PAYSTACK_SECRET_KEY');
    if (!paystackSecret) throw new Error('PAYSTACK_SECRET_KEY not set');

    const { data: callerProfile } = await adminSupabase
      .from('profiles').select('role, is_lawyer').eq('id', user.id).single();
    const isCompany = callerProfile?.role === 'company';

    // Resolve every account on the server. Never trust an account name
    // submitted by the browser when registering a payout recipient.
    const resolveUrl = `https://api.paystack.co/bank/resolve?account_number=${encodeURIComponent(normalizedAccountNumber)}&bank_code=${encodeURIComponent(bankCode)}`;
    const doResolve = async () => {
      const response = await fetch(resolveUrl, {
        headers: { Authorization: `Bearer ${paystackSecret}` },
      });
      if (!response.ok) throw new Error('Bank account verification is temporarily unavailable.');
      return await response.json();
    };

    let resolved = await doResolve();
    if (!resolved.status || !resolved.data?.account_name) {
      await new Promise((r) => setTimeout(r, 1500));
      resolved = await doResolve();
    }

    if (!resolved.status || !resolved.data?.account_name) {
      throw new Error('Could not verify this account with the bank. Check the account number and bank.');
    }

    const recipientName = String(resolved.data.account_name).trim();
    const accountNumber = String(resolved.data.account_number || normalizedAccountNumber);
    const resolvedName = recipientName;

    if (!/^\d{10}$/.test(accountNumber)) {
      throw new Error('The bank returned an invalid account number.');
    }

    // Lawyers use a separate payout registry. Do not create a transfer
    // recipient or write lawyer payout details into the shared profile.
    if (callerProfile?.role === 'lawyer' || callerProfile?.is_lawyer) {
      const { data: existingLawyerAccount, error: existingLawyerError } =
        await adminSupabase
          .from('lawyer_payout_accounts')
          .select('account_number, bank_code, verification_status, paystack_subaccount_code, reviewed_by, reviewed_at, review_note')
          .eq('lawyer_id', user.id)
          .maybeSingle();

      if (existingLawyerError) throw existingLawyerError;

      if (existingLawyerAccount?.verification_status === 'processing') {
        return new Response(JSON.stringify({
          success: false,
          error: 'Your payout account is currently being processed by Handova. Please wait for the review to finish before changing these details.',
        }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          status: 409,
        });
      }

      const unchanged = existingLawyerAccount?.account_number === accountNumber &&
        existingLawyerAccount?.bank_code === bankCode;

      const { error: lawyerAccountError } = await adminSupabase
        .from('lawyer_payout_accounts')
        .upsert({
          lawyer_id: user.id,
          account_name: recipientName,
          account_number: accountNumber,
          bank_code: bankCode,
          verification_status: unchanged
            ? existingLawyerAccount.verification_status
            : 'pending_review',
          paystack_subaccount_code: unchanged
            ? existingLawyerAccount.paystack_subaccount_code
            : null,
          reviewed_by: unchanged ? existingLawyerAccount.reviewed_by : null,
          reviewed_at: unchanged ? existingLawyerAccount.reviewed_at : null,
          review_note: unchanged ? existingLawyerAccount.review_note : null,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'lawyer_id' });

      if (lawyerAccountError) throw lawyerAccountError;

      const supabaseUrl = Deno.env.get('SUPABASE_URL');
      const serviceRoleKey = getServiceRoleKey();

      if (supabaseUrl && serviceRoleKey && !unchanged) {
        try {
          await fetch(`${supabaseUrl}/functions/v1/send-notification`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${serviceRoleKey}`,
            },
            body: JSON.stringify({
              user_id: user.id,
              title: 'Lawyer payout details submitted',
              body: 'Your bank account details have been submitted for admin review. Lawyer payments will only be enabled after approval.',
              link: '/profile',
              type: 'security_alert',
            }),
          });
        } catch (notifyErr) {
          console.error('Lawyer payout notification failed:', notifyErr);
        }
      }

      if (callerProfile?.role === 'lawyer') return new Response(JSON.stringify({
        success: true,
        verification: unchanged
          ? existingLawyerAccount.verification_status
          : 'pending_review',
        message: unchanged
          ? 'Your existing payout account details are unchanged.'
          : 'Bank details submitted for admin review.',
      }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      });
    }

    let company: { name: string; verification_status: string } | null = null;

    if (isCompany) {
      const { data: c } = await adminSupabase
        .from('companies').select('name, verification_status').eq('id', user.id).single();
      if (!c) throw new Error('Company profile not found.');
      company = c;
    }

    // Create a Paystack transfer recipient now, so release-funds later
    // just reads a cached recipient_code instead of creating one on the fly.
    const recipientRes = await fetch('https://api.paystack.co/transferrecipient', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${paystackSecret}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        type: 'nuban',
        name: recipientName,
        account_number: accountNumber,
        bank_code: bankCode,
        currency: 'NGN',
      }),
    });
    const recipientData = await recipientRes.json();

    if (!recipientData.status) {
      throw new Error(recipientData.message || 'Failed to register bank account with Paystack');
    }

    const recipientCode = recipientData.data.recipient_code;

    // Company accounts: record what was checked. The payout gate only pays a recipient code
    // that matches this record, so any later change fails closed until re-verified.
    let verification: 'verified' | 'pending_review' | null = null;
    if (isCompany && company) {
      const nameMatches = normalizeName(resolvedName) === normalizeName(company.name);
      verification = nameMatches && company.verification_status === 'verified' ? 'verified' : 'pending_review';
      const nowIso = new Date().toISOString();
      const { error: checkError } = await adminSupabase
        .from('company_payout_accounts')
        .upsert({
          company_id: user.id,
          bank_code: bankCode,
          account_number: accountNumber,
          account_name_resolved: resolvedName,
          paystack_recipient_code: recipientCode,
          verification_status: verification,
          verified_by: null,
          verified_at: verification === 'verified' ? nowIso : null,
          updated_by: user.id,
          updated_at: nowIso,
        }, { onConflict: 'company_id' });
      if (checkError) throw checkError;
    }

    // Update the shared profile only after the company verification record
    // succeeds. If this update fails, the recipient-code mismatch blocks payout.
    const { error: updateError } = await adminSupabase
      .from('profiles')
      .update({
        bank_account_name: recipientName,
        bank_account_number: accountNumber,
        bank_code: bankCode,
        paystack_recipient_code: recipientCode,
        updated_at: new Date().toISOString(),
      })
      .eq('id', user.id);

    if (updateError) throw updateError;

    // Security alert: notify the account owner immediately whenever payout bank details
    // change, so an unauthorized change is noticed right away.
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = getServiceRoleKey();
    if (supabaseUrl && serviceRoleKey) {
      try {
        const reviewNote = verification === 'pending_review'
          ? ' This account is pending review before payouts can be sent to it.'
          : '';
        await fetch(`${supabaseUrl}/functions/v1/send-notification`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${serviceRoleKey}` },
          body: JSON.stringify({
            user_id: user.id,
            title: 'Payout Bank Details Changed',
            body: `Your payout account was updated to ${recipientName}, account ending ${String(accountNumber).slice(-4)}.${reviewNote} If this wasn't you, contact support immediately.`,
            link: '/profile',
            type: 'security_alert',
          }),
        });
      } catch (notifyErr) {
        console.error('Failed to send bank-details-changed notification:', notifyErr);
      }
    }

    return new Response(JSON.stringify({ success: true, recipientCode, verification }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    });
  } catch (error) {
    console.error('Save bank details error:', error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 400,
    });
  }
});
