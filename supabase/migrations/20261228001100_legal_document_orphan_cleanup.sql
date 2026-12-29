-- Permit uploaders to remove only unregistered objects left behind
-- when the legal document metadata insert fails.
-- Registered legal documents remain immutable to ordinary users.

create policy legal_service_documents_storage_delete_orphan
on storage.objects for delete
to authenticated
using (
  bucket_id = 'legal-service-documents'
  and (storage.foldername(name))[2] = auth.uid()::text
  and not exists (
    select 1
    from public.legal_service_documents d
    where d.storage_path = storage.objects.name
  )
);
