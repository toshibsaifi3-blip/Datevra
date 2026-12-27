-- Distinct daily Discover cards. Reuse the existing per-account IST counter.
-- Keep at most five per-day, per-viewer fingerprints, never the target's raw ID.
ALTER TABLE public.daily_action_limits
  ADD COLUMN IF NOT EXISTS view_tokens bytea[] NOT NULL DEFAULT '{}'::bytea[];

CREATE OR REPLACE FUNCTION public._consume_daily_action(p_user_id uuid, p_action text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_day date := public._ist_today();
  v_updated integer;
BEGIN
  IF p_action NOT IN ('like', 'interest') THEN
    RAISE EXCEPTION 'Unknown daily action: %', p_action USING ERRCODE = 'P0001';
  END IF;

  -- Paid members: unlimited, never counted.
  IF public._has_active_membership(p_user_id) THEN
    RETURN true;
  END IF;

  -- Atomic upsert: insert the day row, or increment only while under the action limit.
  -- Concurrent callers serialize on the row lock; the WHERE is re-evaluated
  -- after the lock is acquired, so the counter cannot exceed its cap.
  INSERT INTO public.daily_action_limits (user_id, action, day, used_count, updated_at)
  VALUES (p_user_id, p_action, v_day, 1, now())
  ON CONFLICT (user_id, action, day)
  DO UPDATE SET
    used_count = public.daily_action_limits.used_count + 1,
    updated_at = now()
  WHERE public.daily_action_limits.used_count < CASE WHEN p_action = 'interest' THEN 5 ELSE 20 END;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated = 1;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_daily_usage()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_uid uuid:=auth.uid(); v_is_paid boolean; v_win record;
  v_tracked integer; v_actual integer; v_likes_used integer:=0; v_interests_used integer:=0;
  v_today_ist date:=(now() AT TIME ZONE 'Asia/Kolkata')::date;
  v_next_ist_midnight timestamptz:=(((now() AT TIME ZONE 'Asia/Kolkata')::date+1)::timestamp AT TIME ZONE 'Asia/Kolkata');
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE='P0001'; END IF;
  v_is_paid:=public._has_active_membership(v_uid);
  SELECT * INTO v_win FROM public._like_quota_window(v_uid);
  SELECT likes_count INTO v_tracked FROM public.like_quota_usage WHERE user_id=v_uid AND period_index=v_win.period_index;
  SELECT COUNT(*)::integer INTO v_actual FROM public.likes l
    WHERE l.from_user_id=v_uid AND l.created_at>=v_win.window_start AND l.created_at<v_win.window_end;
  v_likes_used:=GREATEST(COALESCE(v_tracked,0),COALESCE(v_actual,0));
  IF to_regclass('public.daily_action_limits') IS NOT NULL THEN
    SELECT COALESCE(dl.used_count,0) INTO v_interests_used FROM public.daily_action_limits dl
      WHERE dl.user_id=v_uid AND dl.action='interest' AND dl.day=v_today_ist;
  END IF;
  RETURN jsonb_build_object(
    'likes_used',v_likes_used,
    'likes_remaining',CASE WHEN v_is_paid THEN 999999 ELSE GREATEST(0,v_win.like_limit-v_likes_used) END,
    'like_limit',v_win.like_limit,'is_first_24h',v_win.is_first_24h,'likes_resets_at',v_win.window_end,
    'interests_used',COALESCE(v_interests_used,0),'interest_limit',5,'interests_resets_at',v_next_ist_midnight,
    'is_paid',v_is_paid
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_profile_interest(p_viewed_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_viewer uuid := auth.uid();
  v_allowed boolean;
  v_used integer;
  v_paid boolean;
  v_today date := public._ist_today();
  v_token bytea;
BEGIN
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = 'P0001';
  END IF;
  IF p_viewed_user_id IS NULL OR p_viewed_user_id = v_viewer THEN
    RAISE EXCEPTION 'Invalid profile' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_viewed_user_id) THEN
    RAISE EXCEPTION 'Profile not found' USING ERRCODE = 'P0001';
  END IF;

  v_paid := public._has_active_membership(v_viewer);
  IF v_paid THEN
    v_allowed := true;
  ELSE
    v_token := pg_catalog.sha256(pg_catalog.uuid_send(v_viewer) ||
      pg_catalog.date_send(v_today) || pg_catalog.uuid_send(p_viewed_user_id));

    -- The unique daily row serializes simultaneous devices. A repeat is free,
    -- including a second look at the last card after all five slots are full.
    INSERT INTO public.daily_action_limits AS dl
      (user_id, action, day, used_count, updated_at, view_tokens)
    VALUES (v_viewer, 'interest', v_today, 1, now(), ARRAY[v_token])
    ON CONFLICT (user_id, action, day) DO UPDATE
       SET used_count = dl.used_count + 1,
           updated_at = now(),
           view_tokens = array_append(dl.view_tokens, v_token)
     WHERE dl.used_count < 5 AND NOT (v_token = ANY(dl.view_tokens));
  END IF;

  SELECT used_count, v_paid OR v_token = ANY(view_tokens)
    INTO v_used, v_allowed
  FROM public.daily_action_limits
  WHERE user_id = v_viewer AND action = 'interest' AND day = v_today;
  v_allowed := COALESCE(v_allowed, v_paid);

  RETURN jsonb_build_object(
    'allowed', v_allowed,
    'used', COALESCE(v_used, 0),
    'limit', 5,
    'is_paid', v_paid,
    'resets_at', (v_today + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'
  );
END;
$function$;

