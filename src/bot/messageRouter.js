const logger = require('../utils/logger');
const templates = require('../templates');

const { isRateLimited } = require('../middleware/rateLimiter');
const { userModule } = require('../modules');
const { getLanguage } = userModule;
const textHandler = require('../handlers/textHandler');
const imageHandler = require('../handlers/imageHandler');
const {
  isViewOnceMessage,
  unwrapMessage,
  extractText,
  shouldIgnoreJid,
  resolveJid
} = require('./messageUtils');

function registerMessageHandler(sock) {
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      try {
        if (!msg.message || msg.key.fromMe) continue;

        const jid = await resolveJid(msg.key, sock);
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
        if (isViewOnceMessage(msg.message)) {
          continue;
        }

        // ── Unwrap ephemeral / disappearing message containers ──────────────
        const innerMessage = unwrapMessage(msg.message);
        if (!innerMessage) continue;

        // ── Document / PDF ──────────────────────────────────────────────────
        if (innerMessage.documentMessage) {
          const lang = getLanguage(jid);
          await sock.sendMessage(jid, { text: templates.pdfNotAllowed(lang) });
          continue;
        }

        // ── Image ───────────────────────────────────────────────────────────
        if (innerMessage.imageMessage) {
          await imageHandler.handleImageMessage(sock, msg, jid);
          continue;
        }

        // ── Text (all varieties) ────────────────────────────────────────────
        const text = extractText(innerMessage).trim();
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

        const fallbackJid = await resolveJid(msg.key, sock);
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

module.exports = {
  registerMessageHandler,
  isViewOnceMessage,
  unwrapMessage,
  extractText,
  shouldIgnoreJid,
  resolveJid
};
