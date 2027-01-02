import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import BranchInspections from '../components/company/BranchInspections';
import BranchReports from '../components/company/BranchReports';
import CompanyCRM from '../components/company/CompanyCRM';
import CompanyInstallmentDashboard from '../components/company/CompanyInstallmentDashboard';

export default function TeamWorkspace() {
  const { user } = useAuth();
  const [items, setItems] = useState<any[]>([]);
  const [selected, setSelected] = useState('');
  const [listings, setListings] = useState<any[]>([]);
  const [tab, setTab] = useState('listings');
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!user) return;
    void supabase.from('company_branch_members')
      .select('branch_id, role, permissions, company_branches(name, company_id, is_active)')
      .eq('member_id', user.id)
      .then(({ data, error }) => {
        const rows = (data || []).filter((r: any) => r.company_branches?.is_active);
        setFailed(Boolean(error));
        setItems(rows);
        setSelected(rows[0]?.branch_id || '');
        setLoading(false);
      });
  }, [user]);

  useEffect(() => {
    setListings([]);
    setTab('listings');
    if (!selected) return;
    void supabase.from('properties').select('id, title, status, agent_id')
      .eq('branch_id', selected).is('deleted_at', null)
      .then(({ data }) => setListings(data || []));
  }, [selected]);

  if (loading) return <div className="flex justify-center py-24"><Loader2 className="h-6 w-6 animate-spin text-gold" /></div>;

  const item = items.find(i => i.branch_id === selected);
  const companyId = item?.company_branches.company_id;
  const tabs = [
    'listings',
    'inspections',
    ...(item?.role === 'manager' ? ['reports'] : []),
    'customers',
    ...(item?.permissions?.view_financials ? ['payments'] : []),
  ];

  return (
    <div className="mx-auto max-w-5xl px-4 pb-28 pt-24 sm:px-6">
      <h1 className="text-xl font-extrabold tracking-tight text-white">Team</h1>
      {!item ? (
        <p className="mt-6 text-sm text-white/50">{failed ? 'Could not load. Refresh to try again.' : 'No branch yet'}</p>
      ) : (
        <>
          {items.length > 1 ? (
            <select value={selected} onChange={e => setSelected(e.target.value)} className="mt-4 w-full rounded-lg border border-white/10 bg-[#14181e] px-3 py-3 text-base text-white">
              {items.map(i => <option key={i.branch_id} value={i.branch_id}>{i.company_branches.name}</option>)}
            </select>
          ) : (
            <p className="mt-1 text-sm text-white/45">{item.company_branches.name}</p>
          )}
          <nav className="mt-6 flex border-b border-white/10">
            {tabs.map(id => (
              <button key={id} type="button" onClick={() => setTab(id)}
                className={'grow border-b-2 px-3 py-3 text-xs font-bold capitalize sm:grow-0 sm:px-5 ' + (tab === id ? 'border-gold text-white' : 'border-transparent text-white/40')}>
                {id}
              </button>
            ))}
          </nav>
          <main className="mt-5">
            {tab === 'listings' && (
              <section className="divide-y divide-white/10 rounded-2xl border border-white/10 bg-[#14181e] px-5">
                {listings.length === 0 && <p className="py-8 text-center text-sm text-white/35">No listings yet</p>}
                {listings.map(l => (
                  <div key={l.id} className="flex items-center justify-between gap-3 text-sm">
                    <Link to={'/property/' + l.id} className="min-w-0 flex-1 truncate py-4 font-semibold text-white">{l.title}</Link>
                    <span className="shrink-0 capitalize text-white/40">{l.status.replace('_', ' ')}</span>
                    {(item.role === 'manager' || l.agent_id === user?.id) && (
                      <Link to={'/edit-property/' + l.id} className="shrink-0 px-2 py-3 text-xs font-bold text-gold">Edit</Link>
                    )}
                  </div>
                ))}
              </section>
            )}
            {tab === 'reports' && <BranchReports key={selected} branchId={selected} />}
            {tab === 'inspections' && <BranchInspections key={selected} branchId={selected} />}
            {tab === 'customers' && <CompanyCRM key={selected} companyId={companyId} />}
            {tab === 'payments' && <CompanyInstallmentDashboard key={selected} companyId={companyId} />}
          </main>
        </>
      )}
    </div>
  );
}
