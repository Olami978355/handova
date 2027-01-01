import React, { useEffect, useMemo, useState } from 'react';
import { Search, Users, ArrowUpRight, Loader2, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import { supabase } from '../../lib/supabase';

type Deal = {
  id: string;
  property_id: string;
  tenant_id: string;
  status: string;
  amount: number | null;
  total_payable: number | null;
  created_at: string;
};

type Customer = {
  id: string;
  full_name: string | null;
  username: string | null;
  avatar_url: string | null;
};

type CRMRecord = {
  deal: Deal;
  customer: Customer | null;
  propertyTitle: string;
};

const money = (value: number | null) =>
  `₦${new Intl.NumberFormat('en-NG', {
    maximumFractionDigits: 0,
  }).format(Number(value || 0))}`;

const statusLabel = (status: string) =>
  status.replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());

const statusStyle = (status: string) => {
  if (['funds_released', 'completed'].includes(status)) {
    return 'bg-emerald-500/10 text-emerald-400';
  }
  if (['cancelled', 'refunded', 'disputed'].includes(status)) {
    return 'bg-red-500/10 text-red-400';
  }
  return 'bg-amber-500/10 text-amber-400';
};

export default function CompanyCRM({ companyId }: { companyId: string }) {
  const [records, setRecords] = useState<CRMRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');

  const load = async () => {
    setLoading(true);
    setError('');

    try {
      const { data: properties, error: propertyError } = await supabase
        .from('properties')
        .select('id, title')
        .eq('company_id', companyId)
        .is('deleted_at', null);

      if (propertyError) throw propertyError;

      const propertyRows = properties || [];
      const propertyIds = propertyRows.map((property) => property.id);

      if (!propertyIds.length) {
        setRecords([]);
        return;
      }

      const { data: deals, error: dealError } = await supabase
        .from('company_branch_deal_overview')
        .select('id, property_id, tenant_id, status, amount, total_payable, created_at')
        .in('property_id', propertyIds)
        .order('created_at', { ascending: false })
        .limit(250);

      if (dealError) throw dealError;

      const dealRows = (deals || []) as Deal[];
      const customerIds = [...new Set(dealRows.map((deal) => deal.tenant_id).filter(Boolean))];

      const { data: customers, error: customerError } = customerIds.length
        ? await supabase
            .from('public_profiles')
            .select('id, full_name, username, avatar_url')
            .in('id', customerIds)
        : { data: [], error: null };

      if (customerError) throw customerError;

      const customerMap = new Map(
        ((customers || []) as Customer[]).map((customer) => [customer.id, customer])
      );
      const propertyMap = new Map(
        propertyRows.map((property) => [property.id, property.title])
      );

      setRecords(dealRows.map((deal) => ({
        deal,
        customer: customerMap.get(deal.tenant_id) || null,
        propertyTitle: propertyMap.get(deal.property_id) || 'Property',
      })));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load customer records.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // companyId is the workspace boundary.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();

    return records.filter(({ deal, customer, propertyTitle }) => {
      const matchesSearch = !term || [
        customer?.full_name,
        customer?.username,
        propertyTitle,
        deal.id,
      ].some((value) => value?.toLowerCase().includes(term));

      const matchesFilter =
        filter === 'all' ||
        (filter === 'active' && !['cancelled', 'refunded', 'funds_released', 'completed'].includes(deal.status)) ||
        (filter === 'completed' && ['funds_released', 'completed'].includes(deal.status)) ||
        (filter === 'cancelled' && ['cancelled', 'refunded'].includes(deal.status));

      return matchesSearch && matchesFilter;
    });
  }, [records, search, filter]);

  const customerCount = new Set(records.map(({ deal }) => deal.tenant_id)).size;

  return (
    <section className="rounded-2xl border border-white/10 bg-[#14181e] p-5 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[10px] uppercase tracking-[0.18em] text-gold font-bold">
            Customer relationships
          </p>
          <h2 className="text-lg font-bold text-white mt-1">Customer CRM</h2>
          <p className="text-xs text-white/40 mt-1">
            Customers and transactions across your company listings.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="rounded-lg border border-white/10 p-2 text-white/50 hover:text-gold disabled:opacity-40"
          aria-label="Refresh customer records"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-xl bg-white/[0.035] p-3">
          <p className="text-xl font-bold text-white">{customerCount}</p>
          <p className="text-[10px] text-white/40 mt-1">Customers</p>
        </div>
        <div className="rounded-xl bg-white/[0.035] p-3">
          <p className="text-xl font-bold text-white">{records.length}</p>
          <p className="text-[10px] text-white/40 mt-1">Transactions</p>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-white/30" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search customer, property or deal..."
            className="w-full rounded-xl border border-white/10 bg-[#0B0D10] py-3 pl-9 pr-3 text-xs text-white outline-none focus:border-gold/50"
          />
        </div>
        <select
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          className="rounded-xl border border-white/10 bg-[#0B0D10] px-3 py-3 text-xs text-white outline-none focus:border-gold/50"
        >
          <option value="all">All transactions</option>
          <option value="active">In progress</option>
          <option value="completed">Completed</option>
          <option value="cancelled">Cancelled / refunded</option>
        </select>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-8 text-xs text-white/40">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading customer records...
        </div>
      ) : error ? (
        <div className="rounded-xl border border-red-500/20 bg-red-500/5 p-4 text-xs text-red-300">
          {error}
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-white/[0.07] py-10 text-center">
          <Users className="w-6 h-6 text-white/20 mx-auto mb-3" />
          <p className="text-sm font-semibold text-white/70">No customer records yet</p>
          <p className="text-xs text-white/35 mt-1">
            Transactions from your company listings will appear here.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-white/[0.07]">
          {filtered.map(({ deal, customer, propertyTitle }) => (
            <div key={deal.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-4">
              <div className="min-w-0 flex items-center gap-3">
                <div className="w-9 h-9 shrink-0 rounded-full bg-gold/10 flex items-center justify-center text-xs font-bold text-gold">
                  {(customer?.full_name || customer?.username || 'C').charAt(0).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white truncate">
                    {customer?.full_name || (customer?.username ? `@${customer.username}` : 'Handova customer')}
                  </p>
                  <p className="text-[11px] text-white/40 truncate">{propertyTitle}</p>
                  <p className="text-[10px] text-white/25 mt-1">
                    {new Date(deal.created_at).toLocaleDateString('en-NG')} · {deal.id.slice(0, 8)}
                  </p>
                </div>
              </div>
              <div className="flex items-center justify-between sm:justify-end gap-3 sm:text-right">
                <div>
                  <p className="text-sm font-bold text-white">
                    {money(deal.total_payable ?? deal.amount)}
                  </p>
                  <span className={`inline-flex rounded-full px-2 py-1 mt-1 text-[9px] font-semibold ${statusStyle(deal.status)}`}>
                    {statusLabel(deal.status)}
                  </span>
                </div>
                <Link
                  to={`/deals/${deal.id}`}
                  className="rounded-lg border border-white/10 p-2 text-white/40 hover:text-gold hover:border-gold/30"
                  aria-label="Open transaction"
                >
                  <ArrowUpRight className="w-4 h-4" />
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}
      <p className="text-[10px] text-white/25">
        Customer information is limited to publicly available profile details. Transaction access follows existing account permissions.
      </p>
    </section>
  );
}
