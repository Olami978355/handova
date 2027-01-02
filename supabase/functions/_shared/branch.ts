import { createSupabaseClient } from './supabase.ts';

export async function managesBranch(req: Request, branchId: string | null | undefined, permission: string) {
  if (!branchId) return false;
  const { data } = await createSupabaseClient(req).rpc('company_user_can_access_branch', {
    p_branch_id: branchId,
    p_permission: permission,
  });
  return data === true;
}
