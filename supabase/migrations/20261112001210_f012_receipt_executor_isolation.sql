-- Protect F012 canonical receipts in the shared idempotency relation.
-- The existing F011 owner-context policy still governs all other records.
BEGIN;

CREATE POLICY f012_receipt_excludes_f011_executor ON platform.idempotency_records
AS RESTRICTIVE FOR ALL TO shifaa_f011_executor
USING (resource_type IS DISTINCT FROM 'f012-canonical-receipt')
WITH CHECK (resource_type IS DISTINCT FROM 'f012-canonical-receipt');

COMMIT;
