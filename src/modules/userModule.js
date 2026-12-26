const WELCOME_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const PRIVACY_DELETE_WINDOW_MS = 2 * 60 * 1000;

const VALID_LANGS = new Set(['si', 'en']);
const VALID_PRIVACY_PREFS = new Set(['standard', 'delete']);

const noopLogger = {
  info() {},
  warn() {},
  error() {},
  debug() {}
};

function _validJid(jid) {
  return typeof jid === 'string' && jid.trim().length > 0;
}

function createUserModule({ db, logger = noopLogger, now = () => Date.now() }) {
  function getUser(jid) {
    if (!_validJid(jid)) return null;
    try {
      return db.get('SELECT * FROM users WHERE jid = ?', [jid]) ?? null;
    } catch (err) {
      logger.error({ err: err.message, jid }, 'userModule.getUser failed');
      return null;
    }
  }

  function ensureUser(jid) {
    if (!_validJid(jid)) return false;
    try {
      const result = db.run('INSERT OR IGNORE INTO users (jid) VALUES (?)', [jid]);
      return result.changes > 0;
    } catch (err) {
      logger.error({ err: err.message, jid }, 'userModule.ensureUser failed');
      return false;
    }
  }

  function shouldSendWelcome(jid) {
    try {
      const user = getUser(jid);
      if (!user || !user.last_welcome_at) return true;
      return now() - user.last_welcome_at >= WELCOME_COOLDOWN_MS;
    } catch (err) {
      logger.error({ err: err.message, jid }, 'userModule.shouldSendWelcome failed');
      return false;
    }
  }

  function recordWelcomeSent(jid) {
    if (!_validJid(jid)) return;
    try {
      db.run('UPDATE users SET last_welcome_at = ? WHERE jid = ?', [now(), jid]);
    } catch (err) {
      logger.error({ err: err.message, jid }, 'userModule.recordWelcomeSent failed');
    }
  }

  function getLanguage(jid) {
    try {
      const user = getUser(jid);
      return VALID_LANGS.has(user?.lang) ? user.lang : 'si';
    } catch (err) {
      logger.error({ err: err.message, jid }, 'userModule.getLanguage failed');
      return 'si';
    }
  }

  function setLanguage(jid, lang) {
    if (!_validJid(jid) || !VALID_LANGS.has(lang)) {
      logger.warn({ jid, lang }, 'userModule.setLanguage: invalid args, skipped');
      return false;
    }
    try {
      ensureUser(jid);
      db.run('UPDATE users SET lang = ? WHERE jid = ?', [lang, jid]);
      return true;
    } catch (err) {
      logger.error({ err: err.message, jid }, 'userModule.setLanguage failed');
      return false;
    }
  }

  function getSavedBank(jid) {
    try {
      const user = getUser(jid);
      if (!user?.saved_bank) return null;
      return JSON.parse(user.saved_bank);
    } catch (err) {
      logger.warn({ err: err.message, jid }, 'userModule.getSavedBank: parse failed, ignored');
      return null;
    }
  }

  function saveBank(jid, bankDetails) {
    if (!_validJid(jid) || !bankDetails || typeof bankDetails !== 'object') return false;
    try {
      ensureUser(jid);
      db.run('UPDATE users SET saved_bank = ? WHERE jid = ?', [
        JSON.stringify(bankDetails),
        jid
      ]);
      return true;
    } catch (err) {
      logger.error({ err: err.message, jid }, 'userModule.saveBank failed');
      return false;
    }
  }

  function setPrivacyPref(jid, pref) {
    if (!_validJid(jid) || !VALID_PRIVACY_PREFS.has(pref)) {
      logger.warn({ jid, pref }, 'userModule.setPrivacyPref: invalid args, skipped');
      return false;
    }
    try {
      ensureUser(jid);
      db.run('UPDATE users SET privacy_pref = ? WHERE jid = ?', [pref, jid]);
      return true;
    } catch (err) {
      logger.error({ err: err.message, jid }, 'userModule.setPrivacyPref failed');
      return false;
    }
  }

  function deleteUser(jid) {
    if (!_validJid(jid)) return false;
    try {
      db.transaction(() => {
        db.run('DELETE FROM conversation_states WHERE jid = ?', [jid]);
        db.run('DELETE FROM chat_history WHERE jid = ?', [jid]);
        db.run('DELETE FROM deposits WHERE user_jid = ?', [jid]);
        db.run('DELETE FROM withdrawals WHERE user_jid = ?', [jid]);
        db.run('DELETE FROM users WHERE jid = ?', [jid]);
      });
      return true;
    } catch (err) {
      logger.error({ err: err.message, jid }, 'userModule.deleteUser failed — rolled back');
      return false;
    }
  }

  /**
   * Process `.privacy` subcommands using the single VALID_PRIVACY_PREFS source of truth.
   * Returns a pure domain outcome for the transport handler to render.
   */
  function handlePrivacyCommand(jid, args = []) {
    const lang = getLanguage(jid);
    const subCommand = (args[0] || '').toLowerCase();
    const value = (args[1] || '').toLowerCase();

    if (subCommand === 'get') {
      const user = getUser(jid);
      const pref = user?.privacy_pref || 'standard';
      return { action: 'show_current', pref, lang };
    }

    if (subCommand === 'set') {
      if (value === 'delete') {
        db.setState(jid, {
          step: 'CONFIRM_PRIVACY_DELETE',
          expires: now() + PRIVACY_DELETE_WINDOW_MS
        });
        return { action: 'confirm_delete', lang };
      }

      if (VALID_PRIVACY_PREFS.has(value)) {
        setPrivacyPref(jid, value);
        return { action: 'updated', pref: value, lang };
      }

      if (value) {
        return { action: 'invalid_option', value, lang };
      }
    }

    return { action: 'show_policy', lang };
  }

  /**
   * Complete two-step privacy deletion confirmation.
   */
  function confirmPrivacyDelete(jid, replyText) {
    const lang = getLanguage(jid);
    const lower = String(replyText || '').toLowerCase().trim();
    db.deleteState(jid);

    if (lower === 'yes' || lower === 'confirm' || lower === 'ඔව්') {
      deleteUser(jid);
      return { action: 'deleted', lang };
    }
    return { action: 'cancelled', lang };
  }

  return {
    VALID_LANGS,
    VALID_PRIVACY_PREFS,
    getUser,
    ensureUser,
    shouldSendWelcome,
    recordWelcomeSent,
    getLanguage,
    setLanguage,
    getSavedBank,
    saveBank,
    setPrivacyPref,
    deleteUser,
    handlePrivacyCommand,
    confirmPrivacyDelete
  };
}

module.exports = { createUserModule };
