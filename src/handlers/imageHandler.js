const { downloadContentFromMessage } = require('@whiskeysockets/baileys');

const config = require('../config');
const db = require('../db');
const logger = require('../utils/logger');
const templates = require('../templates');

const { userModule, depositModule } = require('../modules');
const { unwrapMessage } = require('../bot/messageUtils');
const aiService = require('../services/aiService');
const adminService = require('../services/adminService');
const bankService = require('../services/bankService');

const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024;

async function sendImageToAdmins(sock, imageBuffer, caption) {
  const adminIds = config.ADMIN_IDS || [];

  for (const adminId of adminIds) {
    const ajid = `${adminId}@s.whatsapp.net`;
    try {
      if (imageBuffer && imageBuffer.length) {
        await sock.sendMessage(ajid, { image: imageBuffer, caption });
      } else {
        await sock.sendMessage(ajid, { text: caption });
      }
    } catch (e) {
      logger.warn({ err: e.message, adminId }, 'admin image notify failed');
    }
  }
}

/**
 * Download a Baileys imageMessage stream while enforcing a strict byte limit
 * during streaming so oversized images never cause OOM crashes.
 */
async function downloadImageWithLimit(imageMessage, maxBytes = MAX_IMAGE_SIZE_BYTES) {
  const stream = await downloadContentFromMessage(imageMessage, 'image');
  const chunks = [];
  let totalBytes = 0;

  for await (const chunk of stream) {
    totalBytes += chunk.length;
    if (totalBytes > maxBytes) {
      if (typeof stream.destroy === 'function') stream.destroy();
      return { ok: false, reason: 'too_large' };
    }
    chunks.push(chunk);
  }

  return { ok: true, buffer: Buffer.concat(chunks) };
}

async function handleImageMessage(sock, msg, jid) {
  try {
    const innerMessage = unwrapMessage(msg?.message);
    const imageMessage = innerMessage?.imageMessage;
    if (!imageMessage) {
      logger.warn({ jid }, 'handleImageMessage called without imageMessage');
      return;
    }

    const state = db.getState(jid);
    const lang = userModule.getLanguage(jid);

    // ── Withdrawal flow එකේදී image එකක් (approval screenshot) ──
    if (state?.step === 'AWAITING_WITHDRAW') {
      let buf = Buffer.alloc(0);
      try {
        const dl = await downloadImageWithLimit(imageMessage);
        if (!dl.ok && dl.reason === 'too_large') {
          await sock.sendMessage(jid, { text: templates.fileTooLarge(lang) });
          return;
        }
        buf = dl.buffer;
      } catch (e) {
        logger.warn({ err: e.message }, 'withdrawal proof image download failed');
      }

      const caption = (imageMessage.caption || '').trim();
      const note =
        `💸 *Withdrawal proof image*\n👤 From: ${jid}` +
        (caption ? `\n📝 Caption: ${caption}` : '');

      await sendImageToAdmins(sock, buf, note);

      await sock.sendMessage(jid, {
        text:
          '📎 ඔබගේ ඡායාරූපය අපගේ කණ්ඩායමට withdrawal proof එකක් ලෙස යවා ඇත.\n\n' +
          'දැන් කරුණාකර විස්තර text එකක් ලෙසත් එවන්න (Player ID, Amount, Secret Code, Bank Details).\n' +
          'Send "cancel" to exit.'
      });
      return;
    }

    if (state?.step === 'AWAITING_ID') {
      await sock.sendMessage(jid, { text: templates.awaitingPlayerId(state.depositId, lang) });
      return;
    }

    if (state?.step === 'SELECT_BANK') {
      const banks = bankService.getActiveBanks();
      await sock.sendMessage(jid, { text: templates.depositMenu(banks, lang) });
      return;
    }

    // ── Image download — enforce 5MB size limit during streaming ──
    let buffer;
    try {
      const dl = await downloadImageWithLimit(imageMessage);
      if (!dl.ok && dl.reason === 'too_large') {
        await sock.sendMessage(jid, { text: templates.fileTooLarge(lang) });
        return;
      }
      buffer = dl.buffer;
    } catch (e) {
      logger.error({ err: e.message }, 'Image download failed');
      await sock.sendMessage(jid, { text: '❌ Slip download error. නැවත Slip photo එවන්න.' });
      return;
    }

    const quality = aiService.checkImageQuality(buffer);
    if (!quality.ok) {
      logger.info({ jid, reason: quality.reason, size: buffer.length }, 'Image quality check failed');
      const qualityMsg = lang === 'en'
        ? `⚠️ We could not read your receipt image (it appears to be too dark, blank, or corrupted).\n\nPlease take a clear, well-lit photo or screenshot of your receipt and send it again. Make sure the amount, bank name, and reference number are visible.`
        : `⚠️ රසීතු ඡායාරූපය කියවීමට නොහැකි විය (ඉතා අඳුරු, හිස් හෝ දෝෂ සහිත ලෙස පෙනේ).\n\nකරුණාකර රසීතය පැහැදිලිව, හොඳ ආලෝකය සහිතව ඡායාරූපගත කර නැවත යවන්න. Amount, Bank Name සහ Reference Number පැහැදිලිව පෙනෙන්නට ඕනේ.`;
      await sock.sendMessage(jid, { text: qualityMsg });
      return;
    }

    // ── Fast pre-OCR duplicate check ──
    const { imageHash, existing } = depositModule.checkImageDuplicate(buffer);
    if (existing) {
      await sock.sendMessage(jid, { text: templates.duplicateSlip(existing.id, lang) });
      return;
    }

    await sock.sendMessage(jid, { text: templates.slipReceivedAnalyzing(lang) });

    // ── OCR + Deep Deposit Module ingestion ──
    const aiData = await aiService.analyzeSlipImage(buffer.toString('base64'));
    const result = depositModule.processSlipSubmission({
      jid,
      imageHash,
      caption: imageMessage.caption || '',
      aiData,
      selectedBankName: state?.selectedBankName || null
    });

    if (!result.ok) {
      if (result.reason === 'duplicate_image') {
        await sock.sendMessage(jid, { text: templates.duplicateSlip(result.existing.id, result.lang) });
        return;
      }
      if (result.reason === 'duplicate_ref_24h') {
        const dupMsg = result.lang === 'en'
          ? `⚠️ This transaction reference (*${result.reference}*) was already submitted within the last 24 hours (Ref #${result.existing.id}).\n\nIf you believe this is an error, please contact admin directly (send "7").`
          : `⚠️ මෙම ගනුදෙනු reference (*${result.reference}*) පසුගිය පැය 24 තුළ දැනටමත් ඉදිරිපත් කර ඇත (Ref #${result.existing.id}).\n\nමෙය වැරදීමක් යැයි ඔබ සිතන්නේ නම්, admin සම්බන්ධ කරගන්න ("7" send කරන්න).`;
        await sock.sendMessage(jid, { text: dupMsg });
        return;
      }
      return;
    }

    if (result.hasCrossUserDup) {
      await adminService.notifyAdmins(
        sock,
        templates.crossUserDuplicateAlert(result.crossUserDup, result.deposit)
      );
    }

    await sendImageToAdmins(sock, buffer, templates.adminNewDeposit(result.deposit));

    if (!result.needsPlayerId) {
      await sock.sendMessage(jid, { text: templates.depositReceived(result.deposit, result.lang) });
      return;
    }

    if (!result.aiFound) {
      const manualMsg = result.lang === 'en'
        ? `✅ Receipt photo received and saved (Ref #${result.deposit.id}).\n\nOur AI could not read this image automatically — our team will review it manually. The slip has already been sent to admin.\n\n📌 Please enter your *1xBet Player ID* (5–12 digits):\n💬 Send "cancel" to exit.`
        : `✅ Receipt photo received and saved (Ref #${result.deposit.id}).\n\nඅපගේ AI එකට මෙම ඡායාරූපය ස්වයංක්‍රීයව කියවීමට නොහැකි විය, එබැවින් අපගේ කණ්ඩායම එය manually පරීක්ෂා කරනු ඇත. Slip එක දැනටමත් admin වෙත යවා ඇත.\n\n📌 දැන් ඔබගේ *1xBet Player ID* (5-12 digit) enter කරන්න:\n💬 Send "cancel" to exit.`;
      await sock.sendMessage(jid, { text: manualMsg });
      return;
    }

    await sock.sendMessage(jid, { text: templates.askPlayerId(result.deposit, result.lang) });
  } catch (err) {
    logger.error({ err: err.message, stack: err.stack }, 'imageHandler unexpected error');
    await sock
      .sendMessage(jid, {
        text:
          'අපි ඔබගේ ඡායාරූපය ලබා ගත්තෙමු, නමුත් එය ස්වයංක්‍රීයව process කළ නොහැක. ' +
          'කරුණාකර "menu" එවා නැවත උත්සාහ කරන්න, නැතහොත් support අමතන්න.'
      })
      .catch(() => {});
  }
}

module.exports = { handleImageMessage };
