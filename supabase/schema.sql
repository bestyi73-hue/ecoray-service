-- ECORAY Service 로그인/권한 스키마
-- Supabase 대시보드 > SQL Editor에서 전체를 실행하세요.
-- 전제: Auth에서 회원가입(sign-up)을 끄고, 계정은 어드민이 대시보드에서 생성합니다.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  display_name text,
  role text not null default 'user' check (role in ('admin', 'user')),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- materials
create table if not exists public.materials (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  category text not null check (category in ('manual', 'service', 'software', 'troubleshooting')),
  description text,
  revision text,
  storage_path text not null unique,  -- private 버킷 'materials' 안의 경로
  file_name text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ----------------------------------------------------------- access_requests
-- 일반 사용자는 자료 목록을 볼 수 없으므로, 신청할 자료명/종류를 적어 신청하고
-- 어드민이 승인할 때 실제 material_id를 연결합니다.
create table if not exists public.access_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  material_id uuid references public.materials (id) on delete set null,
  requested_category text not null check (requested_category in ('manual', 'service', 'software')),
  requested_title text not null,
  reason text,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'revoked')),
  reviewed_by uuid references public.profiles (id),
  reviewed_at timestamptz,
  expires_at timestamptz,  -- null이면 무기한
  created_at timestamptz not null default now(),
  check (status <> 'approved' or material_id is not null)
);

-- 같은 자료에 대한 중복 대기 신청 방지
create unique index if not exists access_requests_one_pending
  on public.access_requests (user_id, requested_category, lower(requested_title))
  where status = 'pending';

-- ------------------------------------------------------------------- helpers
create or replace function public.is_admin()
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin' and is_active
  );
$$;

create or replace function public.is_active_user()
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and is_active
  );
$$;

create or replace function public.has_material_access(p_material_id uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select public.is_admin()
    or exists (
      select 1
      from public.materials m
      where m.id = p_material_id
        and m.is_active
        and public.is_active_user()
        and (
          m.category = 'troubleshooting'
          or exists (
            select 1 from public.access_requests r
            where r.material_id = m.id
              and r.user_id = auth.uid()
              and r.status = 'approved'
              and (r.expires_at is null or r.expires_at > now())
          )
        )
    );
$$;

-- Auth 사용자 생성 시 프로필 자동 생성 (기본 역할: 일반 사용자)
create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  insert into public.profiles (id, email)
  values (new.id, new.email)
  on conflict (id) do update set email = excluded.email;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Data API 접근 권한 (실제 행 접근은 아래 RLS 정책이 제한합니다)
grant usage on schema public to authenticated;
grant select, update on public.profiles to authenticated;
grant select, insert, update, delete on public.materials to authenticated;
grant select, insert, update, delete on public.access_requests to authenticated;

-- ----------------------------------------------------------------------- RLS
alter table public.profiles enable row level security;
alter table public.materials enable row level security;
alter table public.access_requests enable row level security;

-- profiles: 본인 또는 어드민만 조회, 수정은 어드민만 (역할 자가 승격 방지)
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select to authenticated
  using (id = auth.uid() or public.is_admin());

drop policy if exists profiles_update_admin on public.profiles;
create policy profiles_update_admin on public.profiles
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- materials: 어드민 전체, 일반 사용자는 트러블슈팅 + 승인된 자료만 조회
drop policy if exists materials_select on public.materials;
create policy materials_select on public.materials
  for select to authenticated
  using (public.has_material_access(id));

drop policy if exists materials_write_admin on public.materials;
create policy materials_write_admin on public.materials
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- access_requests: 본인 신청 조회/생성, 승인·거절·회수는 어드민만
drop policy if exists requests_select on public.access_requests;
create policy requests_select on public.access_requests
  for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

drop policy if exists requests_insert_own on public.access_requests;
create policy requests_insert_own on public.access_requests
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and public.is_active_user()
    and status = 'pending'
    and material_id is null
  );

drop policy if exists requests_update_admin on public.access_requests;
create policy requests_update_admin on public.access_requests
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists requests_delete_admin on public.access_requests;
create policy requests_delete_admin on public.access_requests
  for delete to authenticated
  using (public.is_admin());

-- ------------------------------------------------------------- private storage
-- 비공개 버킷 생성 (이미 있으면 무시)
insert into storage.buckets (id, name, public)
values ('materials', 'materials', false)
on conflict (id) do update set public = false;

-- 파일 다운로드: 해당 자료에 접근 권한이 있을 때만 (서명 URL 발급 포함)
drop policy if exists materials_storage_select on storage.objects;
create policy materials_storage_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'materials'
    and exists (
      select 1 from public.materials m
      where m.storage_path = storage.objects.name
        and public.has_material_access(m.id)
    )
  );

-- 업로드/수정/삭제: 어드민만
drop policy if exists materials_storage_write_admin on storage.objects;
create policy materials_storage_write_admin on storage.objects
  for all to authenticated
  using (bucket_id = 'materials' and public.is_admin())
  with check (bucket_id = 'materials' and public.is_admin());

-- ------------------------------------------------------------------ 초기 설정
-- 1) Supabase 대시보드 Auth > Users에서 어드민 계정을 먼저 만드세요.
-- 2) 아래 이메일만 바꿔 실행하면 그 계정이 어드민이 됩니다.
-- update public.profiles set role = 'admin' where email = 'admin@example.com';
--
-- 자료 등록 예시 (파일을 private 버킷 'materials'에 먼저 업로드한 경우):
-- insert into public.materials (title, category, revision, storage_path, file_name)
-- values ('HF525 Plus User Manual', 'manual', 'Rev. 1.0',
--         'manual/HF525_Plus_User_Manual.pdf', 'HF525_Plus_User_Manual.pdf');
