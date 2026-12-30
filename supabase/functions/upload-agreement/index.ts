import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createSupabaseClient, createAdminClient, getServiceRoleKey } from '../_shared/supabase.ts';
import { logDealAction, corsHeaders } from '../_shared/utils.ts';

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabase = createSupabaseClient(req);
    const adminSupabase = createAdminClient();
    
    // 1. Parse form data
    const formData = await req.formData();
    const dealId = formData.get('dealId') as string;
    const file = formData.get('file') as File;

    if (!dealId || !file) {
      throw new Error('Missing dealId or file');
    }

    // 2. Validate file (PDF or Image, max 20MB)
    const allowedTypes = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
    if (!allowedTypes.includes(file.type)) {
      throw new Error('Only PDF and image files (JPG, PNG, WebP) are allowed');
    }
    if (file.size === 0 || file.size > 20 * 1024 * 1024) {
      throw new Error('File must be between 1 byte and 20MB');
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const startsWith = (...signature: number[]) =>
      signature.every((value, index) => bytes[index] === value);

    const isPdf = startsWith(0x25, 0x50, 0x44, 0x46, 0x2D);
    const isJpeg = startsWith(0xFF, 0xD8, 0xFF);
    const isPng = startsWith(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A);
    const isWebp = bytes.length >= 12 &&
      String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
      String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP';

    const validSignature =
      (file.type === 'application/pdf' && isPdf) ||
      (file.type === 'image/jpeg' && isJpeg) ||
      (file.type === 'image/png' && isPng) ||
      (file.type === 'image/webp' && isWebp);

    if (!validSignature) {
      throw new Error('The file content does not match its declared file type.');
    }

    // 3. Verify caller authentication
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) throw new Error('Unauthorized');

    // 4. Fetch deal details
    const { data: deal, error: dealError } = await adminSupabase
      .from('deals')
      .select('*, properties(*)')
      .eq('id', dealId)
      .single();

    if (dealError || !deal) throw new Error('Deal not found');

    // Do not allow agreement methods to overwrite one another.
    if (deal.agreement_source === 'in_person' ||
        deal.agreement_source === 'generated' ||
        deal.agreement_source === 'uploaded' ||
        deal.agreement_url ||
        deal.agreement_path) {
      throw new Error('An agreement route or document has already been selected for this deal.');
    }

    if (!['agreement_draft', 'agreement_sent'].includes(deal.status)) {
      throw new Error('This deal is no longer accepting an uploaded agreement.');
    }

    // 5. Validate caller has permission (landlord or agent)
    if (user.id !== deal.landlord_id && user.id !== deal.agent_id) {
      throw new Error('Permission denied. Only the landlord or agent can upload the agreement.');
    }

    // 6. Upload to Storage
    const extensionByType: Record<string, string> = {
      'application/pdf': 'pdf',
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
    };

    const filePath = `${dealId}/uploaded-${crypto.randomUUID()}.${extensionByType[file.type]}`;
    const { error: uploadError } = await adminSupabase.storage
      .from('agreements')
      .upload(filePath, bytes, {
        contentType: file.type,
        upsert: false,
      });

    if (uploadError) throw uploadError;

    const { data: signedData, error: signedError } = await adminSupabase.storage
      .from('agreements')
      .createSignedUrl(filePath, 60 * 10);

    if (signedError || !signedData?.signedUrl) {
      await adminSupabase.storage.from('agreements').remove([filePath]);
      throw new Error('Could not create a secure agreement viewing link.');
    }

    // Save the private storage path, not a permanent public URL.
    const { data: claimedDeal, error: updateError } = await adminSupabase
      .from('deals')
      .update({
        status: 'agreement_draft',
        agreement_source: 'uploaded',
        agreement_path: filePath,
        agreement_url: signedData.signedUrl,
        updated_at: new Date().toISOString()
      })
      .eq('id', dealId)
      .in('status', ['agreement_draft', 'agreement_sent'])
      .is('agreement_source', null)
      .is('agreement_path', null)
      .is('agreement_url', null)
      .select('id')
      .maybeSingle();

    if (updateError || !claimedDeal) {
      await adminSupabase.storage.from('agreements').remove([filePath]);
      if (updateError) throw updateError;
      throw new Error('Another agreement route was selected. Refresh the deal and try again.');
    }

    // 8. Log action
    await logDealAction(adminSupabase, dealId, 'agreement_uploaded', user.id, {
      file_path: filePath,
    });

    // 9. Notify tenant
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = getServiceRoleKey();

    if (supabaseUrl && serviceRoleKey) {
      await fetch(`${supabaseUrl}/functions/v1/send-notification`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${serviceRoleKey}`,
        },
        body: JSON.stringify({
          user_id: deal.tenant_id,
          title: 'Tenancy Agreement Ready',
          body: `Your tenancy agreement for ${deal.properties.title} is ready for review. Please review and sign.`,
          link: `/deals/${dealId}`,
          type: 'deal_state_change',
        }),
      });

      if (deal.agent_id && user.id !== deal.agent_id) {
        await fetch(`${supabaseUrl}/functions/v1/send-notification`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${serviceRoleKey}`,
          },
          body: JSON.stringify({
            user_id: deal.agent_id,
            title: 'Agreement Uploaded',
            body: `The tenancy agreement for ${deal.properties.title} has been uploaded.`,
            link: `/deals/${dealId}`,
            type: 'deal_state_change',
          }),
        });
      }
    }

    return new Response(JSON.stringify({ success: true, agreement_url: signedData.signedUrl, agreement_path: filePath }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    });
  } catch (error) {
    console.error('Upload agreement error:', error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 400,
    });
  }
});
