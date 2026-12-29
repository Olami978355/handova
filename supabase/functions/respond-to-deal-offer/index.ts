import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createSupabaseClient, createAdminClient } from '../_shared/supabase.ts';
import { logDealAction, corsHeaders } from '../_shared/utils.ts';

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  try {
    const supabase = createSupabaseClient(req);
    const adminSupabase = createAdminClient();
    const { offerId, accept } = await req.json();

    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) throw new Error('Unauthorized');

    const { data: offer, error: fetchError } = await adminSupabase
      .from('custom_deal_offers')
      .select('*')
      .eq('id', offerId)
      .single();
    if (fetchError || !offer) {
      console.error('Offer fetch failed. offerId:', offerId, 'error:', JSON.stringify(fetchError));
      throw new Error(fetchError ? `Offer lookup failed: ${fetchError.message}` : 'Offer not found');
    }

    // Only the person the offer was made to can respond to it
    if (user.id !== offer.offered_to) {
      throw new Error('Permission denied. Only the offer recipient can respond.');
    }

    if (offer.status !== 'pending') {
      throw new Error(`This offer has already been ${offer.status}.`);
    }

    if (!accept) {
      const { error: declineError } = await adminSupabase
        .from('custom_deal_offers')
        .update({ status: 'declined' })
        .eq('id', offerId);
      if (declineError) throw declineError;

      return new Response(JSON.stringify({ success: true, dealCreated: false }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      });
    }

    const { data: feeFlag, error: feeFlagError } = await adminSupabase
      .from('feature_flags')
      .select('enabled')
      .eq('key', 'fee_model_v2')
      .maybeSingle();

    if (feeFlagError) {
      throw new Error('Unable to verify the transaction fee configuration.');
    }
    if (!feeFlag?.enabled) {
      throw new Error('Deal creation is temporarily unavailable while the transaction fee model is disabled.');
    }

    const { data: offererProfile, error: offererProfileError } = await adminSupabase
      .from('profiles')
      .select('id, role')
      .eq('id', offer.offered_by)
      .single();

    if (offererProfileError || !offererProfile) {
      console.error('Offerer profile lookup failed:', offererProfileError);
      throw new Error('Unable to verify the offer creator.');
    }

    const { data: propertyData, error: propertyError } = await adminSupabase
      .from('properties')
      .select('owner_id, company_id')
      .eq('id', offer.property_id)
      .single();

    if (propertyError || !propertyData || !propertyData.owner_id) {
      console.error('Property lookup failed for offer:', offerId, propertyError);
      throw new Error('Unable to verify property ownership and listing type.');
    }

    const isAgent = offererProfile?.role === 'agent';
    const platformFee = propertyData?.company_id
      ? 0
      : Math.round(offer.agreed_price * 0.02);
    const agentFee = 0;
    const landlordPayout = offer.agreed_price;

    const dealPayload: Record<string, unknown> = {
      property_id: offer.property_id,
      tenant_id: offer.offered_to,
      landlord_id: propertyData?.owner_id || offer.offered_by,
      amount: offer.agreed_price,
      platform_fee: platformFee,
      agent_fee: agentFee,
      agent_commission_rate: 0,
      agency_fee: 0,
      landlord_payout: landlordPayout,
      status: 'agreement_draft',
      move_in_date: offer.move_in_date || null,
      notes: offer.note || null,
      duration: offer.duration || null,
    };
    if (isAgent) {
      dealPayload.agent_id = offer.offered_by;
    }

    const { data: newDeal, error: dealError } = await adminSupabase
      .from('deals')
      .insert(dealPayload)
      .select()
      .single();
    if (dealError) {
      const constraintErrorText = [
        dealError.message,
        dealError.details,
        dealError.hint,
      ].filter(Boolean).join(' ');

      if (
        dealError.code === '23505' &&
        constraintErrorText.includes('deals_one_active_per_property')
      ) {
        throw new Error('This property already has an active deal. No new deal was created.');
      }
      throw new Error('Deal creation failed: ' + dealError.message);
    }

    const { error: acceptError } = await adminSupabase
      .from('custom_deal_offers')
      .update({ status: 'accepted' })
      .eq('id', offerId);
    if (acceptError) throw acceptError;

    await logDealAction(adminSupabase, newDeal.id, 'deal_created', user.id, {
      source: 'custom_deal_offer',
      offer_id: offerId,
    });

    return new Response(JSON.stringify({ success: true, dealCreated: true, dealId: newDeal.id }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error('Respond to deal offer error:', error);
    return new Response(JSON.stringify({ error: errorMessage }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 400,
    });
  }
});
