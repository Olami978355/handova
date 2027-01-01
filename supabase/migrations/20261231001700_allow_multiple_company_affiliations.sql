-- Allow an agent to maintain active affiliations with multiple companies.
-- Keep the existing unique (company_id, member_id) protection.
drop index if exists public.uq_company_members_one_active;
