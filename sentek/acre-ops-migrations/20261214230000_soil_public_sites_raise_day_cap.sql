-- Raise the public soil series cap from 14 days to 366.
-- Already applied on acre-ops. Only that number changed.

create or replace function public.soil_public_sites(p_days integer default 7)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select acre_private.soil_sites_payload(false, least(greatest(coalesce(p_days, 7), 1), 366));
$$;
