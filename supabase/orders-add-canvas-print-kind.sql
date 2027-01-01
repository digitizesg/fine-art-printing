-- Upload-your-image canvas orders (/canvas-printing/order).
-- Paste into Supabase Studio → SQL Editor → New Query → Run. Safe to re-run.

-- 1. Allow kind = 'canvas_print' on orders.
alter table public.orders
  drop constraint if exists orders_kind_check;

alter table public.orders
  add constraint orders_kind_check
  check (kind in ('shop', 'custom_payment', 'valuation', 'canvas_print'));

-- 2. Private bucket for customers' print files. The browser uploads with
--    one-time signed upload URLs made by /api/canvas-order/upload-url;
--    the studio downloads with signed URLs (email + admin order page).
--    No storage policies are needed: nothing reads it without a signature.
--    200 MB per file, JPG/PNG only. (The project-wide upload limit in
--    Storage settings must also be at least this.)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('print-uploads', 'print-uploads', false, 209715200, array['image/jpeg', 'image/png'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;
