-- Ticket issuance is restricted to the campaign date as well.
alter table public.movie_ticket_requests
  drop constraint if exists movie_ticket_requests_show_date_matches_event_check;
alter table public.movie_ticket_requests
  add constraint movie_ticket_requests_show_date_matches_event_check
  check (show_date is null or show_date = event_date);
