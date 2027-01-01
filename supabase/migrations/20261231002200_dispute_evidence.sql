update storage.buckets set file_size_limit = 10485760,
  allowed_mime_types = array['image/jpeg','image/png','image/webp','application/pdf']
where id = 'disputes';

create policy disputes_insert on storage.objects for insert to authenticated
with check (bucket_id = 'disputes'
  and (storage.foldername(objects.name))[1] = auth.uid()::text
  and exists (select 1 from public.inspection_bookings b
    where b.id::text = (storage.foldername(objects.name))[2] and b.tenant_id = auth.uid()));

create policy disputes_select on storage.objects for select to authenticated
using (bucket_id = 'disputes'
  and ((storage.foldername(objects.name))[1] = auth.uid()::text or public.is_moderator_or_admin()));
