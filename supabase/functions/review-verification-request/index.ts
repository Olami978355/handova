import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createSupabaseClient, createAdminClient } from '../_shared/supabase.ts';
import { corsHeaders } from '../_shared/utils.ts';

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    if (req.method !== 'POST') {
      throw new Error('Method not allowed');
    }

    const supabase = createSupabaseClient(req);
    const adminSupabase = createAdminClient();
    const { requestId, decision, rejectionReason } = await req.json();

    if (typeof requestId !== 'string' || !requestId.trim()) {
      throw new Error('A valid requestId is required');
    }

    if (!['approve', 'reject'].includes(decision)) {
      throw new Error('decision must be "approve" or "reject"');
    }

    if (
      decision === 'reject' &&
      (typeof rejectionReason !== 'string' || !rejectionReason.trim())
    ) {
      throw new Error('A rejection reason is required');
    }

    const { data: { user }, error: authError } = await supabase.auth.getUser();

    if (authError || !user) {
      throw new Error('Unauthorized');
    }

    const { data: callerProfile, error: callerError } = await adminSupabase
      .from('profiles')
      .select('role')
      .eq('id', user.id)
      .single();

    if (
      callerError ||
      !callerProfile ||
      !['admin', 'moderator'].includes(callerProfile.role)
    ) {
      throw new Error(
        'Permission denied. Only admins or moderators can review verification requests.'
      );
    }

    // The RPC locks the request and performs all status changes atomically.
    const { data: reviewResult, error: reviewError } = await adminSupabase.rpc(
      'admin_review_verification_request',
      {
        p_request_id: requestId,
        p_decision: decision,
        p_rejection_reason:
          decision === 'reject' ? rejectionReason.trim() : null,
        p_reviewed_by: user.id,
      }
    );

    if (reviewError) {
      throw new Error(reviewError.message);
    }

    if (!reviewResult?.request_type || !reviewResult?.status) {
      throw new Error('The verification review returned an invalid result');
    }

    const requestType = reviewResult.request_type;
    const isCompany = requestType === 'company';

    // These are supplementary records. The authoritative review transaction
    // has already committed and must not be partially rolled back by them.
    const { error: auditError } = await adminSupabase
      .from('admin_audit_logs')
      .insert({
        action: `verification_${decision === 'approve' ? 'approved' : 'rejected'}`,
        performed_by: user.id,
        target_type: 'verification_request',
        target_id: requestId,
        details: {
          user_id: reviewResult.user_id,
          request_type: requestType,
          reason: decision === 'reject' ? rejectionReason.trim() : null,
        },
      });

    if (auditError) {
      console.error('Verification audit log insert failed:', auditError);
    }

    const title = decision === 'approve'
      ? (isCompany ? 'Company Verification Approved' : 'Identity Review Approved')
      : 'Verification Update';

    const body = decision === 'approve'
      ? (isCompany
          ? 'Your company has been verified. Its business profile may now display the Verified business status. This approval does not verify the representative’s personal identity.'
          : 'Your identity document review has been approved. This is an internal identity status and does not create a public verified badge.')
      : `${isCompany ? 'Your company verification' : 'Your identity review'} was not approved. Reason: ${rejectionReason.trim()}`;

    const { error: notificationError } = await adminSupabase
      .from('notifications')
      .insert({
        user_id: reviewResult.user_id,
        title,
        body,
        type: decision === 'approve' ? 'verification_approved' : 'verification_rejected',
        link: isCompany ? '/company/verification' : '/verification',
      });

    if (notificationError) {
      console.error('Verification notification insert failed:', notificationError);
    }

    return new Response(JSON.stringify({
      success: true,
      requestType,
      status: reviewResult.status,
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    });
  } catch (error) {
    console.error('Review verification request error:', error);

    return new Response(JSON.stringify({
      error: error instanceof Error
        ? error.message
        : 'An unexpected error occurred',
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 400,
    });
  }
});
