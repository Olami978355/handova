import React, { useCallback, useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';

const field = 'rounded-lg border border-white/10 bg-[#0B0D10] px-3 py-2.5 text-base text-white sm:text-sm';
const button = 'rounded-lg bg-gold px-4 py-2.5 text-xs font-bold text-ink disabled:opacity-50';

export default function BranchInspections({ branchId }: { branchId: string }) {
  const [rows, setRows] = useState<any[]>([]);
  const [slots, setSlots] = useState<Record<string, { date?: string; time?: string }>>({});
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const { data, error: loadError } = await supabase.rpc('branch_inspections', { p_branch_id: branchId });
    if (loadError) setError('Could not load inspections.');
    else setRows(data || []);
  }, [branchId]);

  useEffect(() => { void load(); }, [load]);

  const run = async (id: string, name: string, body: Record<string, string>) => {
    setBusy(id);
    setError('');
    const { error: actionError } = await supabase.functions.invoke(name, { body });
    if (actionError) setError('That did not work. Check the date and try again.');
    await load();
    setBusy('');
  };

  return (
    <div className="space-y-3">
      {error && <p className="text-sm text-danger">{error}</p>}
      {rows.length === 0 && <p className="py-8 text-center text-sm text-white/35">No inspections yet</p>}
      {rows.map(r => {
        const date = slots[r.id]?.date ?? r.preferred_date ?? '';
        const time = slots[r.id]?.time ?? r.preferred_time ?? 'Morning';
        return (
          <section key={r.id} className="space-y-3 rounded-2xl border border-white/10 bg-[#14181e] p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-bold text-white">{r.title}</p>
                <p className="text-xs text-white/40">{r.customer || 'Customer'}</p>
              </div>
              <span className="text-[11px] capitalize text-white/50">{r.status.replace(/_/g, ' ')}</span>
            </div>
            {r.confirmed_date && <p className="text-xs text-white/60">{r.confirmed_date} {r.confirmed_time}</p>}
            {r.can_manage && r.status === 'payment_confirmed' && (
              <div className="flex flex-wrap gap-2">
                <input type="date" aria-label="Date" className={field} value={date}
                  onChange={e => setSlots(s => ({ ...s, [r.id]: { ...s[r.id], date: e.target.value } }))} />
                <select aria-label="Time" className={field} value={time}
                  onChange={e => setSlots(s => ({ ...s, [r.id]: { ...s[r.id], time: e.target.value } }))}>
                  {[...new Set([time, 'Morning', 'Afternoon', 'Late Afternoon'])].map(t => <option key={t}>{t}</option>)}
                </select>
                <button type="button" className={button} disabled={!date || busy === r.id}
                  onClick={() => void run(r.id, 'confirm-inspection-date', { bookingId: r.id, confirmedDate: date, confirmedTime: time })}>
                  Confirm
                </button>
              </div>
            )}
            {r.can_manage && r.status === 'inspection_scheduled' && (
              <button type="button" className={button} disabled={busy === r.id}
                onClick={() => void run(r.id, 'mark-inspection-done', { bookingId: r.id })}>
                Mark done
              </button>
            )}
          </section>
        );
      })}
    </div>
  );
}
