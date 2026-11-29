-- СнегКазань: обновление чата, статусов и приватного хранилища фотографий.
-- Выполнять в Supabase SQL Editor после резервной копии.

alter table public.messages add column if not exists image_url text;
alter table public.messages add column if not exists message_type text not null default 'text';
alter table public.tickets add column if not exists closed_at timestamptz;

-- Обновляем CHECK-ограничения, если прежняя версия ограничивала список услуг/статусов.
do $$
declare con record;
begin
  for con in
    select c.conname, c.conrelid::regclass as rel
    from pg_constraint c
    where c.conrelid in ('public.tickets'::regclass, 'public.messages'::regclass)
      and c.contype = 'c'
      and (
        pg_get_constraintdef(c.oid) ilike '%service%'
        or pg_get_constraintdef(c.oid) ilike '%status%'
        or pg_get_constraintdef(c.oid) ilike '%sender_role%'
      )
  loop
    execute format('alter table %s drop constraint %I', con.rel, con.conname);
  end loop;
end $$;

alter table public.tickets
  add constraint tickets_service_values_check
  check (service in ('parking','courtyard','roof','removal','car','territory'));
alter table public.tickets
  add constraint tickets_status_values_check
  check (status in ('open','in-progress','ordered','completed','closed'));
alter table public.messages
  add constraint messages_sender_role_values_check
  check (sender_role in ('client','admin','system'));


-- Проверка роли администратора выполняется на сервере, а не в браузере.
create or replace function public.is_admin_user()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.is_admin = true
  );
$$;
revoke all on function public.is_admin_user() from public;
grant execute on function public.is_admin_user() to authenticated;

alter table public.profiles enable row level security;
alter table public.tickets enable row level security;
alter table public.messages enable row level security;
alter table public.reviews enable row level security;

-- Важно: политики permissive в PostgreSQL объединяются через OR.
-- Удаляем прежние политики на этих таблицах, чтобы старые широкие правила
-- не обходили ограничения ниже. Если у вас есть собственные дополнительные
-- сценарии доступа, добавьте их обратно с отдельными проверками.
do $$
declare pol record;
begin
  for pol in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in ('profiles','tickets','messages','reviews')
  loop
    execute format('drop policy if exists %I on %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  end loop;
end $$;

drop policy if exists chat_files_read_participants on storage.objects;
drop policy if exists chat_files_upload_participants on storage.objects;

create policy profiles_read_self on public.profiles
for select to authenticated
using (user_id = auth.uid() or public.is_admin_user());

create policy tickets_read_owner_or_admin on public.tickets
for select to authenticated
using (client_id = auth.uid() or public.is_admin_user());

create policy tickets_create_owner on public.tickets
for insert to authenticated
with check (client_id = auth.uid());

create policy tickets_update_admin on public.tickets
for update to authenticated
using (public.is_admin_user())
with check (public.is_admin_user());

create policy messages_read_ticket_participant on public.messages
for select to authenticated
using (
  public.is_admin_user() or exists (
    select 1 from public.tickets t
    where t.id = messages.ticket_id and t.client_id = auth.uid()
  )
);

create policy messages_create_client_or_admin on public.messages
for insert to authenticated
with check (
  (public.is_admin_user() and sender_id = auth.uid() and sender_role in ('admin','system'))
  or
  (sender_id = auth.uid() and sender_role = 'client' and exists (
    select 1 from public.tickets t
    where t.id = messages.ticket_id
      and t.client_id = auth.uid()
      and t.status not in ('completed','closed')
  ))
);

create policy reviews_read_public on public.reviews
for select to anon, authenticated
using (true);

create policy reviews_create_after_completion on public.reviews
for insert to authenticated
with check (
  client_id = auth.uid() and exists (
    select 1 from public.tickets t
    where t.id = reviews.ticket_id
      and t.client_id = auth.uid()
      and t.status in ('completed','closed')
  )
);

create policy reviews_update_admin on public.reviews
for update to authenticated
using (public.is_admin_user())
with check (public.is_admin_user());

-- Приватное хранилище: изображения выдаются через временные signed URL.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-attachments', 'chat-attachments', false, 8388608, array['image/jpeg','image/png','image/webp','image/gif','image/heic'])
on conflict (id) do update set public = false, file_size_limit = 8388608,
  allowed_mime_types = array['image/jpeg','image/png','image/webp','image/gif','image/heic'];

create policy chat_files_read_participants on storage.objects
for select to authenticated
using (
  bucket_id = 'chat-attachments' and (
    public.is_admin_user() or exists (
      select 1 from public.tickets t
      where t.id::text = (storage.foldername(name))[1]
        and t.client_id = auth.uid()
    )
  )
);

create policy chat_files_upload_participants on storage.objects
for insert to authenticated
with check (
  bucket_id = 'chat-attachments' and (
    public.is_admin_user() or exists (
      select 1 from public.tickets t
      where t.id::text = (storage.foldername(name))[1]
        and t.client_id = auth.uid()
        and t.status not in ('completed','closed')
    )
  )
);

-- Назначьте администратора отдельной учётной записи Supabase Auth:
-- 1) Создайте пользователя в Authentication -> Users (email + пароль).
-- 2) Подставьте его UUID вместо <ADMIN_AUTH_USER_UUID> и выполните:
-- insert into public.profiles (user_id, is_admin)
-- values ('<ADMIN_AUTH_USER_UUID>'::uuid, true)
-- on conflict (user_id) do update set is_admin = true;
-- Не используйте анонимную клиентскую учётную запись для администратора.
