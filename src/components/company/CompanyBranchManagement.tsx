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
  ['view_listings', 'View listings'],
  ['manage_listings', 'Manage listings'],
  ['view_deals', 'View deals'],
  ['manage_deals', 'Manage deals'],
  ['view_customers', 'View customers'],
  ['manage_crm', 'Manage customer CRM'],
  ['view_financials', 'View financial records'],
  ['manage_financials', 'Manage financial records'],
  ['view_reports', 'View reports'],
  ['manage_staff', 'Manage staff'],
  ['manage_inspections', 'Manage inspections'],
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

  return (
    <section className="space-y-5 rounded-2xl border border-white/10 bg-[#0B0D10] p-5 text-white sm:p-6">
      <div>
        <h2 className="text-lg font-semibold">Branch management</h2>
        <p className="mt-1 text-sm text-white/50">
          Manage operating locations, branch managers and staff access.
        </p>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">
          {error}
        </div>
      )}

      {notice && (
        <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/10 p-3 text-sm text-emerald-300">
          {notice}
        </div>
      )}

      <form onSubmit={createBranch} className="space-y-3 rounded-xl border border-white/10 bg-white/[0.03] p-4">
        <h3 className="text-sm font-semibold">Add a branch</h3>

        <input
          value={name}
          onChange={event => setName(event.target.value)}
          placeholder="Branch name"
          maxLength={100}
          required
          className="w-full rounded-lg border border-white/10 bg-[#15171B] px-3 py-3 text-sm text-white outline-none focus:border-[#D4AF37]"
        />

        <input
          value={address}
          onChange={event => setAddress(event.target.value)}
          placeholder="Street address (optional)"
          className="w-full rounded-lg border border-white/10 bg-[#15171B] px-3 py-3 text-sm text-white outline-none focus:border-[#D4AF37]"
        />

        <div className="grid gap-3 sm:grid-cols-2">
          <input
            value={city}
            onChange={event => setCity(event.target.value)}
            placeholder="City"
            className="w-full rounded-lg border border-white/10 bg-[#15171B] px-3 py-3 text-sm text-white outline-none focus:border-[#D4AF37]"
          />
          <input
            value={state}
            onChange={event => setState(event.target.value)}
            placeholder="State"
            className="w-full rounded-lg border border-white/10 bg-[#15171B] px-3 py-3 text-sm text-white outline-none focus:border-[#D4AF37]"
          />
        </div>

        <button
          type="submit"
          disabled={saving}
          className="rounded-lg bg-[#D4AF37] px-4 py-2.5 text-sm font-semibold text-[#0B0D10] hover:bg-[#B8952E] disabled:opacity-50"
        >
          {saving ? 'Saving...' : 'Create branch'}
        </button>
      </form>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">Company branches</h3>
          <span className="text-xs text-white/45">{branches.length} total</span>
        </div>

        {loading ? (
          <p className="text-sm text-white/50">Loading branches...</p>
        ) : branches.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/15 p-6 text-center text-sm text-white/45">
            No branches created yet.
          </div>
        ) : branches.map(branch => {
          const branchAssignments = assignments.filter(
            item => item.branch_id === branch.id
          );

          return (
            <div key={branch.id} className="space-y-4 rounded-xl border border-white/10 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-semibold">{branch.name}</p>
                  <p className="mt-1 text-xs text-white/45">
                    {[branch.address, branch.city, branch.state].filter(Boolean).join(', ') || 'No address added'}
                  </p>
                  <p className={`mt-2 text-xs ${branch.is_active ? 'text-emerald-300' : 'text-white/40'}`}>
                    {branch.is_active ? 'Active' : 'Inactive'}
                  </p>
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void toggleBranch(branch)}
                    disabled={saving}
                    className="rounded-lg border border-white/15 px-3 py-2 text-xs text-white/70 hover:border-[#D4AF37] disabled:opacity-50"
                  >
                    {branch.is_active ? 'Deactivate' : 'Activate'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void removeBranch(branch)}
                    disabled={saving}
                    className="rounded-lg border border-red-500/30 px-3 py-2 text-xs text-red-300 hover:bg-red-500/10 disabled:opacity-50"
                  >
                    Delete
                  </button>
                </div>
              </div>

              <div className="border-t border-white/10 pt-4">
                <h4 className="text-sm font-semibold">Branch team</h4>

                {branchAssignments.length === 0 ? (
                  <p className="mt-2 text-xs text-white/40">No team members assigned.</p>
                ) : (
                  <div className="mt-3 space-y-2">
                    {branchAssignments.map(assignment => {
                      const person = team.find(
                        item => item.member_id === assignment.member_id
                      );

                      return (
                        <div key={assignment.id} className="flex items-center justify-between gap-3 rounded-lg bg-white/[0.03] p-3">
                          <div>
                            <p className="text-sm font-medium">
                              {person?.full_name || 'Team member'}
                            </p>
                            <p className="text-xs text-white/40">
                              {person?.username ? `@${person.username} · ` : ''}
                              {assignment.role === 'manager' ? 'Branch manager' : 'Staff'}
                              {assignment.permissions.view_financials ? ' · Financial access' : ''}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => void removeAssignment(assignment)}
                            disabled={saving}
                            className="text-xs text-red-300 hover:text-red-200 disabled:opacity-50"
                          >
                            Remove
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {branch.is_active && (
                <div className="space-y-3 border-t border-white/10 pt-4">
                  <h4 className="text-sm font-semibold">Assign team member</h4>

                  <select
                    value={selectedMembers[branch.id] || ''}
                    onChange={event => setSelectedMembers(current => ({
                      ...current,
                      [branch.id]: event.target.value,
                    }))}
                    className="w-full rounded-lg border border-white/10 bg-[#15171B] px-3 py-3 text-sm text-white outline-none focus:border-[#D4AF37]"
                  >
                    <option value="">Select active company team member</option>
                    {team
                      .filter(person =>
                        !assignedMemberIds(branch.id).includes(person.member_id)
                      )
                      .map(person => (
                        <option key={person.member_id} value={person.member_id}>
                          {person.full_name || person.username || person.member_id}
                          {person.username ? ` (@${person.username})` : ''}
                        </option>
                      ))}
                  </select>

                  <select
                    value={roles[branch.id] || 'staff'}
                    onChange={event => setRoles(current => ({
                      ...current,
                      [branch.id]: event.target.value as 'manager' | 'staff',
                    }))}
                    className="w-full rounded-lg border border-white/10 bg-[#15171B] px-3 py-3 text-sm text-white outline-none focus:border-[#D4AF37]"
                  >
                    <option value="staff">Staff</option>
                    <option value="manager">Branch manager</option>
                  </select>

                  <div className="rounded-lg border border-white/10 p-3">
                    <p className="mb-3 text-xs font-semibold text-white/70">
                      Explicit staff permissions
                    </p>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {PERMISSIONS.map(([key, label]) => (
                        <label key={key} className="flex items-center gap-2 text-xs text-white/70">
                          <input
                            type="checkbox"
                            checked={Boolean(permissions[branch.id]?.[key])}
                            onChange={event =>
                              updatePermission(branch.id, key, event.target.checked)
                            }
                            className="accent-[#D4AF37]"
                          />
                          {label}
                        </label>
                      ))}
                    </div>
                    <p className="mt-3 text-[11px] leading-relaxed text-white/40">
                      Managers receive operational access by default. Financial access is never automatic.
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => void saveAssignment(branch)}
                    disabled={saving || !selectedMembers[branch.id]}
                    className="rounded-lg bg-[#D4AF37] px-4 py-2.5 text-sm font-semibold text-[#0B0D10] hover:bg-[#B8952E] disabled:opacity-50"
                  >
                    {saving ? 'Saving...' : 'Assign to branch'}
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <p className="text-xs leading-relaxed text-white/40">
        Only active company team members can be assigned. Branch access is controlled by database permissions, not just this screen.
      </p>
    </section>
  );
}
