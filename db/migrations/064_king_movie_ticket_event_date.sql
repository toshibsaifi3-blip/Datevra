-- Restrict the KING complimentary ticket campaign to 2 January 2027.
alter table public.movie_ticket_requests
  add column if not exists event_date date not null default date '2027-01-02';

update public.movie_ticket_requests
set event_date = date '2027-01-02',
    event_title = 'KING · 2 January 2027',
    event_slug = 'king-movie-ticket-2027-01-02'
where event_slug in ('king-movie-ticket', 'king-movie-ticket-2027-01-02');

alter table public.movie_ticket_requests
  drop constraint if exists movie_ticket_requests_event_date_check;
alter table public.movie_ticket_requests
  add constraint movie_ticket_requests_event_date_check
  check (event_date = date '2027-01-02');
