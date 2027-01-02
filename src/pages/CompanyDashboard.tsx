import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Building2, ShieldCheck, UserPlus, Loader2 } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../hooks/useToast';
import { Toast } from '../components/Toast';
import CompanyCRM from '../components/company/CompanyCRM';
import CompanyAnalytics from '../components/company/CompanyAnalytics';
import CompanyInstallmentDashboard from '../components/company/CompanyInstallmentDashboard';
import CompanyBranchManagement from '../components/company/CompanyBranchManagement';

type CompanyPlan = 'pro' | 'pro_max' | null;

interface CompanyRow {
  id: string;
  name: string;
  verification_status: string;
}
interface Suggestion {
  id: string;
  full_name: string | null;
  username: string | null;
}
interface ListingRow {
  id: string;
  title: string;
  status: string;
}
interface MemberRow {
  id: string;
  member_id: string;
  status: 'invited' | 'active' | 'removed';
  full_name: string | null;
  username: string | null;
}

const font = { fontFamily: "'Plus Jakarta Sans', sans-serif" };

const STATUS_LABEL: Record<string, string> = {
  unverified: 'Not verified',
  pending_verification: 'Verification pending',
  verified: 'Verified business',
  rejected: 'Verification rejected',
};

export default function CompanyDashboard() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { user, profile } = useAuth();
  const { toast, showToast } = useToast();
  const [company, setCompany] = useState<CompanyRow | null>(null);
  const [activePlan, setActivePlan] = useState<CompanyPlan>(null);
  const [due, setDue] = useState(false);
  const [branches, setBranches] = useState<{ id: string; name: string }[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [listings, setListings] = useState<ListingRow[]>([]);
  const [username, setUsername] = useState('');
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);

  const load = useCallback(async () => {
    if (!user) return;
    const { data: c, error: cErr } = await supabase
      .from('companies')
      .select('id, name, verification_status, logo_url')
      .eq('id', user.id)
      .maybeSingle();
    if (cErr) { setLoadError(true); setLoading(false); return; }
    setLoadError(false);
    setCompany(c);

    const { data: subscription } = await supabase
      .from('company_subscriptions')
      .select('plan_code, status')
      .eq('company_user_id', user.id)
      .in('status', ['active', 'past_due'])
      .gt('current_period_end', new Date().toISOString())
      .order('current_period_end', { ascending: false })
      .limit(1)
      .maybeSingle();

    setDue(subscription?.status === 'past_due');
    setActivePlan(
      subscription?.plan_code === 'pro_max'
        ? 'pro_max'
        : subscription?.plan_code === 'pro'
          ? 'pro'
          : null
    );

    const { data: props } = await supabase
      .from('properties')
      .select('id, title, status, branch_id')
      .eq('company_id', user.id)
      .is('deleted_at', null)
      .order('created_at', { ascending: false });
    setListings(props || []);

    const { data: rows } = await supabase
      .from('company_members')
      .select('id, member_id, status')
      .eq('company_id', user.id)
      .neq('status', 'removed')
      .order('created_at', { ascending: false });

    const ids = (rows || []).map(r => r.member_id);
    let people: { id: string; full_name: string | null; username: string | null }[] = [];
    if (ids.length > 0) {
      const { data } = await supabase
        .from('public_profiles')
        .select('id, full_name, username')
        .in('id', ids);
      people = data || [];
    }
    setMembers(
      (rows || []).map(r => {
        const p = people.find(x => x.id === r.member_id);
        return {
          ...r,
          full_name: p?.full_name ?? null,
          username: p?.username ?? null,
        } as MemberRow;
      })
    );
    setLoading(false);
  }, [user]);

  useEffect(() => { load(); }, [load]);

  const currentTab = params.get('tab');
  useEffect(() => {
    if (!user || currentTab !== 'listings') return;
    void supabase.from('company_branches').select('id, name')
      .eq('company_id', user.id).eq('is_active', true)
      .then(({ data }) => setBranches(data || []));
  }, [user, currentTab]);

  const moveListing = async (id: string, branchId: string) => {
    const { data, error } = await supabase.from('properties')
      .update({ branch_id: branchId || null }).eq('id', id).select('id');
    if (error || !data?.length) { showToast('Could not move listing', true); return; }
    load();
  };

  useEffect(() => {
    const q = username.trim().replace(/^@/, '').replace(/[%_,()*]/g, '');
    if (q.length < 2) { setSuggestions([]); return; }
    const t = setTimeout(async () => {
      const { data } = await supabase
        .from('public_profiles')
        .select('id, full_name, username')
        .eq('role', 'agent')
        .or('username.ilike.' + q + '%,full_name.ilike.%' + q + '%')
        .limit(8);
      setSuggestions(data || []);
    }, 250);
    return () => clearTimeout(t);
  }, [username]);

  const requestVerification = () => {
    navigate('/company/verification');
  };

  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    if (!activePlan) {
      showToast('Choose a plan to invite team members.', true);
      return;
    }
    const handle = username.trim().replace(/^@/, '');
    if (!handle) return;
    setBusy(true);
    try {
      const { data: person } = await supabase
        .from('public_profiles')
        .select('id, role')
        .eq('username', handle)
        .maybeSingle();
      if (!person || person.role !== 'agent') {
        showToast('No agent found with that username', true);
        return;
      }
      const existing = await supabase
        .from('company_members')
        .select('id, status')
        .eq('company_id', user.id)
        .eq('member_id', person.id)
        .maybeSingle();
      if (existing.data?.status === 'invited' || existing.data?.status === 'active') {
        showToast('Already on your team or invited', true);
        return;
      }
      const result = existing.data
        ? await supabase
            .from('company_members')
            .update({ status: 'invited' })
            .eq('id', existing.data.id)
        : await supabase.from('company_members').insert({
            company_id: user.id,
            member_id: person.id,
            status: 'invited',
            invited_by: user.id,
          });
      if (result.error) { showToast(result.error.message, true); return; }
      setUsername('');
      showToast('Invite sent');
      load();
    } finally {
      setBusy(false);
    }
  };

  const createCompany = async () => {
    if (!user) return;
    setBusy(true);
    const name = (profile?.full_name || '').trim();
    const { error } = await supabase.from('companies').upsert(
      { id: user.id, name: name.length >= 2 ? name : 'My Company' },
      { onConflict: 'id', ignoreDuplicates: true }
    );
    setBusy(false);
    if (error) { showToast(error.message, true); return; }
    load();
  };

  const remove = async (id: string) => {
    setBusy(true);
    const { error } = await supabase
      .from('company_members')
      .update({ status: 'removed' })
      .eq('id', id);
    setBusy(false);
    if (error) { showToast(error.message, true); return; }
    load();
  };

  if (loading) {
    return (
      <div className="flex justify-center py-24">
        <Loader2 className="w-6 h-6 text-gold animate-spin" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="max-w-xl mx-auto px-5 py-16 text-center" style={font}>
        <p className="text-[15px] font-bold text-white mb-2">Could not load your company</p>
        <p className="text-[13px] text-white/40 mb-4">
          Check your connection and try again.
        </p>
        <button
          onClick={() => { setLoading(true); load(); }}
          className="px-4 py-2 bg-gold text-ink text-[12px] font-bold rounded-xl"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!company) {
    return (
      <div className="max-w-xl mx-auto px-5 py-16 text-center" style={font}>
        <p className="text-[15px] font-bold text-white mb-2">Company not set up</p>
        <p className="text-[13px] text-white/40 mb-4">
          Create your company record to continue.
        </p>
        <button
          onClick={createCompany}
          disabled={busy}
          className="px-4 py-2 bg-gold text-ink text-[12px] font-bold rounded-xl disabled:opacity-50"
        >
          Create company
        </button>
        <Toast toast={toast} />
      </div>
    );
  }

  const typed = username.trim().replace(/^@/, '');
  const statusOf = (id: string): string | null => {
    const m = members.find(x => x.member_id === id);
    if (!m) return null;
    return m.status === 'active' ? 'On your team' : 'Invite pending';
  };
  const shown = suggestions.filter(
    p => p.username && (p.username !== typed || statusOf(p.id))
  );

  const canRequest =
    company.verification_status === 'unverified' ||
    company.verification_status === 'rejected';
  const tabs = [['overview', 'Overview'], ['listings', 'Listings'], ['customers', 'Customers'], ['payments', 'Payments'], ['team', 'Team']];
  const tab = params.get('tab') || 'overview';
  const card = 'rounded-2xl border border-white/10 bg-[#14181e] p-5';
  const stats = [
    ['Listings', listings.length],
    ['Live', listings.filter(l => l.status === 'active').length],
    ['Agents', members.filter(m => m.status === 'active').length],
    ['Invites', members.filter(m => m.status === 'invited').length],
  ];
  const upgrade = (
    <section className={card + ' flex items-center justify-between gap-4'}>
      <p className="text-sm font-semibold text-white">Included in Pro</p>
      <Link to="/subscription" className="rounded-lg bg-gold px-4 py-3 text-xs font-bold text-ink">View plans</Link>
    </section>
  );

  return (
    <div className="workspace mx-auto max-w-5xl px-4 pt-6 sm:px-6" style={{ ...font, paddingBottom: 'calc(6rem + env(safe-area-inset-bottom))' }}>
      <style>{'@media (max-width:640px){.workspace input,.workspace select,.workspace textarea{font-size:16px!important}}'}</style>

      <header className="flex items-center gap-3">
        <Link to="/profile" aria-label="Change logo" className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-white/15 bg-white/5">
          {(company as any).logo_url
            ? <img src={(company as any).logo_url} alt="" className="h-full w-full object-cover" />
            : <Building2 className="h-5 w-5 text-gold" />}
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-xl font-extrabold tracking-tight text-white">{company.name}</h1>
            {due && <Link to="/subscription" className="shrink-0 rounded-full border border-danger/40 px-2 py-0.5 text-[10px] font-bold text-danger">Payment due</Link>}
          </div>
          <p className="mt-0.5 flex items-center gap-1.5 text-xs text-white/45">
            <ShieldCheck className="h-3.5 w-3.5" />
            {STATUS_LABEL[company.verification_status] || company.verification_status}
          </p>
        </div>
        {canRequest ? (
          <Link to="/company/verification" className="shrink-0 rounded-lg bg-gold px-3 py-2.5 text-xs font-bold text-ink">Get verified</Link>
        ) : (
          <Link to={profile?.username ? '/u/' + profile.username : '/profile'} className="shrink-0 rounded-lg border border-white/15 px-3 py-2.5 text-xs font-semibold text-white/80">Public page</Link>
        )}
      </header>

      <nav className="mt-6 flex overflow-x-auto border-b border-white/10">
        {tabs.map(([id, label]) => (
          <button key={id} type="button" onClick={() => setParams({ tab: id })}
            className={'shrink-0 grow border-b-2 px-3 py-3 text-xs font-bold sm:grow-0 sm:px-5 ' +
              (tab === id ? 'border-gold text-white' : 'border-transparent text-white/40')}>
            {label}
          </button>
        ))}
      </nav>

      <main className="mt-5 space-y-5">
        {tab === 'overview' && (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {stats.map(([label, value]) => (
                <div key={label} className={card}>
                  <p className="text-2xl font-extrabold tabular-nums tracking-tight text-white">{value}</p>
                  <p className="mt-1 text-xs text-white/40">{label}</p>
                </div>
              ))}
            </div>
            {activePlan ? (
              <>
                <CompanyAnalytics companyId={user!.id} />
              </>
            ) : upgrade}
          </>
        )}

        {tab === 'customers' && (activePlan ? <CompanyCRM companyId={user!.id} /> : upgrade)}
        {tab === 'payments' && (activePlan ? <CompanyInstallmentDashboard companyId={user!.id} /> : upgrade)}

        {tab === 'listings' && (
          <section className={card}>
            {listings.length === 0 ? (
              <p className="py-6 text-center text-sm text-white/35">No listings yet</p>
            ) : (
              <div className="divide-y divide-white/10">
                {listings.map((l: any) => (
                  <div key={l.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
                    <Link to={'/property/' + l.id} className="min-w-0 flex-1 truncate text-sm font-semibold text-white">{l.title}</Link>
                    {activePlan === 'pro_max' && branches.length > 0 && (
                      <select aria-label="Branch" value={l.branch_id || ''} onChange={e => void moveListing(l.id, e.target.value)}
                        className="rounded-lg border border-white/10 bg-[#0B0D10] px-2 py-2 text-xs text-white">
                        <option value="">No branch</option>
                        {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                      </select>
                    )}
                    <span className="shrink-0 rounded-full bg-white/5 px-2.5 py-1 text-[11px] capitalize text-white/50">{l.status.replace('_', ' ')}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {tab === 'team' && (
          <>
            {!activePlan && upgrade}
            {(activePlan || members.length > 0) && (
              <section className={card}>
                {activePlan && (
                  <form onSubmit={invite} className="flex gap-2">
                    <input value={username} onChange={e => setUsername(e.target.value)} placeholder="Find an agent"
                      className="min-w-0 flex-1 rounded-lg border border-white/10 bg-[#0B0D10] px-3 py-3 text-sm text-white outline-none focus:border-gold/50" />
                    <button type="submit" disabled={busy || !username.trim()}
                      className="flex shrink-0 items-center gap-1.5 rounded-lg bg-gold px-4 text-xs font-bold text-ink disabled:opacity-50">
                      <UserPlus className="h-4 w-4" /> Invite
                    </button>
                  </form>
                )}
                {activePlan === 'pro' && <p className="mt-2 text-xs text-white/35">Up to 5 members</p>}
                {shown.length > 0 && (
                  <div className="mt-2 overflow-hidden rounded-lg border border-white/10">
                    {shown.map(p => (
                      <button type="button" key={p.id} disabled={!!statusOf(p.id)} onClick={() => setUsername(p.username || '')}
                        className="flex w-full items-center justify-between gap-3 px-3 py-3 text-left disabled:opacity-60">
                        <span className="truncate text-sm text-white">{p.full_name || 'Agent'} <span className="text-white/35">@{p.username}</span></span>
                        <span className="shrink-0 text-xs text-gold">{statusOf(p.id)}</span>
                      </button>
                    ))}
                  </div>
                )}
                <div className="mt-3 divide-y divide-white/10">
                  {members.length === 0 && <p className="py-6 text-center text-sm text-white/35">No agents yet</p>}
                  {members.map(m => (
                    <div key={m.id} className="flex items-center justify-between gap-3 py-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-white">{m.full_name || 'Agent'}</p>
                        <p className="truncate text-xs text-white/35">{m.status === 'active' ? 'Active' : 'Invite pending'}</p>
                      </div>
                      <button disabled={busy} className="shrink-0 px-2 py-3 text-xs font-semibold text-danger disabled:opacity-50"
                        onClick={() => { if (window.confirm('Remove ' + (m.full_name || 'this agent') + '?')) remove(m.id); }}>
                        {m.status === 'active' ? 'Remove' : 'Cancel'}
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}
            {activePlan === 'pro_max' && <CompanyBranchManagement companyId={user!.id} />}
          </>
        )}
      </main>
      <Toast toast={toast} />
    </div>
  );
}
