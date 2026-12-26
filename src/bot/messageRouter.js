const logger = require('../utils/logger');
const templates = require('../templates');

const { isRateLimited } = require('../middleware/rateLimiter');
const { userModule } = require('../modules');
const { getLanguage } = userModule;
const textHandler = require('../handlers/textHandler');
const imageHandler = require('../handlers/imageHandler');

/**
 * Extract the plain text from any supported WhatsApp message type.
 * Returns an empty string when no readable text is found.
 */
function extractText(message) {
  if (!message) return '';

  // Standard text
  if (message.conversation) return message.conversation;
  if (message.extendedTextMessage?.text) return message.extendedTextMessage.text;

  // Button / interactive replies — use display text so handlers see the label
  if (message.buttonsResponseMessage) {
    return (
      message.buttonsResponseMessage.selectedDisplayText ||
      message.buttonsResponseMessage.selectedButtonId ||
      ''
    );
  }
  if (message.templateButtonReplyMessage) {
    return (
      message.templateButtonReplyMessage.selectedDisplayText ||
      message.templateButtonReplyMessage.selectedId ||
      ''
    );
  }
  if (message.listResponseMessage) {
    return (
      message.listResponseMessage.title ||
      message.listResponseMessage.singleSelectReply?.selectedRowId ||
      ''
    );
  }

  return '';
}

/**
 * Returns true for JID types the bot should never respond to:
 *   @g.us        — group chats
 *   @broadcast   — WhatsApp broadcast lists / status
 *   @newsletter  — WhatsApp channel posts
 *
 * Note: Baileys v7 delivers many 1-on-1 DMs with `@lid` remoteJids (with the
 * phone JID in `remoteJidAlt`). Do NOT ignore `@lid` or DMs are silently dropped.
 */
function shouldIgnoreJid(jid) {
  if (!jid) return true;
  return (
    jid.endsWith('@g.us') ||
    jid.endsWith('@broadcast') ||
    jid.endsWith('@newsletter')
  );
}

/**
 * Resolve the canonical 1-on-1 JID for a message key.
 * In Baileys v7, `@lid` DMs often include `remoteJidAlt` (`<phone>@s.whatsapp.net`);
 * preferring it keeps admin ID matching and DB user records keyed by phone number.
 */
function resolveJid(key) {
  const raw = key?.remoteJid || '';
  if (raw.endsWith('@lid') && key?.remoteJidAlt?.endsWith('@s.whatsapp.net')) {
    return key.remoteJidAlt;
  }
  return raw;
}

function registerMessageHandler(sock) {
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      try {
        if (!msg.message || msg.key.fromMe) continue;

        const jid = resolveJid(msg.key);
        if (shouldIgnoreJid(jid)) continue;

        logger.info({ jid, rawJid: msg.key.remoteJid }, 'Incoming message');

        // ── Rate limiting ───────────────────────────────────────────────────
        const limited = isRateLimited(jid);
        if (limited === 'warn') {
          const lang = getLanguage(jid);
          await sock.sendMessage(jid, { text: templates.rateLimited(lang) });
          continue;
        }
        if (limited === 'silent') continue;

        // ── View-once images: respect privacy, never process ────────────────
        // They arrive either wrapped in viewOnceMessage or with the flag set.
        if (
          msg.message.viewOnceMessage ||
          msg.message.viewOnceMessageV2 ||
          msg.message.imageMessage?.viewOnce
        ) {
          continue;
        }

        // ── Document / PDF ──────────────────────────────────────────────────
        if (msg.message.documentMessage) {
          const lang = getLanguage(jid);
          await sock.sendMessage(jid, { text: templates.pdfNotAllowed(lang) });
          continue;
        }

        // ── Image ───────────────────────────────────────────────────────────
        if (msg.message.imageMessage) {
          await imageHandler.handleImageMessage(sock, msg, jid);
          continue;
        }

        // ── Text (all varieties) ────────────────────────────────────────────
        const text = extractText(msg.message).trim();
        if (!text) continue;

        await textHandler.handleTextMessage(sock, msg, jid, text);
      } catch (error) {
        logger.error(
          {
            err: error.message,
            stack: error.stack,
            jid: msg.key?.remoteJid
          },
          'Message processing failed'
        );

        const fallbackJid = resolveJid(msg.key);
        if (fallbackJid && !shouldIgnoreJid(fallbackJid)) {
          const lang = getLanguage(fallbackJid);
          await sock
            .sendMessage(fallbackJid, { text: templates.genericError(lang) })
            .catch(() => {});
        }
      }
    }
  });
}

module.exports = { registerMessageHandler };
