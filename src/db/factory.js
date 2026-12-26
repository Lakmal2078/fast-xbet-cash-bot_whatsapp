const fs = require('fs');
const path = require('path');

function _openSqlite(filePath, isMemory) {
  try {
    const BetterSqlite3 = require('better-sqlite3');
    const db = new BetterSqlite3(filePath);
    if (!isMemory) db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    return {
      prepare: (sql) => db.prepare(sql),
      exec: (sql) => db.exec(sql),
      transaction: (fn) => db.transaction(fn)(),
      close: () => db.close()
    };
  } catch {
    // Fallback to Node's built-in node:sqlite (Node 22.5+ / 24+) when native
    // better-sqlite3 binary is unavailable (e.g. --ignore-scripts or Termux).
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(filePath);
    if (!isMemory) db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA foreign_keys = ON');
    return {
      prepare: (sql) => db.prepare(sql),
      exec: (sql) => db.exec(sql),
      transaction(fn) {
        db.exec('BEGIN');
        try {
          const res = fn();
          db.exec('COMMIT');
          return res;
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
      },
      close: () => db.close()
    };
  }
}

const _SAFE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

const noopLogger = {
  info() {},
  warn() {},
  error() {},
  debug() {}
};

function createDatabase(filePath, { logger = noopLogger } = {}) {
  const isMemory = filePath === ':memory:';
  if (!isMemory) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  }

  const db = _openSqlite(filePath, isMemory);

  let lastCleanup = 0;

  function get(sql, params = []) {
    return db.prepare(sql).get(...params);
  }

  function all(sql, params = []) {
    return db.prepare(sql).all(...params);
  }

  function run(sql, params = []) {
    return db.prepare(sql).run(...params);
  }

  function transaction(fn) {
    return db.transaction(fn);
  }

  function ensureColumn(table, column, definition) {
    if (!_SAFE_IDENTIFIER.test(table) || !_SAFE_IDENTIFIER.test(column)) {
      logger.error({ table, column }, 'ensureColumn: unsafe identifier — skipped');
      return;
    }
    try {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
      if (!cols.includes(column)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
        logger.info({ table, column }, 'Added missing column');
      }
    } catch (e) {
      logger.warn({ err: e.message, table, column }, 'ensureColumn failed');
    }
  }

  function migrate() {
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        jid TEXT PRIMARY KEY,
        privacy_pref TEXT NOT NULL DEFAULT 'standard',
        lang TEXT NOT NULL DEFAULT 'si',
        last_welcome_at INTEGER,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS bank_accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sort_key INTEGER UNIQUE NOT NULL,
        bank_name TEXT NOT NULL,
        account_holder TEXT NOT NULL,
        account_number TEXT NOT NULL,
        display_number TEXT NOT NULL,
        branch TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS deposits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_jid TEXT NOT NULL,
        player_id TEXT,
        bank_name TEXT,
        amount REAL,
        amount_text TEXT,
        detected_date_time TEXT,
        reference TEXT,
        sender TEXT,
        receiver TEXT,
        image_hash TEXT UNIQUE,
        ai_result TEXT,
        status TEXT NOT NULL DEFAULT 'AI_REVIEW',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS withdrawals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_jid TEXT NOT NULL,
        player_id TEXT NOT NULL,
        amount REAL NOT NULL,
        amount_text TEXT NOT NULL,
        bank_name TEXT NOT NULL,
        account_number TEXT NOT NULL,
        account_holder TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS admin_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        admin_jid TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT,
        details TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS conversation_states (
        jid TEXT PRIMARY KEY,
        step TEXT NOT NULL,
        payload TEXT NOT NULL DEFAULT '{}',
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chat_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        jid TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_deposits_status ON deposits(status);
      CREATE INDEX IF NOT EXISTS idx_withdrawals_status ON withdrawals(status);
      CREATE INDEX IF NOT EXISTS idx_chat_history_jid ON chat_history(jid, created_at);
    `);

    ensureColumn('deposits', 'reference', 'TEXT');
    ensureColumn('deposits', 'sender', 'TEXT');
    ensureColumn('deposits', 'receiver', 'TEXT');
    ensureColumn('deposits', 'rejection_reason', 'TEXT');
    ensureColumn('deposits', 'is_deleted', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn('users', 'last_welcome_at', 'INTEGER');
    ensureColumn('users', 'lang', "TEXT NOT NULL DEFAULT 'si'");
    ensureColumn('users', 'saved_bank', 'TEXT');
    ensureColumn('withdrawals', 'rejection_reason', 'TEXT');
    ensureColumn('withdrawals', 'payout_reference', 'TEXT');
    ensureColumn('withdrawals', 'paid_at', 'DATETIME');
    ensureColumn('withdrawals', 'processed_by', 'TEXT');
  }

  function seedBanks() {
    try {
      const row = get('SELECT COUNT(*) AS count FROM bank_accounts');
      if (row.count > 0) return;
      const banks = [
        [1, 'Bank of Ceylon (BOC)', 'Vgs Lakmal', '95645895', '956 45 895', 'Walasmulla'],
        [2, "People's Bank", 'Vgs Lakmal', '120200380030196', '1202-0038-0030196', 'Main Branch'],
        [3, 'Sampath Bank', 'Nks Oshadhi', '105456146706', '1054-5614-6706', 'Main Branch'],
        [4, 'LOLC Finance', 'Vgs Lakmal', '01210012722', '012 100 12722', 'Main Branch'],
        [5, 'iPay', 'Vgs Lakmal', '0740452530', '074 045 2530', 'Mobile Wallet']
      ];
      const insert = db.prepare(
        `INSERT OR IGNORE INTO bank_accounts
         (sort_key, bank_name, account_holder, account_number, display_number, branch, is_active)
         VALUES (?, ?, ?, ?, ?, ?, 1)`
      );
      transaction(() => {
        for (const it of banks) insert.run(...it);
      });
      logger.info('Bank accounts seeded');
    } catch (e) {
      logger.error({ err: e.message }, 'seedBanks failed — continuing without seed data');
    }
  }

  function initDatabase() {
    migrate();
    seedBanks();
    logger.info('Database initialized');
  }

  function cleanExpiredStates() {
    const now = Date.now();
    if (now - lastCleanup < CLEANUP_INTERVAL_MS) return;
    lastCleanup = now;
    run('DELETE FROM conversation_states WHERE expires_at < ?', [now]);
  }

  function getState(jid) {
    cleanExpiredStates();
    const row = get(
      'SELECT * FROM conversation_states WHERE jid = ? AND expires_at >= ?',
      [jid, Date.now()]
    );
    if (!row) return null;
    let payload = {};
    try {
      payload = JSON.parse(row.payload || '{}');
    } catch {
      payload = {};
    }
    return { step: row.step, expires: row.expires_at, ...payload };
  }

  function setState(jid, state) {
    const { step, expires, ...payload } = state;
    run(
      `INSERT INTO conversation_states (jid, step, payload, expires_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(jid) DO UPDATE SET step=excluded.step, payload=excluded.payload, expires_at=excluded.expires_at`,
      [jid, step, JSON.stringify(payload), expires]
    );
  }

  function deleteState(jid) {
    run('DELETE FROM conversation_states WHERE jid = ?', [jid]);
  }

  function addChatHistory(jid, role, content) {
    run(
      'INSERT INTO chat_history (jid, role, content, created_at) VALUES (?, ?, ?, ?)',
      [jid, role, content, Date.now()]
    );
    run(
      `DELETE FROM chat_history
       WHERE jid = ?
         AND id NOT IN (
           SELECT id FROM chat_history WHERE jid = ? ORDER BY created_at DESC LIMIT 20
         )`,
      [jid, jid]
    );
  }

  function getChatHistory(jid, limit = 6) {
    const rows = all(
      'SELECT role, content FROM chat_history WHERE jid = ? ORDER BY created_at DESC LIMIT ?',
      [jid, limit]
    );
    return rows.reverse().map((r) => ({ role: r.role, content: r.content }));
  }

  function clearChatHistory(jid) {
    run('DELETE FROM chat_history WHERE jid = ?', [jid]);
  }

  function closeDatabase() {
    db.close();
  }

  return {
    get,
    all,
    run,
    transaction,
    initDatabase,
    getState,
    setState,
    deleteState,
    addChatHistory,
    getChatHistory,
    clearChatHistory,
    closeDatabase
  };
}

module.exports = { createDatabase };
