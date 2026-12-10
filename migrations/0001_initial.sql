CREATE TABLE IF NOT EXISTS customers (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT, phone TEXT, segment TEXT DEFAULT 'New',
 source TEXT DEFAULT 'Manual', notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name);
CREATE INDEX IF NOT EXISTS idx_customers_email ON customers(email);
CREATE TABLE IF NOT EXISTS conversations (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, channel TEXT NOT NULL DEFAULT 'Manual',
 customer_id TEXT, status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 FOREIGN KEY(customer_id) REFERENCES customers(id)
);
CREATE TABLE IF NOT EXISTS messages (
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, direction TEXT NOT NULL,
 body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', created_at TEXT NOT NULL,
 FOREIGN KEY(conversation_id) REFERENCES conversations(id)
);
CREATE TABLE IF NOT EXISTS agent_tasks (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT, agent TEXT NOT NULL,
 priority TEXT DEFAULT 'normal', status TEXT DEFAULT 'queued', result TEXT,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS approvals (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, action_type TEXT NOT NULL, payload TEXT,
 conversation_id TEXT, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, decided_at TEXT
);
CREATE TABLE IF NOT EXISTS knowledge (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, category TEXT DEFAULT 'General',
 body TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS campaigns (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, channel TEXT NOT NULL,
 goal TEXT, status TEXT DEFAULT 'draft', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS activity (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, detail TEXT, created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_handoffs (
 id TEXT PRIMARY KEY, parent_task_id TEXT NOT NULL, child_task_id TEXT NOT NULL,
 from_agent TEXT NOT NULL, to_agent TEXT NOT NULL, note TEXT, created_at TEXT NOT NULL,
 FOREIGN KEY(parent_task_id) REFERENCES agent_tasks(id),
 FOREIGN KEY(child_task_id) REFERENCES agent_tasks(id)
);
