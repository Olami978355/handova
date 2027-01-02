import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';

type Company = { name: string; username: string | null; logo_url: string };

export default function AffiliateBadge({ userId }: { userId: string }) {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [open, setOpen] = useState('');

  useEffect(() => {
    setCompanies([]);
    setOpen('');
    void supabase.rpc('company_affiliations', { p_member_id: userId })
      .then(({ data }) => setCompanies((data as Company[]) || []));
  }, [userId]);

  return (
    <>
      {companies.map(c => (
        <span key={c.name} className="relative ml-2 inline-block align-middle">
          <button type="button" aria-label={'Affiliated with ' + c.name} onClick={() => setOpen(open === c.name ? '' : c.name)}
            className="block h-6 w-6 overflow-hidden rounded-[5px] border border-white/20">
            <img src={c.logo_url} alt="" className="h-full w-full object-cover" />
          </button>
          {open === c.name && (
            <span className="absolute left-1/2 top-8 z-30 block w-56 -translate-x-1/2 rounded-xl border border-white/10 bg-[#14181e] p-3 text-left font-sans shadow-xl">
              <span className="block text-[11px] text-white/40">Affiliated with</span>
              {c.username ? (
                <Link to={'/u/' + c.username} className="block py-1 text-sm font-bold text-gold">{c.name}</Link>
              ) : (
                <span className="block py-1 text-sm font-bold text-white">{c.name}</span>
              )}
              <span className="block text-[11px] text-white/40">Verified company</span>
            </span>
          )}
        </span>
      ))}
    </>
  );
}
