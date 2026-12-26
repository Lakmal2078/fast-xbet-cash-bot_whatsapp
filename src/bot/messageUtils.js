/**
 * Pure WhatsApp / Baileys v7 message helpers (no I/O, no config side effects).
 */

/**
 * Returns true if the message is a view-once message (must be ignored for privacy).
 */
function isViewOnceMessage(message) {
  if (!message) return false;
  if (
    message.viewOnceMessage ||
    message.viewOnceMessageV2 ||
    message.viewOnceMessageV2Extension ||
    message.imageMessage?.viewOnce ||
    message.videoMessage?.viewOnce
  ) {
    return true;
  }
  if (message.ephemeralMessage?.message) {
    return isViewOnceMessage(message.ephemeralMessage.message);
  }
  return false;
}

/**
 * Unwrap Baileys message containers such as disappearing messages (`ephemeralMessage`)
 * and `documentWithCaptionMessage` to expose the inner message payload.
 */
function unwrapMessage(message) {
  let current = message;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (current.ephemeralMessage?.message) {
      current = current.ephemeralMessage.message;
      continue;
    }
    if (current.documentWithCaptionMessage?.message) {
      current = current.documentWithCaptionMessage.message;
      continue;
    }
    break;
  }
  return current || null;
}

/**
 * Extract the plain text from any supported WhatsApp message type.
 * Automatically unwraps ephemeral / disappearing message containers.
 */
function extractText(message) {
  const inner = unwrapMessage(message);
  if (!inner) return '';

  if (inner.conversation) return inner.conversation;
  if (inner.extendedTextMessage?.text) return inner.extendedTextMessage.text;

  if (inner.buttonsResponseMessage) {
    return (
      inner.buttonsResponseMessage.selectedDisplayText ||
      inner.buttonsResponseMessage.selectedButtonId ||
      ''
    );
  }
  if (inner.templateButtonReplyMessage) {
    return (
      inner.templateButtonReplyMessage.selectedDisplayText ||
      inner.templateButtonReplyMessage.selectedId ||
      ''
    );
  }
  if (inner.listResponseMessage) {
    return (
      inner.listResponseMessage.title ||
      inner.listResponseMessage.singleSelectReply?.selectedRowId ||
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
 * phone JID in `remoteJidAlt` or `lidMapping`). Do NOT ignore `@lid`.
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
 * 1. If `remoteJid` is `@lid` and `remoteJidAlt` is `@s.whatsapp.net`, prefer `remoteJidAlt`.
 * 2. Otherwise, try Baileys v7 `sock.signalRepository.lidMapping.getPNForLID(raw)` if present.
 * 3. Fall back to `raw`.
 */
async function resolveJid(key, sock = null) {
  const raw = key?.remoteJid || '';
  if (!raw.endsWith('@lid')) return raw;

  if (key?.remoteJidAlt?.endsWith('@s.whatsapp.net')) {
    return key.remoteJidAlt;
  }

  try {
    const getPNForLID = sock?.signalRepository?.lidMapping?.getPNForLID;
    if (typeof getPNForLID === 'function') {
      const pn = await getPNForLID.call(sock.signalRepository.lidMapping, raw);
      if (typeof pn === 'string' && pn.trim()) {
        const digits = pn.split('@')[0].split(':')[0].replace(/\D/g, '');
        if (digits) return `${digits}@s.whatsapp.net`;
      }
    }
  } catch {
    // Fall back to raw @lid JID if mapping lookup fails
  }

  return raw;
}

module.exports = {
  isViewOnceMessage,
  unwrapMessage,
  extractText,
  shouldIgnoreJid,
  resolveJid
};
