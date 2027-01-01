-- Upload-your-image paper orders (/print-on-paper/order).
-- Paste into Supabase Studio → SQL Editor → New Query → Run. Safe to re-run.
-- Files go in the same private print-uploads bucket as canvas orders.

alter table public.orders
  drop constraint if exists orders_kind_check;

alter table public.orders
  add constraint orders_kind_check
  check (kind in ('shop', 'custom_payment', 'valuation', 'canvas_print', 'paper_print'));
