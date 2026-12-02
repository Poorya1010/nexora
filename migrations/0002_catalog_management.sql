-- Mixed catalog: Paglu-synced products plus owner-managed manual products.
ALTER TABLE products ADD COLUMN source TEXT NOT NULL DEFAULT 'paglu';
ALTER TABLE products ADD COLUMN display_name TEXT;
ALTER TABLE products ADD COLUMN category TEXT;
ALTER TABLE products ADD COLUMN short_description TEXT;
ALTER TABLE products ADD COLUMN description TEXT;
ALTER TABLE products ADD COLUMN specifications TEXT;
ALTER TABLE products ADD COLUMN duration TEXT;
ALTER TABLE products ADD COLUMN delivery_format TEXT;
ALTER TABLE products ADD COLUMN how_to_use TEXT;
ALTER TABLE products ADD COLUMN warranty_text TEXT;
ALTER TABLE products ADD COLUMN terms_text TEXT;
ALTER TABLE products ADD COLUMN featured INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN featured_text TEXT;
ALTER TABLE products ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 100;
ALTER TABLE products ADD COLUMN manual_price_text TEXT;
ALTER TABLE products ADD COLUMN manual_currency TEXT;
ALTER TABLE products ADD COLUMN manual_stock INTEGER;

CREATE INDEX IF NOT EXISTS idx_products_catalog
  ON products(environment, visible, source, featured, sort_order);

INSERT OR IGNORE INTO app_settings(setting_key, setting_value)
VALUES ('catalog_sources', 'both');

INSERT OR IGNORE INTO app_settings(setting_key, setting_value)
VALUES ('premium_emoji_enabled', 'false');
