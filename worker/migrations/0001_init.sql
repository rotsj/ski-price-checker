-- Watchlist products
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  brand TEXT NOT NULL,
  model_keywords TEXT NOT NULL,
  sizes_json TEXT NOT NULL, -- JSON array of strings, e.g. ["M", "L"]
  negative_keywords TEXT NOT NULL DEFAULT '',
  target_price_sek REAL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Scrape execution runs (every 4h cron or manual Check Now)
CREATE TABLE IF NOT EXISTS scrape_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger_source TEXT NOT NULL CHECK (trigger_source IN ('cron', 'manual')),
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT,
  summary_text TEXT,
  error_message TEXT
);

-- Individual store offers captured per run
CREATE TABLE IF NOT EXISTS offers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES scrape_runs(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  store_name TEXT NOT NULL,
  store_country TEXT NOT NULL DEFAULT 'SE',
  source TEXT NOT NULL,
  product_title TEXT NOT NULL,
  matched_size TEXT NOT NULL,
  price_original REAL NOT NULL,
  currency TEXT NOT NULL,
  shipping_sek REAL NOT NULL DEFAULT 0,
  total_sek REAL NOT NULL,
  in_stock INTEGER NOT NULL DEFAULT 1,
  url TEXT NOT NULL,
  checked_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Best price snapshot per product per run for fast history charts/tables
CREATE TABLE IF NOT EXISTS price_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  run_id INTEGER NOT NULL REFERENCES scrape_runs(id) ON DELETE CASCADE,
  best_total_sek REAL NOT NULL,
  best_store TEXT NOT NULL,
  best_url TEXT NOT NULL,
  matched_size TEXT NOT NULL,
  recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_offers_product_run ON offers(product_id, run_id);
CREATE INDEX IF NOT EXISTS idx_history_product_time ON price_history(product_id, recorded_at DESC);
