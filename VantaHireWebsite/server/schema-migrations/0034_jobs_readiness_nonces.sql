-- Replay protection for the signed jobs-readiness request, kept in Flow's own
-- database so the check no longer needs a round trip to the issuer.
-- The signature accepts a timestamp within 30 seconds either side, so a nonce
-- is usable for about a minute. Nonces are kept for 10 minutes: well beyond
-- that minute, clock differences and replicas still running an older release.
-- Every time comes from the database clock, never from the caller.
CREATE TABLE public.jobs_readiness_nonces(
 nonce text PRIMARY KEY CHECK(nonce ~ '^[a-f0-9]{48}$'),
 seen_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX jobs_readiness_nonces_seen_at ON public.jobs_readiness_nonces(seen_at);

-- True only for the call that recorded the nonce. Two simultaneous calls with
-- the same nonce meet on the primary key: the second waits for the first and
-- then inserts nothing, so exactly one of them is told true.
-- Each call also removes a bounded number of expired nonces, so the table
-- needs no separate cleanup job. Rows another call is already removing are
-- skipped rather than waited for.
CREATE FUNCTION public.flow_jobs_readiness_nonce_claim(p_nonce text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET lock_timeout='1s' SET statement_timeout='2s' AS $$
DECLARE inserted integer;
BEGIN
 IF p_nonce IS NULL OR p_nonce !~ '^[a-f0-9]{48}$' THEN
  RAISE EXCEPTION 'invalid_request' USING ERRCODE='22023';
 END IF;
 DELETE FROM public.jobs_readiness_nonces WHERE nonce IN(
  SELECT n.nonce FROM public.jobs_readiness_nonces n
  WHERE n.seen_at<clock_timestamp()-interval '10 minutes'
  ORDER BY n.seen_at LIMIT 100 FOR UPDATE SKIP LOCKED);
 INSERT INTO public.jobs_readiness_nonces(nonce,seen_at) VALUES(p_nonce,clock_timestamp())
 ON CONFLICT(nonce) DO NOTHING;
 GET DIAGNOSTICS inserted=ROW_COUNT;
 RETURN inserted=1;
END $$;

-- The application role never reads or writes the table. Its only path is the
-- function above; the runtime-role provisioner grants EXECUTE on it and nothing else.
DO $$ DECLARE role_name text;BEGIN
 REVOKE ALL ON public.jobs_readiness_nonces FROM PUBLIC;
 FOR role_name IN SELECT DISTINCT r.rolname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  CROSS JOIN LATERAL aclexplode(c.relacl) a JOIN pg_roles r ON r.oid=a.grantee
  WHERE n.nspname='public' AND c.relname='jobs_readiness_nonces' AND a.grantee<>c.relowner LOOP
  EXECUTE format('REVOKE ALL ON public.jobs_readiness_nonces FROM %I',role_name);
 END LOOP;
 ALTER TABLE public.jobs_readiness_nonces ENABLE ROW LEVEL SECURITY;
 ALTER TABLE public.jobs_readiness_nonces FORCE ROW LEVEL SECURITY;
 EXECUTE format('CREATE POLICY owner_only ON public.jobs_readiness_nonces TO %I USING(true) WITH CHECK(true)',current_user);
 REVOKE ALL ON FUNCTION public.flow_jobs_readiness_nonce_claim(text) FROM PUBLIC;
END $$;
