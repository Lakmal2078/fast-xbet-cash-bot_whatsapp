const db = require('../db');
const userService = require('../services/userService');
const templates = require('../templates');
const logger = require('../utils/logger');

async function handlePrivacyCommand(sock, msg, args = []) {
  const jid = msg.key.remoteJid;
  try {
    const lang = userService.getLanguage(jid);

    const subCommand = (args[0] || '').toLowerCase();
    const value = (args[1] || '').toLowerCase();

    if (subCommand === 'get') {
      const user = userService.getUser(jid);
      const pref = user?.privacy_pref || 'standard';

      await sock.sendMessage(jid, {
        text: templates.privacyCurrent(pref, lang)
      });
      return;
    }

    if (subCommand === 'set') {
      if (value === 'delete') {
        // ── Two-step confirmation before hard-deleting all user data ──
        db.setState(jid, {
          step: 'CONFIRM_PRIVACY_DELETE',
          expires: Date.now() + 2 * 60 * 1000  // 2-minute confirmation window
        });
        await sock.sendMessage(jid, {
          text: templates.privacyDeleteConfirm(lang)
        });
        return;
      }

      if (value === 'standard' || value === 'minimal') {
        userService.ensureUser(jid);
        userService.setPrivacyPref(jid, value);

        await sock.sendMessage(jid, {
          text: templates.privacyUpdated(value, lang)
        });
        return;
      }

      // ── Invalid or missing option ──
      if (value) {
        await sock.sendMessage(jid, {
          text: templates.privacyInvalidOption(value, lang)
        });
        return;
      }
    }

    await sock.sendMessage(jid, {
      text: templates.privacyPolicy(lang)
    });
  } catch (error) {
    logger.error({ err: error.message, stack: error.stack, jid }, 'Privacy command error');
    await sock.sendMessage(jid, {
      text: templates.genericError()
    }).catch(() => {});
  }
}

module.exports = {
  handlePrivacyCommand
};