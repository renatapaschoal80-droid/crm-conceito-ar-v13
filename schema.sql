-- CRM v13 schema reconstructed from the active Worker D1 sqlite_master.
-- Schema only: no customer records or credentials. _cf_KV is Cloudflare-internal and omitted.
PRAGMA foreign_keys = ON;

CREATE TABLE app_meta (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);

CREATE TABLE crm_state_chunks (
  chunk_index INTEGER PRIMARY KEY CHECK (chunk_index >= 0),
  chunk_data TEXT NOT NULL
);

CREATE TABLE crm_state_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL DEFAULT 0,
  write_token TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE customers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  alt_phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE services (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price REAL NOT NULL CHECK (price >= 0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE service_orders (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  order_number TEXT NOT NULL UNIQUE,
  service TEXT NOT NULL,
  service_date TEXT NOT NULL DEFAULT '',
  technician TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  source_status TEXT NOT NULL DEFAULT '',
  source_sector TEXT NOT NULL DEFAULT '',
  source_work_order_id TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT
);

CREATE TABLE service_summaries (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  service TEXT NOT NULL,
  service_date TEXT NOT NULL DEFAULT '',
  technician TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  source_status TEXT NOT NULL DEFAULT '',
  source_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT
);

CREATE TABLE contacts (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  service_order_id TEXT,
  type TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  sent_date TEXT NOT NULL DEFAULT '',
  return_date TEXT NOT NULL DEFAULT '',
  response TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  next_eligibility TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  service_summary_id TEXT REFERENCES service_summaries(id) ON DELETE RESTRICT,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
  FOREIGN KEY (service_order_id) REFERENCES service_orders(id) ON DELETE RESTRICT
);

CREATE TABLE contact_audit (
  id TEXT PRIMARY KEY,
  contact_id TEXT NOT NULL,
  action TEXT NOT NULL,
  at TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT NOT NULL,
  FOREIGN KEY (contact_id) REFERENCES contacts(id) ON DELETE RESTRICT
);

CREATE TABLE customer_versions (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  alt_phone TEXT NOT NULL,
  email TEXT NOT NULL,
  address TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT
);

CREATE TABLE idempotency_keys (
  key TEXT PRIMARY KEY,
  operation TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_contact_audit_contact ON contact_audit(contact_id, at);
CREATE INDEX idx_contacts_customer ON contacts(customer_id);
CREATE INDEX idx_contacts_next_eligibility ON contacts(next_eligibility);
CREATE INDEX idx_contacts_order ON contacts(service_order_id);
CREATE INDEX idx_contacts_sent_date ON contacts(sent_date);
CREATE INDEX idx_contacts_summary ON contacts(service_summary_id);
CREATE INDEX idx_customer_versions_customer ON customer_versions(customer_id, changed_at);
CREATE INDEX idx_customers_name ON customers(name);
CREATE INDEX idx_customers_phone ON customers(phone);
CREATE INDEX idx_orders_customer ON service_orders(customer_id);
CREATE INDEX idx_orders_date ON service_orders(service_date);
CREATE INDEX idx_services_name ON services(name);
CREATE INDEX idx_summaries_customer ON service_summaries(customer_id);
CREATE INDEX idx_summaries_date ON service_summaries(service_date);

CREATE TRIGGER contacts_service_link_exclusive_insert
BEFORE INSERT ON contacts
WHEN NEW.service_order_id IS NOT NULL AND NEW.service_summary_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'contact cannot reference both order and summary');
END;

CREATE TRIGGER contacts_service_link_exclusive_update
BEFORE UPDATE OF service_order_id, service_summary_id ON contacts
WHEN NEW.service_order_id IS NOT NULL AND NEW.service_summary_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'contact cannot reference both order and summary');
END;

-- A fresh database needs this technical counter; it is not customer data.
INSERT INTO app_meta (key, value) VALUES ('revision', 0);
