import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { BarChart3, Building2, Users, ArrowUpRight, Crown, Loader2 } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';

type Plan = 'pro' | 'pro_max';

interface WorkspaceData {
  plan: Plan | null;
  total: number;
  published: number;
  pending: number;
  activeAgents: number;
  invitedAgents: number;
}

const money = (value: number) =>
  new Intl.NumberFormat('en-NG', {
    style: 'decimal',
    maximumFractionDigits: 0,
  }).format(value);

export default function CompanyPlanWorkspace({ companyId }: { companyId: string }) {
  const { user } = useAuth();
  const [data, setData] = useState<WorkspaceData>({
    plan: null,
    total: 0,
    published: 0,
    pending: 0,
    activeAgents: 0,
    invitedAgents: 0,
  });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;

    const load = async () => {
      if (!user) {
        setLoading(false);
        return;
      }

      const [subscriptionResult, listingsResult, membersResult] = await Promise.all([
        supabase
          .from('company_subscriptions')
          .select('plan_code, current_period_end')
          .eq('company_user_id', user.id)
          .in('status', ['active', 'past_due'])
          .gt('current_period_end', new Date().toISOString())
          .order('current_period_end', { ascending: false })
          .limit(1)
          .maybeSingle(),

        supabase
          .from('properties')
          .select('id, status')
          .eq('company_id', companyId)
          .is('deleted_at', null),

        supabase
          .from('company_members')
          .select('id, status')
          .eq('company_id', companyId)
          .neq('status', 'removed'),
      ]);

      if (!alive) return;

      const listings = listingsResult.data || [];
      const members = membersResult.data || [];

      setData({
        plan: subscriptionResult.data?.plan_code === 'pro_max'
          ? 'pro_max'
          : subscriptionResult.data?.plan_code === 'pro'
            ? 'pro'
            : null,
        total: listings.length,
        published: listings.filter((item) => item.status === 'published').length,
        pending: listings.filter((item) => item.status === 'pending').length,
        activeAgents: members.filter((item) => item.status === 'active').length,
        invitedAgents: members.filter((item) => item.status === 'invited').length,
      });

      setLoading(false);
    };

    void load();
    return () => { alive = false; };
  }, [companyId, user]);

  if (loading) {
    return (
      <div className="rounded-2xl border border-white/10 bg-[#14181e] p-5 flex items-center gap-3 text-white/40">
        <Loader2 className="w-4 h-4 animate-spin" />
        <span className="text-xs">Loading workspace...</span>
      </div>
    );
  }

  if (!data.plan) {
    return (
      <section className="rounded-2xl border border-white/10 bg-[#14181e] p-5">
        <div className="flex items-center gap-2 mb-2">
          <Crown className="w-4 h-4 text-gold" />
          <h2 className="text-sm font-bold text-white">Business workspace</h2>
        </div>
        <p className="text-xs text-white/45 leading-relaxed">
          Get a clearer view of your listings, team activity and business performance.
        </p>
        <Link
          to="/subscription"
          className="inline-flex items-center gap-2 mt-4 text-xs font-bold text-gold"
        >
          Explore Pro and Pro Max <ArrowUpRight className="w-3.5 h-3.5" />
        </Link>
      </section>
    );
  }

  const metrics = [
    { label: 'Total listings', value: money(data.total) },
    { label: 'Published', value: money(data.published) },
    { label: 'Pending', value: money(data.pending) },
  ];

  return (
    <section className="rounded-2xl border border-gold/20 bg-[#14181e] p-5 sm:p-6 space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[10px] uppercase tracking-[0.18em] text-gold font-bold">
            Business workspace
          </p>
          <h2 className="text-lg font-bold text-white mt-1">
            {data.plan === 'pro_max' ? 'Pro Max' : 'Pro'}
          </h2>
          <p className="text-xs text-white/40 mt-1">
            Your subscription workspace
          </p>
        </div>
        <span className="rounded-full border border-gold/25 bg-gold/10 px-3 py-1 text-[10px] font-bold text-gold">
          ACTIVE
        </span>
      </div>

      <div className="grid grid-cols-3 gap-2">
        {metrics.map((metric) => (
          <div key={metric.label} className="rounded-xl bg-white/[0.035] p-3">
            <p className="text-xl font-bold text-white">{metric.value}</p>
            <p className="text-[10px] text-white/40 mt-1">{metric.label}</p>
          </div>
        ))}
      </div>

      <div className="border-t border-white/[0.08] pt-4">
        <div className="flex items-center gap-2 mb-3">
          <BarChart3 className="w-4 h-4 text-gold" />
          <h3 className="text-xs font-bold text-white">Portfolio overview</h3>
        </div>
        <div className="h-2 rounded-full bg-white/10 overflow-hidden flex">
          {data.total > 0 && (
            <>
              <div
                className="h-full bg-gold"
                style={{ width: `${(data.published / data.total) * 100}%` }}
              />
              <div
                className="h-full bg-amber-500/50"
                style={{ width: `${(data.pending / data.total) * 100}%` }}
              />
            </>
          )}
        </div>
        <p className="text-[10px] text-white/35 mt-2">
          Listing status across your company portfolio.
        </p>
      </div>

      {data.plan === 'pro_max' && (
        <div className="border-t border-white/[0.08] pt-4">
          <div className="flex items-center gap-2 mb-3">
            <Users className="w-4 h-4 text-gold" />
            <h3 className="text-xs font-bold text-white">Team overview</h3>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-xl bg-white/[0.035] p-3">
              <p className="text-lg font-bold text-white">{data.activeAgents}</p>
              <p className="text-[10px] text-white/40">Active team members</p>
            </div>
            <div className="rounded-xl bg-white/[0.035] p-3">
              <p className="text-lg font-bold text-white">{data.invitedAgents}</p>
              <p className="text-[10px] text-white/40">Pending invitations</p>
            </div>
          </div>
          <Link
            to="/company"
            className="inline-flex items-center gap-2 mt-3 text-xs font-bold text-gold"
          >
            Manage company team <ArrowUpRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      )}

      <Link
        to="/subscription"
        className="inline-flex items-center gap-2 text-[11px] text-white/40 hover:text-gold transition-colors"
      >
        Subscription and billing <Building2 className="w-3.5 h-3.5" />
      </Link>
    </section>
  );
}
