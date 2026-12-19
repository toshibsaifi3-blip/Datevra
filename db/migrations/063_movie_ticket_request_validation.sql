alter table public.movie_ticket_requests drop constraint if exists movie_ticket_requests_email_check;
alter table public.movie_ticket_requests add constraint movie_ticket_requests_email_check
 check (position('@' in email) > 1 and position('.' in split_part(email,'@',2)) > 1 and email !~ '[[:space:]]');
alter table public.movie_ticket_requests add constraint movie_ticket_requests_event_slug_check
 check (event_slug = 'king-movie-ticket');
alter table public.movie_ticket_requests add constraint movie_ticket_requests_event_title_check
 check (event_title = 'KING');