import React, { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';

const STAGES = ['new', 'contacted', 'viewing', 'negotiating', 'converted', 'lost'];
const card = 'rounded-2xl border border-white/10 bg-[#14181e] p-5';
const field = 'w-full rounded-lg border border-white/10 bg-[#0B0D10] px-3 py-3 text-base text-white outline-none focus:border-gold/50 sm:text-sm';
const money = (n: number) => '\u20A6' + Math.round(n).toLocaleString('en-NG');

export default function BusinessTools() {
  const { user, profile } = useAuth();
  const [params, setParams] = useSearchParams();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [paid, setPaid] = useState(false);
  const [listings, setListings] = useState(0);
  const [deals, setDeals] = useState<any[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, any>>({});
  const [rows, setRows] = useState<any[]>([]);
  const [saved, setSaved] = useState<Record<string, string>>({});

  const role = profile?.role ?? '';
  const allowed = role === 'agent' || role === 'landlord';

  const load = useCallback(async () => {
    if (!user || !allowed) { setLoading(false); return; }
    setFailed(false);
    const sub = await supabase.from('company_subscriptions').select('id')
      .eq('company_user_id', user.id).in('status', ['active', 'past_due'])
      .gt('current_period_end', new Date().toISOString()).limit(1);
    if (sub.error) { setFailed(true); setLoading(false); return; }
    if (!sub.data?.length) { setPaid(false); setLoading(false); return; }
    setPaid(true);

    const [props, dealResult, noteResult] = await Promise.all([
      supabase.from('properties').select('id', { count: 'exact', head: true })
        .eq('owner_id', user.id).is('company_id', null).is('deleted_at', null),
      supabase.from('deals').select('id, status, amount, total_payable, tenant_id, properties(title, company_id)')
        .or('landlord_id.eq.' + user.id + ',agent_id.eq.' + user.id)
        .order('created_at', { ascending: false }),
      supabase.from('individual_customer_notes').select('deal_id, stage, notes, follow_up_on'),
    ]);
    if (props.error || dealResult.error || noteResult.error) { setFailed(true); setLoading(false); return; }

    const own = (dealResult.data || []).filter((d: any) => !d.properties?.company_id);
    setListings(props.count ?? 0);
    setDeals(own);
    setNotes(Object.fromEntries((noteResult.data || []).map((n: any) => [n.deal_id, n])));

    const ids = [...new Set(own.map((d: any) => d.tenant_id))];
    if (ids.length) {
      const people = await supabase.from('public_profiles').select('id, full_name').in('id', ids);
      setNames(Object.fromEntries((people.data || []).map((p: any) => [p.id, p.full_name])));
    }

    if (role === 'landlord' && own.length) {
      const plans = await supabase.from('deal_installment_plans').select('id').in('deal_id', own.map((d: any) => d.id));
      const planIds = (plans.data || []).map((p: any) => p.id);
      if (planIds.length) {
        const items = await supabase.from('deal_installments')
          .select('id, amount, amount_paid, due_date, status')
          .in('plan_id', planIds).order('due_date');
        setRows(items.data || []);
      }
    }
    setLoading(false);
  }, [user, allowed, role]);

  useEffect(() => { void load(); }, [load]);

  const edit = (id: string, change: Record<string, string>) => {
    setSaved(s => ({ ...s, [id]: '' }));
    setNotes(n => ({ ...n, [id]: { ...n[id], ...change } }));
  };

  const save = async (id: string) => {
    const note = notes[id] || {};
    const { error } = await supabase.from('individual_customer_notes').upsert({
      owner_id: user!.id,
      deal_id: id,
      stage: note.stage || 'new',
      notes: note.notes || '',
      follow_up_on: note.follow_up_on || null,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'owner_id,deal_id' });
    setSaved(s => ({ ...s, [id]: error ? 'Not saved. Try again.' : 'Saved' }));
  };

  if (loading) return <div className="flex justify-center py-24"><Loader2 className="h-6 w-6 animate-spin text-gold" /></div>;

  const live = deals.filter(d => !['cancelled', 'refunded', 'rejected'].includes(d.status));
  const total = (list: any[], key: string) => list.reduce((sum, item) => sum + Number(item[key] || 0), 0);
  const today = new Date().toISOString().slice(0, 10);
  const overdue = rows.filter(r => r.due_date < today && !['paid', 'waived'].includes(r.status));
  const tabs = role === 'landlord' ? ['overview', 'customers', 'payments'] : ['overview', 'customers'];
  const tab = tabs.includes(params.get('tab') || '') ? params.get('tab')! : 'overview';
  const grid = (items: [string, string | number][]) => (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {items.map(([label, value]) => (
        <div key={label} className={card}>
          <p className="break-words text-xl font-extrabold tabular-nums tracking-tight text-white">{value}</p>
          <p className="mt-1 text-xs text-white/40">{label}</p>
        </div>
      ))}
    </div>
  );

  return (
    <div className="mx-auto max-w-5xl px-4 pb-28 pt-24 sm:px-6">
      <h1 className="text-xl font-extrabold tracking-tight text-white">Business</h1>
      {!allowed ? (
        <p className="mt-6 text-sm text-white/50">This page is for agents and landlords.</p>
      ) : failed ? (
        <button type="button" onClick={() => void load()} className="mt-6 text-sm text-gold">Could not load. Try again.</button>
      ) : !paid ? (
        <div className={card + ' mt-6 flex items-center justify-between gap-4'}>
          <p className="text-sm font-semibold text-white">Included in Pro</p>
          <Link to="/subscription" className="rounded-lg bg-gold px-4 py-3 text-xs font-bold text-ink">View plans</Link>
        </div>
      ) : (
        <>
          <nav className="mt-6 flex border-b border-white/10">
            {tabs.map(id => (
              <button key={id} type="button" onClick={() => setParams({ tab: id })}
                className={'grow border-b-2 px-3 py-3 text-xs font-bold capitalize sm:grow-0 sm:px-5 ' +
                  (tab === id ? 'border-gold text-white' : 'border-transparent text-white/40')}>
                {id}
              </button>
            ))}
          </nav>
          <main className="mt-5 space-y-4">
            {tab === 'overview' && grid([
              ['Listings', listings],
              ['Deals', live.length],
              ['Deal value', money(live.reduce((sum, d) => sum + Number(d.total_payable || d.amount || 0), 0))],
              ['Customers', new Set(live.map(d => d.tenant_id)).size],
            ])}
            {tab === 'customers' && (deals.length === 0 ? (
              <p className="py-10 text-center text-sm text-white/35">No customers yet</p>
            ) : deals.map(d => (
              <section key={d.id} className={card + ' space-y-3'}>
                <div>
                  <p className="text-sm font-bold text-white">{names[d.tenant_id] || 'Customer'}</p>
                  <p className="text-xs text-white/40">{d.properties?.title || 'Property'}</p>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <select className={field + ' capitalize'} value={notes[d.id]?.stage || 'new'} onChange={e => edit(d.id, { stage: e.target.value })}>
                    {STAGES.map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                  <input type="date" aria-label="Follow up date" className={field} value={notes[d.id]?.follow_up_on || ''} onChange={e => edit(d.id, { follow_up_on: e.target.value })} />
                </div>
                <textarea rows={3} maxLength={10000} placeholder="Notes" className={field} value={notes[d.id]?.notes || ''} onChange={e => edit(d.id, { notes: e.target.value })} />
                <div className="flex items-center gap-3">
                  <button type="button" onClick={() => void save(d.id)} className="rounded-lg bg-gold px-4 py-3 text-xs font-bold text-ink">Save</button>
                  <span className="text-xs text-white/40">{saved[d.id]}</span>
                </div>
              </section>
            )))}
            {tab === 'payments' && (
              <>
                {grid([
                  ['Scheduled', money(total(rows, 'amount'))],
                  ['Paid', money(total(rows, 'amount_paid'))],
                  ['Outstanding', money(total(rows, 'amount') - total(rows, 'amount_paid'))],
                  ['Overdue', overdue.length],
                ])}
                <section className={card}>
                  {rows.length === 0 ? (
                    <p className="py-6 text-center text-sm text-white/35">No installments yet</p>
                  ) : rows.map(r => (
                    <div key={r.id} className="flex justify-between gap-3 border-b border-white/10 py-3 text-sm last:border-0">
                      <span className="text-white/60">{new Date(r.due_date).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' })}</span>
                      <span className="font-semibold tabular-nums text-white">{money(Number(r.amount))}</span>
                      <span className="capitalize text-white/40">{r.status.replace('_', ' ')}</span>
                    </div>
                  ))}
                </section>
              </>
            )}
          </main>
        </>
      )}
    </div>
  );
}
