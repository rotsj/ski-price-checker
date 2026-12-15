-- Additive migration for Discovery & Verification Redesign
-- Preserves all existing products, scrape_runs, offers, and price_history rows.

-- 1. Structured product specification on watchlist products
ALTER TABLE products ADD COLUMN spec_json TEXT;

-- 2. Granular run outcome ('running' | 'completed' | 'partial_failure' | 'failed') and structured diagnostics
ALTER TABLE scrape_runs ADD COLUMN run_outcome TEXT;
ALTER TABLE scrape_runs ADD COLUMN diagnostics_json TEXT;

-- 3. Additional pricing metadata on price_history (keeps best_total_sek intact for historical continuity)
ALTER TABLE price_history ADD COLUMN best_price_sek REAL;
ALTER TABLE price_history ADD COLUMN shipping_status TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE price_history ADD COLUMN confirmed_total_sek REAL;
ALTER TABLE price_history ADD COLUMN variant_label TEXT;

-- 4. Full offer evaluation records per run supporting nullable prices/shipping and explicit verification statuses
CREATE TABLE IF NOT EXISTS offer_evaluations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES scrape_runs(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  offer_key TEXT NOT NULL,
  verification_status TEXT NOT NULL CHECK (
    verification_status IN (
      'verified_available',
      'verified_unavailable',
      'confirmed_mismatch',
      'unverified',
      'verification_failed',
      'stale'
    )
  ),
  store_name TEXT NOT NULL,
  store_country TEXT NOT NULL DEFAULT 'SE',
  source TEXT NOT NULL,
  product_title TEXT NOT NULL,
  variant_label TEXT NOT NULL DEFAULT '',
  variant_sku TEXT,
  matched_attributes_json TEXT,
  matched_size TEXT NOT NULL DEFAULT '',
  price_original REAL,
  currency TEXT,
  price_sek REAL,
  shipping_status TEXT NOT NULL DEFAULT 'unknown' CHECK (
    shipping_status IN ('free', 'confirmed', 'unknown')
  ),
  shipping_sek REAL,
  confirmed_total_sek REAL,
  delivery_eligible TEXT NOT NULL DEFAULT 'unknown' CHECK (
    delivery_eligible IN ('yes', 'no', 'unknown')
  ),
  availability TEXT NOT NULL DEFAULT 'unknown' CHECK (
    availability IN ('in_stock', 'out_of_stock', 'unknown')
  ),
  in_stock INTEGER NOT NULL DEFAULT 0,
  preference_score REAL NOT NULL DEFAULT 0,
  url TEXT NOT NULL,
  canonical_url TEXT NOT NULL,
  provenance_json TEXT,
  extraction_mechanisms_json TEXT,
  reasons_json TEXT,
  error_message TEXT,
  verified_at TEXT,
  stale_reason TEXT,
  checked_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_eval_product_run ON offer_evaluations(product_id, run_id);
CREATE INDEX IF NOT EXISTS idx_eval_product_status ON offer_evaluations(product_id, verification_status, run_id DESC);
CREATE INDEX IF NOT EXISTS idx_eval_product_key ON offer_evaluations(product_id, offer_key);
