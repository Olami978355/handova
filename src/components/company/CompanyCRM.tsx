import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Search, Users, Loader2, RefreshCw, CalendarDays, MessageSquare,
  Save, Plus, Clock3, UserRound
} from 'lucide-react';
import { supabase } from '../../lib/supabase';

type CRMRecord = {
  id: string;
  company_id: string;
  deal_id: string;
  property_id: string;
  customer_id: string;
  branch_id: string | null;
  stage: 'new' | 'contacted' | 'viewing' | 'negotiating' | 'converted' | 'lost';
  private_notes: string | null;
  next_follow_up_at: string | null;
  created_at: string;
  updated_at: string;
};

type Customer = {
  id: string;
  full_name: string | null;
  username: string | null;
  avatar_url: string | null;
};

type Activity = {
  id: string;
  record_id: string;
  actor_id: string;
  activity_type: string;
  body: string;
  created_at: string;
};

const STAGES = [
  ['new', 'New'],
  ['contacted', 'Contacted'],
  ['viewing', 'Viewing'],
  ['negotiating', 'Negotiating'],
  ['converted', 'Converted'],
  ['lost', 'Lost'],
] as const;

const stageLabel = (stage: string) =>
  STAGES.find(([value]) => value === stage)?.[1] || stage;

const stageStyle = (stage: string) => {
  if (stage === 'converted') return 'bg-emerald-500/10 text-emerald-400';
  if (stage === 'lost') return 'bg-red-500/10 text-red-400';
  if (stage === 'negotiating') return 'bg-gold/10 text-gold';
  return 'bg-white/[0.07] text-white/60';
};

const dateLabel = (value: string) =>
  new Date(value).toLocaleDateString('en-NG', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

const dateTimeLocal = (value: string | null) => {
  if (!value) return '';
  const date = new Date(value);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
};

export default function CompanyCRM({ companyId }: { companyId: string }) {
  const [records, setRecords] = useState<CRMRecord[]>([]);
  const [customers, setCustomers] = useState<Record<string, Customer>>({});
  const [properties, setProperties] = useState<Record<string, string>>({});
  const [activities, setActivities] = useState<Activity[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(true);
  const [activityLoading, setActivityLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [notes, setNotes] = useState('');
  const [stage, setStage] = useState<CRMRecord['stage']>('new');
  const [followUp, setFollowUp] = useState('');
  const [activityType, setActivityType] = useState('note');
  const [activityBody, setActivityBody] = useState('');
  const [actionError, setActionError] = useState('');
  const [actionMessage, setActionMessage] = useState('');
  const [canManageCRM, setCanManageCRM] = useState(false);
  const [permissionLoading, setPermissionLoading] = useState(true);

  const selected = records.find((record) => record.id === selectedId) || null;

  useEffect(() => {
    let active = true;

    const checkPermission = async () => {
      setCanManageCRM(false);
      setPermissionLoading(true);

      if (!selected) {
        setPermissionLoading(false);
        return;
      }

      try {
        const { data: authData, error: authError } = await supabase.auth.getUser();
        if (authError || !authData.user) return;

        if (authData.user.id === companyId) {
          if (active) setCanManageCRM(true);
          return;
        }

        if (!selected.branch_id) return;

        const { data, error: permissionError } = await supabase.rpc(
          'company_user_can_access_branch',
          {
            p_branch_id: selected.branch_id,
            p_permission: 'manage_crm',
          }
        );

        if (permissionError) throw permissionError;
        if (active) setCanManageCRM(data === true);
      } catch {
        if (active) setCanManageCRM(false);
      } finally {
        if (active) setPermissionLoading(false);
      }
    };

    void checkPermission();
    return () => { active = false; };
  }, [companyId, selected?.id, selected?.branch_id]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');

    try {
      const { data, error: recordsError } = await supabase
        .from('company_crm_records')
        .select('id, company_id, deal_id, property_id, customer_id, branch_id, stage, private_notes, next_follow_up_at, created_at, updated_at')
        .eq('company_id', companyId)
        .order('updated_at', { ascending: false })
        .limit(250);

      if (recordsError) throw recordsError;

      const rows = (data || []) as CRMRecord[];
      const customerIds = [...new Set(rows.map((row) => row.customer_id).filter(Boolean))];
      const propertyIds = [...new Set(rows.map((row) => row.property_id).filter(Boolean))];

      const [customerResult, propertyResult] = await Promise.all([
        customerIds.length
          ? supabase.from('public_profiles')
              .select('id, full_name, username, avatar_url')
              .in('id', customerIds)
          : Promise.resolve({ data: [], error: null }),
        propertyIds.length
          ? supabase.from('properties')
              .select('id, title')
              .in('id', propertyIds)
          : Promise.resolve({ data: [], error: null }),
      ]);

      if (customerResult.error) throw customerResult.error;
      if (propertyResult.error) throw propertyResult.error;

      const customerMap: Record<string, Customer> = {};
      (customerResult.data || []).forEach((customer) => {
        customerMap[customer.id] = customer as Customer;
      });

      const propertyMap: Record<string, string> = {};
      (propertyResult.data || []).forEach((property) => {
        propertyMap[property.id] = property.title || 'Property';
      });

      setRecords(rows);
      setCustomers(customerMap);
      setProperties(propertyMap);
      setSelectedId((current) =>
        current && rows.some((row) => row.id === current)
          ? current
          : rows[0]?.id || ''
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load customer records.');
    } finally {
      setLoading(false);
    }
  }, [companyId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!selected) {
      setActivities([]);
      return;
    }

    setStage(selected.stage);
    setNotes(selected.private_notes || '');
    setFollowUp(dateTimeLocal(selected.next_follow_up_at));
    setActionError('');
    setActionMessage('');

    let active = true;
    const loadActivities = async () => {
      setActivityLoading(true);
      const { data, error: activityError } = await supabase
        .from('company_crm_activities')
        .select('id, record_id, actor_id, activity_type, body, created_at')
        .eq('record_id', selected.id)
        .order('created_at', { ascending: false })
        .limit(50);

      if (!active) return;
      if (activityError) {
        setActionError(activityError.message);
        setActivities([]);
      } else {
        setActivities((data || []) as Activity[]);
      }
      setActivityLoading(false);
    };

    void loadActivities();
    return () => { active = false; };
  }, [selectedId, selected?.id]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();

    return records.filter((record) => {
      const customer = customers[record.customer_id];
      const propertyTitle = properties[record.property_id] || 'Property';
      const matchesSearch = !term || [
        customer?.full_name,
        customer?.username,
        propertyTitle,
        record.deal_id,
      ].some((value) => value?.toLowerCase().includes(term));

      return matchesSearch && (filter === 'all' || record.stage === filter);
    });
  }, [records, customers, properties, search, filter]);

  const customerCount = new Set(records.map((record) => record.customer_id)).size;
  const followUpCount = records.filter((record) =>
    record.next_follow_up_at &&
    new Date(record.next_follow_up_at).getTime() >= Date.now()
  ).length;

  const saveRecord = async () => {
    if (!selected) return;
    setSaving(true);
    setActionError('');
    setActionMessage('');

    const nextFollowUp = followUp ? new Date(followUp).toISOString() : null;
    const { error: updateError } = await supabase
      .from('company_crm_records')
      .update({
        stage,
        private_notes: notes.trim() || null,
        next_follow_up_at: nextFollowUp,
      })
      .eq('id', selected.id)
      .eq('company_id', companyId);

    if (updateError) {
      setActionError(updateError.message);
      setSaving(false);
      return;
    }

    const changedStage = selected.stage !== stage;
    let stageActivityError = '';

    if (changedStage) {
      const { data: authData } = await supabase.auth.getUser();
      if (authData.user) {
        const { error: logError } = await supabase
          .from('company_crm_activities')
          .insert({
            record_id: selected.id,
            company_id: companyId,
            branch_id: selected.branch_id,
            actor_id: authData.user.id,
            activity_type: 'status_change',
            body: 'Stage changed to ' + stageLabel(stage) + '.',
          });

        if (logError) {
          stageActivityError = logError.message;
          setActionError('Record saved, but the stage activity could not be logged: ' + logError.message);
        }
      }
    }

    setRecords((current) => current.map((record) =>
      record.id === selected.id
        ? { ...record, stage, private_notes: notes.trim() || null, next_follow_up_at: nextFollowUp, updated_at: new Date().toISOString() }
        : record
    ));

    if (!stageActivityError) setActionMessage('Customer record saved.');
    setSaving(false);
  };

  const addActivity = async () => {
    if (!selected || !activityBody.trim()) return;
    setSaving(true);
    setActionError('');
    setActionMessage('');

    const { data: authData, error: authError } = await supabase.auth.getUser();
    if (authError || !authData.user) {
      setActionError('Your session could not be verified. Please sign in again.');
      setSaving(false);
      return;
    }

    const { error: insertError } = await supabase
      .from('company_crm_activities')
      .insert({
        record_id: selected.id,
        company_id: companyId,
        branch_id: selected.branch_id,
        actor_id: authData.user.id,
        activity_type: activityType,
        body: activityBody.trim(),
      });

    if (insertError) {
      setActionError(insertError.message);
      setSaving(false);
      return;
    }

    setActivityBody('');
    setActionMessage('Activity added.');
    const { data, error: refreshError } = await supabase
      .from('company_crm_activities')
      .select('id, record_id, actor_id, activity_type, body, created_at')
      .eq('record_id', selected.id)
      .order('created_at', { ascending: false })
      .limit(50);

    if (!refreshError) setActivities((data || []) as Activity[]);
    setSaving(false);
  };

  return (
    <section className="rounded-2xl border border-white/10 bg-[#14181e] p-5 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[10px] uppercase tracking-[0.18em] text-gold font-bold">
            Customer relationships
          </p>
          <h2 className="text-lg font-bold text-white mt-1">Customer CRM</h2>
          <p className="text-xs text-white/40 mt-1">
            Keep track of customer conversations, progress and follow-ups.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="rounded-lg border border-white/10 p-2 text-white/50 hover:text-gold disabled:opacity-40"
          aria-label="Refresh customer records"
        >
          <RefreshCw className={'w-4 h-4 ' + (loading ? 'animate-spin' : '')} />
        </button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <div className="rounded-xl bg-white/[0.035] p-3">
          <p className="text-xl font-bold text-white">{customerCount}</p>
          <p className="text-[10px] text-white/40 mt-1">Customers</p>
        </div>
        <div className="rounded-xl bg-white/[0.035] p-3">
          <p className="text-xl font-bold text-white">{records.length}</p>
          <p className="text-[10px] text-white/40 mt-1">CRM records</p>
        </div>
        <div className="rounded-xl bg-white/[0.035] p-3 col-span-2 sm:col-span-1">
          <p className="text-xl font-bold text-white">{followUpCount}</p>
          <p className="text-[10px] text-white/40 mt-1">Upcoming follow-ups</p>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-white/30" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search customer, property or reference..."
            className="w-full rounded-xl border border-white/10 bg-[#0B0D10] py-3 pl-9 pr-3 text-xs text-white outline-none focus:border-gold/50"
          />
        </div>
        <select
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          className="rounded-xl border border-white/10 bg-[#0B0D10] px-3 py-3 text-xs text-white outline-none focus:border-gold/50"
        >
          <option value="all">All stages</option>
          {STAGES.map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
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
      ) : records.length === 0 ? (
        <div className="rounded-xl border border-white/[0.07] py-10 text-center">
          <Users className="w-6 h-6 text-white/20 mx-auto mb-3" />
          <p className="text-sm font-semibold text-white/70">No customer records yet</p>
          <p className="text-xs text-white/35 mt-1">
            Customers from company transactions will appear here.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] gap-4">
          <div className="min-w-0 divide-y divide-white/[0.07] rounded-xl border border-white/[0.07]">
            {filtered.length === 0 ? (
              <p className="p-5 text-xs text-white/40">No customers match this search.</p>
            ) : filtered.map((record) => {
              const customer = customers[record.customer_id];
              const name = customer?.full_name ||
                (customer?.username ? '@' + customer.username : 'Handova customer');

              return (
                <button
                  type="button"
                  key={record.id}
                  onClick={() => setSelectedId(record.id)}
                  className={'w-full text-left p-4 transition-colors ' +
                    (selectedId === record.id ? 'bg-gold/[0.07]' : 'hover:bg-white/[0.025]')}
                >
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 shrink-0 rounded-full bg-gold/10 flex items-center justify-center text-xs font-bold text-gold">
                      {name.charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-white truncate">{name}</p>
                      <p className="text-[11px] text-white/40 truncate">
                        {properties[record.property_id] || 'Property'}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 mt-2">
                        <span className={'inline-flex rounded-full px-2 py-1 text-[9px] font-semibold ' + stageStyle(record.stage)}>
                          {stageLabel(record.stage)}
                        </span>
                        {record.next_follow_up_at && (
                          <span className="text-[10px] text-white/35">
                            Follow-up {dateLabel(record.next_follow_up_at)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {selected ? (
            <div className="min-w-0 rounded-xl border border-white/[0.07] p-4 sm:p-5 space-y-5">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 shrink-0 rounded-full bg-gold/10 flex items-center justify-center text-gold">
                  <UserRound className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-white">
                    {customers[selected.customer_id]?.full_name ||
                      (customers[selected.customer_id]?.username
                        ? '@' + customers[selected.customer_id].username
                        : 'Handova customer')}
                  </h3>
                  <p className="text-xs text-white/40 mt-1">
                    {properties[selected.property_id] || 'Property'}
                  </p>
                  <p className="text-[10px] text-white/25 mt-1">
                    Added {dateLabel(selected.created_at)} · Ref {selected.deal_id.slice(0, 8)}
                  </p>
                </div>
              </div>

              {!permissionLoading && !canManageCRM && (
                <p className="rounded-lg border border-white/10 bg-white/[0.025] p-3 text-[11px] text-white/45">
                  You can view this customer record, but you do not have permission to edit CRM details.
                </p>
              )}

              <div className="space-y-3">
                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-white/40 mb-2">Relationship stage</label>
                  <select
                    value={stage}
                    disabled={!canManageCRM || permissionLoading}
                    onChange={(event) => setStage(event.target.value as CRMRecord['stage'])}
                    className="w-full rounded-lg border border-white/10 bg-[#0B0D10] px-3 py-3 text-xs text-white outline-none focus:border-gold/50"
                  >
                    {STAGES.map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-white/40 mb-2">
                    <CalendarDays className="w-3.5 h-3.5" /> Next follow-up
                  </label>
                  <input
                    type="datetime-local"
                    value={followUp}
                    disabled={!canManageCRM || permissionLoading}
                    onChange={(event) => setFollowUp(event.target.value)}
                    className="w-full rounded-lg border border-white/10 bg-[#0B0D10] px-3 py-3 text-xs text-white outline-none focus:border-gold/50"
                  />
                </div>

                <div>
                  <label className="block text-[10px] uppercase tracking-wider text-white/40 mb-2">Private team notes</label>
                  <textarea
                    value={notes}
                    disabled={!canManageCRM || permissionLoading}
                    onChange={(event) => setNotes(event.target.value)}
                    maxLength={10000}
                    rows={4}
                    placeholder="Add context for your team..."
                    className="w-full resize-y rounded-lg border border-white/10 bg-[#0B0D10] px-3 py-3 text-xs text-white outline-none focus:border-gold/50"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => void saveRecord()}
                  disabled={saving || !canManageCRM || permissionLoading}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-gold px-4 py-2.5 text-xs font-bold text-[#0B0D10] disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" /> {saving ? 'Saving...' : 'Save customer record'}
                </button>
              </div>

              <div className="border-t border-white/[0.07] pt-4 space-y-3">
                <div className="flex items-center gap-2">
                  <MessageSquare className="w-4 h-4 text-gold" />
                  <h4 className="text-xs font-bold text-white">Activity history</h4>
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                  <select
                    value={activityType}
                    disabled={!canManageCRM || permissionLoading}
                    onChange={(event) => setActivityType(event.target.value)}
                    className="rounded-lg border border-white/10 bg-[#0B0D10] px-3 py-2.5 text-xs text-white"
                  >
                    <option value="note">Note</option>
                    <option value="call">Call</option>
                    <option value="email">Email</option>
                    <option value="meeting">Meeting</option>
                    <option value="follow_up">Follow-up</option>
                  </select>
                  <input
                    value={activityBody}
                    disabled={!canManageCRM || permissionLoading}
                    onChange={(event) => setActivityBody(event.target.value)}
                    maxLength={5000}
                    placeholder="Record an interaction..."
                    className="min-w-0 flex-1 rounded-lg border border-white/10 bg-[#0B0D10] px-3 py-2.5 text-xs text-white outline-none focus:border-gold/50"
                  />
                  <button
                    type="button"
                    onClick={() => void addActivity()}
                    disabled={saving || !canManageCRM || permissionLoading || !activityBody.trim()}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-gold/30 px-3 py-2.5 text-xs text-gold disabled:opacity-40"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add
                  </button>
                </div>

                {actionError && (
                  <p className="rounded-lg border border-red-500/20 bg-red-500/5 p-3 text-[11px] text-red-300">
                    {actionError}
                  </p>
                )}
                {actionMessage && (
                  <p className="text-[11px] text-emerald-400">{actionMessage}</p>
                )}

                {activityLoading ? (
                  <p className="flex items-center gap-2 text-[11px] text-white/35">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading activity...
                  </p>
                ) : activities.length === 0 ? (
                  <p className="text-[11px] text-white/35">No activity recorded yet.</p>
                ) : (
                  <div className="space-y-3">
                    {activities.map((activity) => (
                      <div key={activity.id} className="border-l border-white/10 pl-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[10px] font-semibold text-gold">
                            {activity.activity_type.replace(/_/g, ' ')}
                          </span>
                          <span className="inline-flex items-center gap-1 text-[10px] text-white/30">
                            <Clock3 className="w-3 h-3" /> {dateLabel(activity.created_at)}
                          </span>
                        </div>
                        <p className="text-xs text-white/65 mt-1 whitespace-pre-wrap break-words">
                          {activity.body}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-white/[0.07] p-6 text-xs text-white/40">
              Select a customer to view their CRM record.
            </div>
          )}
        </div>
      )}

      <p className="text-[10px] text-white/25">
        CRM notes and activity are private to authorised company workspace members. Transaction financials are not displayed here.
      </p>
    </section>
  );
}
