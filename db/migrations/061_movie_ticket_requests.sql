create table if not exists public.movie_ticket_requests (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
 event_slug text not null default 'king-movie-ticket', event_title text not null default 'KING',
 full_name text not null check(char_length(trim(full_name)) between 2 and 100),
 phone text not null check(phone ~ '^[0-9+() -]{8,20}$'),
 email text not null check(email ~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}$'),
 state text not null check(char_length(trim(state)) between 2 and 80),
 status text not null default 'pending' check(status in ('pending','approved','rejected','ticket_sent')),
 admin_note text, approved_at timestamptz, approved_by uuid references auth.users(id) on delete set null,
 ticket_reference text, ticket_url text, show_date date, show_time time, venue text,
 ticket_sent_at timestamptz, ticket_sent_by uuid references auth.users(id) on delete set null,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists movie_ticket_requests_created_idx on public.movie_ticket_requests(created_at desc);
create index if not exists movie_ticket_requests_status_idx on public.movie_ticket_requests(status,created_at desc);
create unique index if not exists movie_ticket_requests_one_open_per_user_event on public.movie_ticket_requests(user_id,event_slug) where status in ('pending','approved');
alter table public.movie_ticket_requests enable row level security;
revoke all on public.movie_ticket_requests from anon;
grant select,insert,update on public.movie_ticket_requests to authenticated;
drop policy if exists movie_ticket_requests_member_read on public.movie_ticket_requests;
create policy movie_ticket_requests_member_read on public.movie_ticket_requests for select to authenticated using(user_id=(select auth.uid()) or (select public.is_admin()));
drop policy if exists movie_ticket_requests_member_insert on public.movie_ticket_requests;
create policy movie_ticket_requests_member_insert on public.movie_ticket_requests for insert to authenticated with check(user_id=(select auth.uid()) and status='pending' and approved_at is null and approved_by is null and ticket_reference is null and ticket_url is null and ticket_sent_at is null and ticket_sent_by is null);
drop policy if exists movie_ticket_requests_admin_update on public.movie_ticket_requests;
create policy movie_ticket_requests_admin_update on public.movie_ticket_requests for update to authenticated using((select public.is_admin())) with check((select public.is_admin()));
create or replace function public.touch_movie_ticket_request_updated_at() returns trigger language plpgsql set search_path='' as $$ begin new.updated_at:=now(); return new; end; $$;
drop trigger if exists movie_ticket_requests_touch_updated_at on public.movie_ticket_requests;
create trigger movie_ticket_requests_touch_updated_at before update on public.movie_ticket_requests for each row execute function public.touch_movie_ticket_request_updated_at();