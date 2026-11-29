import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createSupabaseClient, createAdminClient } from '../_shared/supabase.ts';
import { corsHeaders } from '../_shared/utils.ts';

const jsonHeaders = {
  ...corsHeaders,
  'Content-Type': 'application/json',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      headers: jsonHeaders,
      status: 405,
    });
  }

  try {
    const userClient = createSupabaseClient(req);
    const adminClient = createAdminClient();

    const {
      data: { user },
      error: authError,
    } = await userClient.auth.getUser();

    if (authError || !user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        headers: jsonHeaders,
        status: 401,
      });
    }

    const body = await req.json();
    const paths = body?.paths;

    if (
      !Array.isArray(paths) ||
      paths.length < 1 ||
      paths.length > 3 ||
      paths.some((path: unknown) =>
        typeof path !== 'string' ||
        !path.startsWith(`${user.id}/`) ||
        path.split('/').length !== 2 ||
        !path.split('/')[1] ||
        path.includes('..') ||
        path.includes('\\') ||
        path.includes('?') ||
        path.includes('#')
      )
    ) {
      return new Response(JSON.stringify({ error: 'Invalid upload paths' }), {
        headers: jsonHeaders,
        status: 400,
      });
    }

    const uniquePaths = [...new Set(paths as string[])];

    // Fail closed: if either lookup fails, no object is deleted.
    const { data: privateProfile, error: privateError } = await adminClient
      .from('profiles_private')
      .select('nin_doc_url')
      .eq('id', user.id)
      .maybeSingle();

    if (privateError) throw privateError;

    const { data: requests, error: requestsError } = await adminClient
      .from('verification_requests')
      .select('nin_doc_url, business_reg_url, lasrera_doc_url')
      .eq('user_id', user.id);

    if (requestsError) throw requestsError;

    const referenced = new Set<string>();

    const addReference = (value: unknown) => {
      if (typeof value === 'string' && value.length > 0) {
        referenced.add(value);
        // Also recognise historical values stored as bucket URLs.
        const marker = '/verification-docs/';
        if (value.includes(marker)) {
          referenced.add(value.split(marker)[1].split('?')[0]);
        }
      }
    };

    addReference(privateProfile?.nin_doc_url);

    for (const request of requests ?? []) {
      addReference(request.nin_doc_url);
      addReference(request.business_reg_url);
      addReference(request.lasrera_doc_url);
    }

    const safeToDelete = uniquePaths.filter((path) => !referenced.has(path));
    const retained = uniquePaths.filter((path) => referenced.has(path));

    if (safeToDelete.length > 0) {
      const { error: deleteError } = await adminClient.storage
        .from('verification-docs')
        .remove(safeToDelete);

      if (deleteError) throw deleteError;
    }

    return new Response(JSON.stringify({
      success: true,
      deletedCount: safeToDelete.length,
      retainedCount: retained.length,
    }), {
      headers: jsonHeaders,
      status: 200,
    });
  } catch (error) {
    console.error('Verification upload cleanup failed:', error);
    return new Response(JSON.stringify({
      error: 'Could not safely clean up unused verification uploads',
    }), {
      headers: jsonHeaders,
      status: 500,
    });
  }
});
