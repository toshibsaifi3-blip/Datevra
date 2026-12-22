-- Backward-compatible migration: persist member-requested preferred date and show time (IST)
-- separately from the admin-issued confirmed movie ticket schedule (`show_date`, `show_time`, `event_date`).
-- Existing requests and statuses are preserved without modification.

alter table public.movie_ticket_requests
  add column if not exists requested_show_date date;

alter table public.movie_ticket_requests
  add column if not exists requested_show_time time without time zone;

comment on column public.movie_ticket_requests.requested_show_date
  is 'Member-selected preferred date (IST) for the KING movie ticket request. Separate from confirmed show_date/event_date.';

comment on column public.movie_ticket_requests.requested_show_time
  is 'Member-selected preferred show time (IST) for the KING movie ticket request. Separate from confirmed show_time.';

-- Enforce required non-past IST preferred schedule on NEW inserts only.
-- Existing rows (which may have NULL values) and admin UPDATEs to legacy rows remain fully intact.
create or replace function public.validate_movie_ticket_preferred_schedule()
returns trigger
language plpgsql
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_requested_at timestamptz;
begin
  if new.requested_show_date is null or new.requested_show_time is null then
    raise exception using
      errcode = '23514',
      message = 'PREFERRED_DATE_AND_TIME_REQUIRED: Please select both a preferred date and a preferred show time (IST).';
  end if;

  v_requested_at := (new.requested_show_date + new.requested_show_time) at time zone 'Asia/Kolkata';

  -- Allow a 1-minute grace window to avoid false rejections at the current IST minute boundary.
  if v_requested_at < (now() - interval '1 minute') then
    raise exception using
      errcode = '23514',
      message = 'PREFERRED_SCHEDULE_IN_PAST_IST: Preferred date and show time cannot be in the past (IST).';
  end if;

  return new;
end;
$$;

drop trigger if exists movie_ticket_requests_validate_preferred_schedule on public.movie_ticket_requests;
create trigger movie_ticket_requests_validate_preferred_schedule
  before insert on public.movie_ticket_requests
  for each row
  execute function public.validate_movie_ticket_preferred_schedule();
