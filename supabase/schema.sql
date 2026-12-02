-- 가사 찾기: 로그인 사용자 데이터 (Supabase → SQL Editor에서 한 번 실행)
-- 각 사용자는 자기 행만 읽고 쓸 수 있음 (Row Level Security)
-- 가사 원문은 저장하지 않음: 즐겨찾기·최근 검색·곡별 "내 번역" 초안만

create table if not exists public.user_data (
  user_id    uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  favs       jsonb not null default '[]'::jsonb check (octet_length(favs::text) < 200000),
  history    jsonb not null default '[]'::jsonb check (octet_length(history::text) < 50000),
  updated_at timestamptz not null default now()
);

create table if not exists public.notes (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  song_key   text not null check (char_length(song_key) between 1 and 300),
  draft      jsonb not null default '[]'::jsonb check (octet_length(draft::text) < 100000),
  updated_at timestamptz not null default now(),
  primary key (user_id, song_key)
);

alter table public.user_data enable row level security;
alter table public.notes     enable row level security;

drop policy if exists "own user_data" on public.user_data;
create policy "own user_data" on public.user_data
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "own notes" on public.notes;
create policy "own notes" on public.notes
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- 로그인 안 한 방문자(anon)는 아무것도 못 함
revoke all on public.user_data, public.notes from anon;
grant select, insert, update, delete on public.user_data, public.notes to authenticated;

-- 「계정 삭제」: 본인 계정과 데이터를 지움 (위 테이블은 on delete cascade로 같이 지워짐)
create or replace function public.delete_my_account()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from auth.users where id = (select auth.uid());
$$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- ---------------------------------------------------------------
-- API 키 (본인이 「계정에도 저장」을 켠 경우만). 본인만 읽고 쓸 수 있음.
-- 다른 데이터와 따로 두어서, 키가 필요할 때만 읽음.
create table if not exists public.user_keys (
  user_id    uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  deepl      text check (char_length(deepl) <= 200),
  anthropic  text check (char_length(anthropic) <= 300),
  updated_at timestamptz not null default now()
);
alter table public.user_keys enable row level security;
drop policy if exists "own user_keys" on public.user_keys;
create policy "own user_keys" on public.user_keys
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
revoke all on public.user_keys from anon;
grant select, insert, update, delete on public.user_keys to authenticated;

-- ---------------------------------------------------------------
-- 곡별 「노래 분위기」 카드 (Claude가 만든 것을 다른 기기에서도 다시 만들지 않게)
alter table public.notes add column if not exists mood jsonb
  check (mood is null or octet_length(mood::text) < 20000);
