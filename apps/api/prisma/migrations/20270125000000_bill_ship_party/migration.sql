-- Whose address a quote, order or invoice is billed and shipped to: the account (default) or the end customer.
-- The address itself is still copied onto the document; this says whose name goes with it.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['Quote', 'SalesOrder', 'Invoice'] LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN "billTo" TEXT NOT NULL DEFAULT ''Account''', t);
    EXECUTE format('ALTER TABLE %I ADD COLUMN "shipTo" TEXT NOT NULL DEFAULT ''Account''', t);
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ("billTo" IN (''Account'', ''End customer'') AND "shipTo" IN (''Account'', ''End customer''))', t, t || '_party_check');
  END LOOP;
END $$;
