-- T035 records the immutable request payload digest used by normal review
-- reliance. Existing historical rows keep their original bytes. A request
-- without a recorded digest cannot produce a T035 decision.
BEGIN;

ALTER TABLE clinical.override_requests
  ADD COLUMN request_payload_digest bytea
  CHECK (request_payload_digest IS NULL OR octet_length(request_payload_digest) = 32);

CREATE FUNCTION clinical.f012_require_normal_request_digest_v1() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $fn$
BEGIN
  IF session_user = 'shifaa_api' AND NEW.pathway = 'normal' AND NEW.request_payload_digest IS NULL THEN
    RAISE EXCEPTION 'A normal review requires the immutable payload digest' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION clinical.f012_require_normal_request_digest_v1()
  FROM PUBLIC, anon, authenticated, service_role, shifaa_api, shifaa_worker;
CREATE TRIGGER f012_review_normal_payload_digest BEFORE INSERT ON clinical.override_requests
  FOR EACH ROW EXECUTE FUNCTION clinical.f012_require_normal_request_digest_v1();

COMMIT;
