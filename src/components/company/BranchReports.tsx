import React, { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';

export default function BranchReports({ branchId }: { branchId: string }) {
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    void supabase.rpc('branch_stats', { p_branch_id: branchId }).then(result => setData(result.data));
  }, [branchId]);
  if (!data) return <p className="py-8 text-center text-sm text-white/35">No report yet</p>;
  const items: [string, string | number][] = [
    ['Listings', data.listings], ['Inspections', data.inspections], ['Deals', data.deals], ['Completed', data.completed],
    ...(data.value !== null ? [['Deal value', '\u20A6' + Number(data.value).toLocaleString('en-NG')] as [string, string]] : []),
  ];
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {items.map(([label, value]) => (
        <div key={label} className="rounded-2xl border border-white/10 bg-[#14181e] p-5">
          <p className="break-words text-xl font-extrabold tabular-nums text-white">{value}</p>
          <p className="mt-1 text-xs text-white/40">{label}</p>
        </div>
      ))}
    </div>
  );
}
