-- The free movie ticket offer has ended. Keep the request history and
-- existing read permissions intact, including for previously approved records.
REVOKE INSERT ON TABLE public.movie_ticket_requests FROM authenticated, anon;
DO $check$
BEGIN
  IF has_any_column_privilege('authenticated', 'public.movie_ticket_requests', 'INSERT')
     OR has_any_column_privilege('anon', 'public.movie_ticket_requests', 'INSERT') THEN
    RAISE EXCEPTION 'Movie ticket submissions are still enabled';
  END IF;
END;
$check$;
