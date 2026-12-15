BEGIN;

-- The API runtime has no general DELETE grant. These SECURITY DEFINER functions provide only
-- the two DLP cleanup operations needed by the enrollment flow, bounded by tenant and state.
CREATE FUNCTION public.dlp_cleanup_expired_enrollment_tokens(p_tenant_id TEXT)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  deleted_count INTEGER;
BEGIN
  DELETE FROM public.dlp_endpoints
   WHERE tenant_id = p_tenant_id
     AND enrolled_at IS NULL
     AND enrollment_expires_at <= clock_timestamp();
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.dlp_cleanup_expired_enrollment_tokens(TEXT) FROM PUBLIC;

CREATE FUNCTION public.dlp_cancel_enrollment_token(p_tenant_id TEXT, p_id TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  deleted_count INTEGER;
BEGIN
  DELETE FROM public.dlp_endpoints
   WHERE tenant_id = p_tenant_id
     AND id = p_id
     AND enrolled_at IS NULL;
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.dlp_cancel_enrollment_token(TEXT, TEXT) FROM PUBLIC;

-- Same guard as the other migrations: the roles are created by the deployment, not by Prisma.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qapaq_migrator') THEN
    ALTER FUNCTION public.dlp_cleanup_expired_enrollment_tokens(TEXT) OWNER TO qapaq_migrator;
    ALTER FUNCTION public.dlp_cancel_enrollment_token(TEXT, TEXT) OWNER TO qapaq_migrator;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qapaq_soc_runtime') THEN
    GRANT EXECUTE ON FUNCTION public.dlp_cleanup_expired_enrollment_tokens(TEXT) TO qapaq_soc_runtime;
    GRANT EXECUTE ON FUNCTION public.dlp_cancel_enrollment_token(TEXT, TEXT) TO qapaq_soc_runtime;
  END IF;
END
$$;

COMMIT;
