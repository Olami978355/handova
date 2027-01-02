import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Search, Scale, MapPin } from 'lucide-react';
import { supabase } from '../lib/supabase';

const PAGE_SIZE = 24;
const STATE_OPTIONS = ['Lagos', 'Oyo', 'Ogun', 'Rivers', 'FCT', 'Kano', 'Other'];

interface LawyerListing {
  id: string;
  user_id: string;
  specialty: string;
  states_covered: string[] | null;
  full_name: string | null;
  username: string | null;
  avatar_url: string | null;
  accepted_engagement_count: number;
  completed_engagement_count: number;
  average_rating: number;
  review_count: number;
}

type SpecialtyFilter = 'all' | 'tenancy' | 'property_title';

export default function LawyerDirectory() {
  const navigate = useNavigate();
  const openChat = async (lawyerId: string) => {
    const { data: session } = await supabase.auth.getSession();
    if (!session.session) return navigate('/login');
    const { data, error } = await supabase.rpc('handova_open_legal_chat', { p_lawyer: lawyerId });
    if (error) return window.alert(error.message);
    navigate('/messages?id=' + data);
  };
  const [lawyers, setLawyers] = useState<LawyerListing[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [search, setSearch] = useState('');
  const [specialty, setSpecialty] = useState<SpecialtyFilter>('all');
  const [stateFilter, setStateFilter] = useState<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchLawyers = useCallback(async (
    searchTerm: string,
    spec: SpecialtyFilter,
    state: string | null,
    offset: number
  ) => {
    let query = supabase
      .from('lawyer_verifications')
      .select('id, user_id, specialty, states_covered')
      .eq('status', 'approved')
      .order('reviewed_at', { ascending: false })
      .range(offset, offset + PAGE_SIZE - 1);

    if (spec !== 'all') {
      query = query.or(`specialty.eq.${spec},specialty.eq.both`);
    }
    if (state) query = query.contains('states_covered', [state]);

    const { data: verifications, error } = await query;
    if (error) {
      console.error('Unable to load lawyers:', error);
      return [];
    }
    if (!verifications?.length) return [];

    const userIds = verifications.map(v => v.user_id);
    const { data: reputationRows, error: reputationError } = await supabase
      .from('legal_lawyer_reputation')
      .select('lawyer_id, accepted_engagement_count, completed_engagement_count, average_rating, review_count')
      .in('lawyer_id', userIds);

    if (reputationError) {
      console.warn('Lawyer reputation is not available yet:', reputationError);
    }
    const reputationMap = Object.fromEntries((reputationRows || []).map(row => [row.lawyer_id, row]));

    const { data: profiles, error: profileError } = await supabase
      .from('public_profiles')
      .select('id, full_name, username, avatar_url')
      .in('id', userIds)
      .not('username', 'is', null);

    if (profileError) {
      console.error('Unable to load lawyer profiles:', profileError);
      return [];
    }

    const profileMap = Object.fromEntries((profiles || []).map(p => [p.id, p]));
    let results: LawyerListing[] = verifications
      .filter(v => profileMap[v.user_id])
      .map(v => ({
        id: v.id,
        user_id: v.user_id,
        specialty: v.specialty,
        states_covered: v.states_covered || [],
        full_name: profileMap[v.user_id].full_name,
        username: profileMap[v.user_id].username,
        avatar_url: profileMap[v.user_id].avatar_url,
        accepted_engagement_count: Number(reputationMap[v.user_id]?.accepted_engagement_count || 0),
        completed_engagement_count: Number(reputationMap[v.user_id]?.completed_engagement_count || 0),
        average_rating: Number(reputationMap[v.user_id]?.average_rating || 0),
        review_count: Number(reputationMap[v.user_id]?.review_count || 0),
      }));

    if (searchTerm.trim()) {
      const term = searchTerm.trim().toLowerCase();
      results = results.filter(l =>
        l.full_name?.toLowerCase().includes(term) ||
        l.username?.toLowerCase().includes(term)
      );
    }

    return results;
  }, []);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      setLoading(true);
      const data = await fetchLawyers(search, specialty, stateFilter, 0);
      setLawyers(data);
      setHasMore(data.length === PAGE_SIZE);
      setLoading(false);
    }, 300);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [search, specialty, stateFilter, fetchLawyers]);

  const handleLoadMore = async () => {
    setLoadingMore(true);
    const more = await fetchLawyers(search, specialty, stateFilter, lawyers.length);
    setLawyers(prev => [...prev, ...more]);
    setHasMore(more.length === PAGE_SIZE);
    setLoadingMore(false);
  };

  const specialtyLabel = (value: string) => {
    if (value === 'property_title') return 'Property and title';
    if (value === 'both') return 'Tenancy and property';
    return 'Tenancy';
  };

  return (
    <main className="min-h-screen bg-slate-50 pb-24">
      <div className="max-w-6xl mx-auto px-5 py-10">
        <header className="mb-8">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500 mb-2">
            Legal services
          </p>
          <h1 className="text-3xl font-semibold tracking-tight text-slate-900">
            Find a lawyer
          </h1>
          <p className="text-sm text-slate-600 mt-2 max-w-2xl">
            Find a lawyer for property-related legal work. Review their practice
            areas and send a request describing the service you need.
          </p>
        </header>

        <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 mb-5">
          <div className="relative">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search by lawyer name or username"
              className="w-full rounded-xl border border-slate-200 bg-white py-3 pl-10 pr-4 text-sm text-slate-900 outline-none focus:border-slate-500 focus:ring-2 focus:ring-slate-100"
            />
          </div>

          <div className="flex flex-wrap gap-2 mt-4">
            {([
              { key: 'all', label: 'All specialties' },
              { key: 'tenancy', label: 'Tenancy' },
              { key: 'property_title', label: 'Property and title' },
            ] as { key: SpecialtyFilter; label: string }[]).map(option => (
              <button
                key={option.key}
                onClick={() => setSpecialty(option.key)}
                className={`rounded-full px-4 py-2 text-xs font-medium border transition-colors ${
                  specialty === option.key
                    ? 'bg-slate-900 border-slate-900 text-white'
                    : 'bg-white border-slate-200 text-slate-600 hover:border-slate-400'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 mt-3">
            <span className="text-xs text-slate-500 mr-1">Location</span>
            <button
              onClick={() => setStateFilter(null)}
              className={`rounded-full px-3 py-1.5 text-xs border ${
                stateFilter === null
                  ? 'bg-slate-100 border-slate-300 text-slate-900'
                  : 'border-slate-200 text-slate-500'
              }`}
            >
              Any state
            </button>
            {STATE_OPTIONS.map(state => (
              <button
                key={state}
                onClick={() => setStateFilter(stateFilter === state ? null : state)}
                className={`rounded-full px-3 py-1.5 text-xs border ${
                  stateFilter === state
                    ? 'bg-slate-100 border-slate-300 text-slate-900'
                    : 'border-slate-200 text-slate-500'
                }`}
              >
                {state}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="py-20 text-center text-sm text-slate-500">Loading lawyers…</div>
        ) : lawyers.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-2xl py-16 px-6 text-center">
            <Scale className="w-8 h-8 text-slate-400 mx-auto mb-3" />
            <h2 className="text-base font-semibold text-slate-800">No lawyers found</h2>
            <p className="text-sm text-slate-500 mt-1">
              Try another search or change your filters.
            </p>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {lawyers.map(lawyer => (
                <article
                  key={lawyer.id}
                  className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col"
                >
                  <Link
                    to={`/u/${lawyer.username}`}
                    className="flex items-center gap-3 min-w-0"
                  >
                    <div className="w-12 h-12 rounded-full bg-slate-100 overflow-hidden flex items-center justify-center text-slate-600 font-semibold shrink-0">
                      {lawyer.avatar_url ? (
                        <img
                          src={lawyer.avatar_url}
                          alt=""
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        (lawyer.full_name || 'L').charAt(0).toUpperCase()
                      )}
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-sm font-semibold text-slate-900 truncate">
                        {lawyer.full_name || 'Lawyer'}
                      </h2>
                      <p className="text-xs text-slate-500 truncate">
                        @{lawyer.username}
                      </p>
                    </div>
                  </Link>

                  <div className="mt-5 flex-1">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 mb-3">
                      {lawyer.review_count > 0 ? (
                        <span className="inline-flex items-center gap-1 font-semibold text-slate-800">
                          <span className="text-amber-500">★</span> {lawyer.average_rating.toFixed(2)} ({lawyer.review_count} {lawyer.review_count === 1 ? 'review' : 'reviews'})
                        </span>
                      ) : (
                        <span>No reviews yet</span>
                      )}
                      <span>{lawyer.accepted_engagement_count} accepted</span>
                      <span>{lawyer.completed_engagement_count} completed</span>
                    </div>
                    <p className="text-sm font-medium text-slate-800">
                      {specialtyLabel(lawyer.specialty)}
                    </p>
                    <p className="flex items-start gap-1.5 text-xs text-slate-500 mt-2">
                      <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      {(lawyer.states_covered || []).length
                        ? lawyer.states_covered!.join(', ')
                        : 'Location not specified'}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => openChat(lawyer.user_id)}
                    className="mt-5 w-full rounded-xl bg-slate-900 px-4 py-3 text-center text-sm font-medium text-white hover:bg-slate-700"
                  >
                    Message
                  </button>
                </article>
              ))}
            </div>

            {hasMore && (
              <div className="flex justify-center mt-7">
                <button
                  onClick={handleLoadMore}
                  disabled={loadingMore}
                  className="rounded-xl border border-slate-300 bg-white px-6 py-3 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  {loadingMore ? 'Loading…' : 'Load more lawyers'}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}
