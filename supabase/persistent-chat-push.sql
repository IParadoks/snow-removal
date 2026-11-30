-- СнегКазань: push-подписки и права на фото администратора.
-- Выполнять в Supabase SQL Editor после резервной копии.
-- Ожидаемые поля проекта: profiles.user_id, profiles.is_admin; tickets.id, tickets.client_id.

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('client','admin')),
  ticket_id uuid null references public.tickets(id) on delete cascade,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

alter table public.push_subscriptions enable row level security;

-- Пользователь может добавлять/обновлять/удалять только собственную клиентскую подписку
-- и только для заявки, принадлежащей ему.
drop policy if exists push_client_manage_own on public.push_subscriptions;
create policy push_client_manage_own on public.push_subscriptions
for all to authenticated
using (user_id = auth.uid() and role = 'client' and exists (
  select 1 from public.tickets t where t.id = ticket_id and t.client_id = auth.uid()
))
with check (user_id = auth.uid() and role = 'client' and ticket_id is not null and exists (
  select 1 from public.tickets t where t.id = ticket_id and t.client_id = auth.uid()
));

-- Только администратор с профилем is_admin=true может регистрировать общую админскую подписку.
drop policy if exists push_admin_manage_own on public.push_subscriptions;
create policy push_admin_manage_own on public.push_subscriptions
for all to authenticated
using (user_id = auth.uid() and role = 'admin' and ticket_id is null and exists (
  select 1 from public.profiles p where p.user_id = auth.uid() and p.is_admin = true
))
with check (user_id = auth.uid() and role = 'admin' and ticket_id is null and exists (
  select 1 from public.profiles p where p.user_id = auth.uid() and p.is_admin = true
));

drop policy if exists push_admin_read_all on public.push_subscriptions;
create policy push_admin_read_all on public.push_subscriptions
for select to authenticated
using (exists (select 1 from public.profiles p where p.user_id = auth.uid() and p.is_admin = true));

-- Дополнительное разрешение на загрузку фото в папку заявки от администратора.
-- Существующие клиентские политики не удаляются.
drop policy if exists chat_attachments_admin_insert on storage.objects;
create policy chat_attachments_admin_insert on storage.objects
for insert to authenticated
with check (
  bucket_id = 'chat-attachments'
  and (storage.foldername(name))[2] = 'admin'
  and exists (select 1 from public.profiles p where p.user_id = auth.uid() and p.is_admin = true)
);

drop policy if exists chat_attachments_admin_select on storage.objects;
create policy chat_attachments_admin_select on storage.objects
for select to authenticated
using (
  bucket_id = 'chat-attachments'
  and exists (select 1 from public.profiles p where p.user_id = auth.uid() and p.is_admin = true)
);


drop policy if exists chat_attachments_client_select on storage.objects;
create policy chat_attachments_client_select on storage.objects
for select to authenticated
using (
  bucket_id = 'chat-attachments'
  and exists (
    select 1 from public.tickets t
    where t.id::text = (storage.foldername(name))[1]
      and t.client_id = auth.uid()
  )
);
