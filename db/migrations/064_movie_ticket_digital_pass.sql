-- Migration 064: Digital E-Ticket fields, opaque QR token issuance, and admin validation RPCs
-- Additive on top of migrations 061, 062, and 063. Does not alter or drop existing records.

alter table public.movie_ticket_requests
  add column if not exists seat_count integer not null default 1
    check (seat_count between 1 and 10),
  add column if not exists ticket_qr_token text,
  add column if not exists ticket_validated_at timestamptz,
  add column if not exists ticket_validated_by uuid references auth.users(id) on delete set null;

create unique index if not exists movie_ticket_requests_qr_token_uidx
  on public.movie_ticket_requests(ticket_qr_token)
  where ticket_qr_token is not null;

-- Generates an opaque, PII-free, high-entropy ticket verification token (DTVT-<32 HEX>)
create or replace function public.generate_movie_ticket_qr_token()
returns text
language sql
volatile
set search_path = ''
as $$
  select 'DTVT-' || upper(replace(gen_random_uuid()::text, '-', ''));
$$;

revoke all on function public.generate_movie_ticket_qr_token() from public, anon, authenticated;

-- Server-side trigger: guarantees issued tickets get exactly one immutable QR token
create or replace function public.ensure_movie_ticket_qr_token()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.ticket_qr_token := null;
    new.ticket_validated_at := null;
    new.ticket_validated_by := null;
    return new;
  end if;

  -- Preserve existing QR token immutably (never rotate/duplicate on refresh or re-save)
  if old.ticket_qr_token is not null then
    new.ticket_qr_token := old.ticket_qr_token;
  elsif new.status = 'ticket_sent' then
    new.ticket_qr_token := public.generate_movie_ticket_qr_token();
  end if;

  return new;
end;
$$;

drop trigger if exists movie_ticket_requests_ensure_qr_token on public.movie_ticket_requests;
create trigger movie_ticket_requests_ensure_qr_token
  before insert or update on public.movie_ticket_requests
  for each row execute function public.ensure_movie_ticket_qr_token();

-- Backfill any pre-existing issued tickets that predate Migration 064
update public.movie_ticket_requests
set ticket_qr_token = public.generate_movie_ticket_qr_token()
where status = 'ticket_sent'
  and ticket_qr_token is null;

-- Tighten member INSERT policy so clients cannot forge seats, QR tokens, or check-in timestamps
drop policy if exists movie_ticket_requests_member_insert on public.movie_ticket_requests;
create policy movie_ticket_requests_member_insert
  on public.movie_ticket_requests
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and status = 'pending'
    and seat_count = 1
    and approved_at is null
    and approved_by is null
    and ticket_reference is null
    and ticket_url is null
    and ticket_qr_token is null
    and ticket_validated_at is null
    and ticket_validated_by is null
    and ticket_sent_at is null
    and ticket_sent_by is null
  );

-- Admin-only read-only QR token verification RPC
create or replace function public.admin_validate_movie_ticket(p_qr_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text := upper(btrim(coalesce(p_qr_token, '')));
  v_row public.movie_ticket_requests%rowtype;
begin
  if not coalesce((select public.is_admin()), false) then
    raise exception 'PERMISSION_DENIED: Admin access required.' using errcode = '42501';
  end if;

  if v_token like 'DATEVRA-TICKET:%' then
    v_token := substring(v_token from 16);
  end if;

  if v_token !~ '^DTVT-[A-F0-9]{32}$' then
    return jsonb_build_object(
      'valid', false,
      'status', 'invalid_token',
      'message', 'QR code does not match a valid Datevra ticket token format.'
    );
  end if;

  select *
  into v_row
  from public.movie_ticket_requests
  where ticket_qr_token = v_token
    and status = 'ticket_sent'
  limit 1;

  if not found then
    return jsonb_build_object(
      'valid', false,
      'status', 'not_found',
      'message', 'No issued KING movie ticket matches this QR token.'
    );
  end if;

  return jsonb_build_object(
    'valid', true,
    'status', case when v_row.ticket_validated_at is not null then 'already_checked_in' else 'valid' end,
    'message', case
      when v_row.ticket_validated_at is not null then 'Valid ticket — already checked in.'
      else 'Valid issued Datevra KING movie ticket.'
    end,
    'id', v_row.id,
    'event_title', v_row.event_title,
    'full_name', v_row.full_name,
    'seat_count', v_row.seat_count,
    'show_date', v_row.show_date,
    'show_time', v_row.show_time,
    'venue', v_row.venue,
    'ticket_reference', v_row.ticket_reference,
    'ticket_sent_at', v_row.ticket_sent_at,
    'ticket_validated_at', v_row.ticket_validated_at
  );
end;
$$;

-- Admin-only atomic check-in RPC (marks ticket validated exactly once)
create or replace function public.admin_check_in_movie_ticket(p_qr_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text := upper(btrim(coalesce(p_qr_token, '')));
  v_row public.movie_ticket_requests%rowtype;
begin
  if not coalesce((select public.is_admin()), false) then
    raise exception 'PERMISSION_DENIED: Admin access required.' using errcode = '42501';
  end if;

  if v_token like 'DATEVRA-TICKET:%' then
    v_token := substring(v_token from 16);
  end if;

  if v_token !~ '^DTVT-[A-F0-9]{32}$' then
    return jsonb_build_object(
      'checked_in', false,
      'status', 'invalid_token',
      'message', 'QR code does not match a valid Datevra ticket token format.'
    );
  end if;

  update public.movie_ticket_requests
  set ticket_validated_at = now(),
      ticket_validated_by = auth.uid()
  where ticket_qr_token = v_token
    and status = 'ticket_sent'
    and ticket_validated_at is null
  returning * into v_row;

  if found then
    return jsonb_build_object(
      'checked_in', true,
      'status', 'checked_in',
      'message', 'Ticket validated and checked in successfully.',
      'id', v_row.id,
      'event_title', v_row.event_title,
      'full_name', v_row.full_name,
      'seat_count', v_row.seat_count,
      'show_date', v_row.show_date,
      'show_time', v_row.show_time,
      'venue', v_row.venue,
      'ticket_reference', v_row.ticket_reference,
      'ticket_validated_at', v_row.ticket_validated_at
    );
  end if;

  select *
  into v_row
  from public.movie_ticket_requests
  where ticket_qr_token = v_token
    and status = 'ticket_sent'
  limit 1;

  if found and v_row.ticket_validated_at is not null then
    return jsonb_build_object(
      'checked_in', false,
      'status', 'already_checked_in',
      'message', 'Ticket was already checked in.',
      'id', v_row.id,
      'ticket_reference', v_row.ticket_reference,
      'ticket_validated_at', v_row.ticket_validated_at
    );
  end if;

  return jsonb_build_object(
    'checked_in', false,
    'status', 'not_found',
    'message', 'No issued KING movie ticket matches this QR token.'
  );
end;
$$;

revoke all on function public.admin_validate_movie_ticket(text) from public, anon;
grant execute on function public.admin_validate_movie_ticket(text) to authenticated;

revoke all on function public.admin_check_in_movie_ticket(text) from public, anon;
grant execute on function public.admin_check_in_movie_ticket(text) to authenticated;
