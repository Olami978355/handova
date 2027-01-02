-- Subscriber listings rank as if 3 days newer.
create or replace view public.property_discovery with (security_invoker = true) as
select id, owner_id, listing_type, transaction_type, category, title, description,
  price, price_period, state, lga, address, lat, lng, bedrooms, bathrooms,
  land_size_value, land_size_unit, land_title, survey_plan_url, images, amenities,
  escrow_verified, status, view_count, created_at, updated_at, videos,
  min_rental_duration, house_rules, inspection_fee, share_count, agent_id, is_rented,
  deleted_at, is_delisted, caution_fee, company_id, branch_id,
  property_has_boost_views(id) as boost_views_eligible,
  created_at + case when property_has_boost_views(id)
    then interval '3 days' else interval '0' end as rank_at
from public.properties p;
