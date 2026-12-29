-- Public lawyer reputation uses only accepted legal engagements,
-- client-confirmed completions, and reviews from this workflow.

create or replace view public.legal_lawyer_reputation as
with engagement_stats as (
  select
    lawyer_id,
    count(*)::integer as accepted_engagement_count,
    count(*) filter (where status = 'completed')::integer
      as completed_engagement_count
  from public.legal_engagements
  group by lawyer_id
),
review_stats as (
  select
    lawyer_id,
    round(avg(rating)::numeric, 2) as average_rating,
    count(*)::integer as review_count
  from public.legal_engagement_reviews
  group by lawyer_id
)
select
  e.lawyer_id,
  e.accepted_engagement_count,
  e.completed_engagement_count,
  coalesce(r.average_rating, 0)::numeric(3,2) as average_rating,
  coalesce(r.review_count, 0)::integer as review_count
from engagement_stats e
left join review_stats r on r.lawyer_id = e.lawyer_id;

revoke all on public.legal_lawyer_reputation from public;
grant select on public.legal_lawyer_reputation to anon, authenticated;

-- A client can retrieve only their own review for a specific engagement.
-- An empty result means no review has been submitted yet.
create or replace function public.get_my_legal_engagement_review(
  p_engagement_id uuid
)
returns table (
  rating integer,
  review_text text,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  if not exists (
    select 1
    from public.legal_engagements e
    where e.id = p_engagement_id
      and e.client_id = auth.uid()
      and e.status = 'completed'
  ) then
    raise exception 'Only the client may access a review for their completed engagement';
  end if;

  return query
  select r.rating, r.review_text, r.created_at
  from public.legal_engagement_reviews r
  where r.engagement_id = p_engagement_id
    and r.client_id = auth.uid();
end;
$$;

revoke all on function public.get_my_legal_engagement_review(uuid)
  from public;
grant execute on function public.get_my_legal_engagement_review(uuid)
  to authenticated;
