-- 26 Dec: LinkedIn jobs as buying signals (the CRM's Signals page). Written by the job-signals function only; the team can read.
-- status: found (seen in search) -> read (job text saved) -> new (matches what we sell, waiting for a decision) -> sent | trash; no = not a match, dup = same company again
create table if not exists public.crm_job_signals (
  job_id text primary key, status text not null default 'found' check (status in ('found', 'read', 'new', 'sent', 'trash', 'no', 'dup')),
  title text not null, company text not null, company_key text not null default '', company_url text not null default '', location text not null default '', place text not null default '', query text not null default '', posted_at date,
  jd text, applicants text not null default '', budget text not null default '', budget_cur text not null default '', budget_lo numeric, budget_hi numeric,
  lane text not null default '', score int, what text not null default '', problem text not null default '', angle text not null default '', launch text not null default '', size text not null default '', why text not null default '',
  poster jsonb, contact jsonb, other jsonb, contact_at timestamptz, note text not null default '', known text not null default '',
  lead_id uuid references public.crm_leads(id) on delete set null, sent_li timestamptz, sent_email timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create index if not exists crm_job_signals_status on public.crm_job_signals (status, posted_at desc);
create index if not exists crm_job_signals_company on public.crm_job_signals (company_key);
alter table public.crm_job_signals enable row level security;
drop policy if exists team_read on public.crm_job_signals;
create policy team_read on public.crm_job_signals for select using ((select public.crm_is_member()));
drop trigger if exists crm_job_signals_upd on public.crm_job_signals;
create trigger crm_job_signals_upd before insert or update on public.crm_job_signals for each row execute function public.crm_touch_updated();
-- People emailed from a job signal get emails about that job, not the general founder sequence
alter table public.crm_email_leads add column if not exists track text not null default '', add column if not exists job_role text not null default '';
