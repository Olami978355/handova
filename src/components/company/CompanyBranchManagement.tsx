import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';

type Branch = {
  id: string;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  manager_user_id: string | null;
  is_active: boolean;
  created_at: string;
};

type TeamMember = {
  member_id: string;
  full_name: string | null;
  username: string | null;
};

type Assignment = {
  id: string;
  branch_id: string;
  member_id: string;
  role: 'manager' | 'staff';
  permissions: Record<string, boolean>;
};

type Props = { companyId: string };

const PERMISSIONS = [
  ['view_financials', 'Can see money'],
] as const;

const EMPTY_PERMISSIONS: Record<string, boolean> = {};

export default function CompanyBranchManagement({ companyId }: Props) {
  const [branches, setBranches] = useState<Branch[]>([]);
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [state, setState] = useState('');
  const [selectedMembers, setSelectedMembers] = useState<Record<string, string>>({});
  const [roles, setRoles] = useState<Record<string, 'manager' | 'staff'>>({});
  const [permissions, setPermissions] = useState<Record<string, Record<string, boolean>>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');

    const [branchResult, memberResult, assignmentResult] = await Promise.all([
      supabase
        .from('company_branches')
        .select('id, name, address, city, state, manager_user_id, is_active, created_at')
        .eq('company_id', companyId)
        .order('created_at', { ascending: false }),
      supabase
        .from('company_members')
        .select('member_id')
        .eq('company_id', companyId)
        .eq('status', 'active'),
      supabase
        .from('company_branch_members')
        .select('id, branch_id, member_id, role, permissions')
    ]);

    if (branchResult.error) setError(branchResult.error.message);
    if (assignmentResult.error) setError(assignmentResult.error.message);

    const memberIds = (memberResult.data || []).map(row => row.member_id);
    let people: TeamMember[] = [];

    if (memberIds.length) {
      const { data, error: peopleError } = await supabase
        .from('public_profiles')
        .select('id, full_name, username')
        .in('id', memberIds);

      if (peopleError) setError(peopleError.message);
      people = (data || []).map(person => ({
        member_id: person.id,
        full_name: person.full_name,
        username: person.username,
      }));
    }

    setBranches((branchResult.data || []) as Branch[]);
    setTeam(people);
    setAssignments((assignmentResult.data || []) as Assignment[]);
    setLoading(false);
  }, [companyId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const createBranch = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (name.trim().length < 2) {
      setError('Enter a branch name with at least two characters.');
      return;
    }

    setSaving(true);
    setError('');
    setNotice('');

    const { error: insertError } = await supabase
      .from('company_branches')
      .insert({
        company_id: companyId,
        name: name.trim(),
        address: address.trim() || null,
        city: city.trim() || null,
        state: state.trim() || null,
      });

    if (insertError) {
      setError(insertError.message);
    } else {
      setName('');
      setAddress('');
      setCity('');
      setState('');
      setNotice('Branch created.');
      await loadData();
    }

    setSaving(false);
  };

  const toggleBranch = async (branch: Branch) => {
    setError('');
    setNotice('');

    const { error: updateError } = await supabase
      .from('company_branches')
      .update({ is_active: !branch.is_active })
      .eq('id', branch.id)
      .eq('company_id', companyId);

    if (updateError) setError(updateError.message);
    else {
      setNotice(`Branch ${branch.is_active ? 'deactivated' : 'activated'}.`);
      await loadData();
    }
  };

  const removeBranch = async (branch: Branch) => {
    if (!window.confirm(
      `Delete "${branch.name}"? Branches containing historical deals may not be deletable.`
    )) return;

    setError('');
    setNotice('');

    const { error: deleteError } = await supabase
      .from('company_branches')
      .delete()
      .eq('id', branch.id)
      .eq('company_id', companyId);

    if (deleteError) setError(deleteError.message);
    else {
      setNotice('Branch deleted.');
      await loadData();
    }
  };

  const saveAssignment = async (branch: Branch) => {
    const memberId = selectedMembers[branch.id];
    if (!memberId) {
      setError('Select an active team member first.');
      return;
    }

    const role = roles[branch.id] || 'staff';
    const memberPermissions = permissions[branch.id] || EMPTY_PERMISSIONS;

    setSaving(true);
    setError('');
    setNotice('');

    const { error: assignmentError } = await supabase
      .from('company_branch_members')
      .upsert({
        branch_id: branch.id,
        member_id: memberId,
        role,
        permissions: memberPermissions,
      }, { onConflict: 'branch_id,member_id' });

    if (assignmentError) {
      setError(assignmentError.message);
      setSaving(false);
      return;
    }

    const { error: managerError } = await supabase
      .from('company_branches')
      .update({
        manager_user_id: role === 'manager'
          ? memberId
          : branch.manager_user_id === memberId
            ? null
            : branch.manager_user_id,
      })
      .eq('id', branch.id)
      .eq('company_id', companyId);

    if (managerError) {
      setError(managerError.message);
    } else {
      setNotice('Branch assignment saved.');
      setSelectedMembers(current => ({ ...current, [branch.id]: '' }));
      await loadData();
    }

    setSaving(false);
  };

  const removeAssignment = async (assignment: Assignment) => {
    const member = team.find(person => person.member_id === assignment.member_id);
    if (!window.confirm(
      `Remove ${member?.full_name || 'this team member'} from this branch?`
    )) return;

    setError('');
    setNotice('');

    const branch = branches.find(item => item.id === assignment.branch_id);

    const { error: deleteError } = await supabase
      .from('company_branch_members')
      .delete()
      .eq('id', assignment.id);

    if (deleteError) {
      setError(deleteError.message);
      return;
    }

    if (branch?.manager_user_id === assignment.member_id) {
      const { error: managerError } = await supabase
        .from('company_branches')
        .update({ manager_user_id: null })
        .eq('id', branch.id)
        .eq('company_id', companyId);

      if (managerError) setError(managerError.message);
    }

    setNotice('Branch assignment removed.');
    await loadData();
  };

  const updatePermission = (
    branchId: string,
    key: string,
    enabled: boolean
  ) => {
    setPermissions(current => ({
      ...current,
      [branchId]: {
        ...(current[branchId] || EMPTY_PERMISSIONS),
        [key]: enabled,
      },
    }));
  };

  const assignedMemberIds = (branchId: string) =>
    assignments
      .filter(item => item.branch_id === branchId)
      .map(item => item.member_id);

  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState('');
  const [counts, setCounts] = useState<Record<string, number>>({});
  useEffect(() => {
    void supabase.from('properties').select('branch_id').eq('company_id', companyId).is('deleted_at', null)
      .then(({ data }) => {
        const next: Record<string, number> = {};
        (data || []).forEach(row => { if (row.branch_id) next[row.branch_id] = (next[row.branch_id] || 0) + 1; });
        setCounts(next);
      });
  }, [companyId]);

  const field = 'w-full rounded-lg border border-white/10 bg-[#0B0D10] px-3 py-3 text-base text-white outline-none focus:border-gold/50 sm:text-sm';
  const gold = 'rounded-lg bg-gold px-4 py-2.5 text-xs font-bold text-ink disabled:opacity-50';

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-bold text-white">Branches</h2>
        <button type="button" onClick={() => setAdding(!adding)} className="px-2 py-2 text-xs font-bold text-gold">
          {adding ? 'Close' : 'Add branch'}
        </button>
      </div>
      {error && <p className="text-sm text-danger">{error}</p>}
      {notice && <p className="text-sm text-white/60">{notice}</p>}
      {adding && (
        <form onSubmit={createBranch} className="grid gap-3 rounded-2xl border border-white/10 bg-[#14181e] p-5 sm:grid-cols-2">
          <input className={field} placeholder="Branch name" maxLength={100} required value={name} onChange={e => setName(e.target.value)} />
          <input className={field} placeholder="Address" value={address} onChange={e => setAddress(e.target.value)} />
          <input className={field} placeholder="City" value={city} onChange={e => setCity(e.target.value)} />
          <input className={field} placeholder="State" value={state} onChange={e => setState(e.target.value)} />
          <button type="submit" disabled={saving} className={gold}>Create</button>
        </form>
      )}
      {!loading && branches.length === 0 && <p className="py-8 text-center text-sm text-white/35">No branches yet</p>}
      {branches.map(branch => {
        const staff = assignments.filter(a => a.branch_id === branch.id);
        const nameOf = (id: string | null) => team.find(p => p.member_id === id)?.full_name;
        const open = openId === branch.id;
        return (
          <div key={branch.id} className="rounded-2xl border border-white/10 bg-[#14181e]">
            <button type="button" aria-expanded={open} onClick={() => setOpenId(open ? '' : branch.id)} className="flex w-full items-center justify-between gap-3 p-5 text-left">
              <span className="min-w-0">
                <span className="block truncate text-sm font-bold text-white">{branch.name}{!branch.is_active && <span className="ml-2 text-xs text-white/35">Inactive</span>}</span>
                <span className="block truncate text-xs text-white/40">{[branch.city, branch.state].filter(Boolean).join(', ')}</span>
                <span className="mt-2 block text-xs text-white/60">Manager: {nameOf(branch.manager_user_id) || 'None'}</span>
              </span>
              <span className="shrink-0 text-right text-xs text-white/40">{counts[branch.id] || 0} listings<br />{staff.length} staff</span>
            </button>
            {open && (
              <div className="space-y-4 border-t border-white/10 p-5">
                {staff.map(a => (
                  <div key={a.id} className="flex items-center justify-between gap-3 text-sm">
                    <span className="truncate text-white">{nameOf(a.member_id) || 'Team member'}
                      <span className="ml-2 text-xs text-white/35">{a.role === 'manager' ? 'Manager' : 'Staff'}{a.permissions.view_financials ? ', sees money' : ''}</span>
                    </span>
                    <button type="button" disabled={saving} onClick={() => void removeAssignment(a)} className="px-2 py-2 text-xs text-danger">Remove</button>
                  </div>
                ))}
                {branch.is_active && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <select aria-label="Member" className={field} value={selectedMembers[branch.id] || ''}
                      onChange={e => setSelectedMembers(c => ({ ...c, [branch.id]: e.target.value }))}>
                      <option value="">Select member</option>
                      {team.filter(p => !assignedMemberIds(branch.id).includes(p.member_id)).map(p => (
                        <option key={p.member_id} value={p.member_id}>{p.full_name || p.username}</option>
                      ))}
                    </select>
                    <select aria-label="Role" className={field} value={roles[branch.id] || 'staff'}
                      onChange={e => setRoles(c => ({ ...c, [branch.id]: e.target.value as 'manager' | 'staff' }))}>
                      <option value="staff">Staff</option>
                      <option value="manager">Manager</option>
                    </select>
                    {PERMISSIONS.map(([key, label]) => (
                      <label key={key} className="flex items-center gap-2 text-xs text-white/70">
                        <input type="checkbox" className="accent-[#D4AF37]" checked={Boolean(permissions[branch.id]?.[key])}
                          onChange={e => updatePermission(branch.id, key, e.target.checked)} />
                        {label}
                      </label>
                    ))}
                    <button type="button" className={gold} disabled={saving || !selectedMembers[branch.id]} onClick={() => void saveAssignment(branch)}>Assign</button>
                  </div>
                )}
                <div className="flex gap-4 border-t border-white/10 pt-3 text-xs">
                  <button type="button" disabled={saving} onClick={() => void toggleBranch(branch)} className="py-2 text-white/50">{branch.is_active ? 'Deactivate' : 'Activate'}</button>
                  <button type="button" disabled={saving} onClick={() => void removeBranch(branch)} className="py-2 text-danger">Delete</button>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
