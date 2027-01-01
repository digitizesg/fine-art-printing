-- Production stages for orders (admin order page → Progress).
-- Paste into Supabase Studio → SQL Editor → New Query → Run. Safe to re-run.
--
-- status stays Stripe's payment status (pending / paid / failed / abandoned /
-- cancelled). stage is where a paid order is in production; stage_history is
-- the timeline of changes (who, when, note, tracking, whether emailed).

alter table public.orders
  add column if not exists stage text not null default 'new';

alter table public.orders
  drop constraint if exists orders_stage_check;

alter table public.orders
  add constraint orders_stage_check
  check (stage in ('new', 'proof_sent', 'proof_approved', 'on_hold', 'in_production',
                   'ready', 'dispatched', 'delivery_booked', 'completed', 'cancelled'));

alter table public.orders
  add column if not exists stage_history jsonb not null default '[]'::jsonb;

create index if not exists orders_stage_idx on public.orders (stage);

-- Orders paid before today are treated as done, so the "New" list starts clean.
-- (Only touches rows still at the default, so re-running changes nothing.)
update public.orders
   set stage = 'completed'
 where status = 'paid'
   and stage = 'new'
   and stage_history = '[]'::jsonb
   and paid_at < timestamptz '2027-01-01 00:00:00+08';
