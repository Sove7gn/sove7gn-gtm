-- 26 Dec: a pay estimate for jobs that don't state it (monthly, in budget_cur), so every job can be filtered by budget
alter table public.crm_job_signals add column if not exists est text not null default '', add column if not exists est_lo numeric, add column if not exists est_hi numeric;
