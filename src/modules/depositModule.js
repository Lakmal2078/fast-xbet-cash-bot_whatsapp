const {
  sha256Buffer,
  normalizeAmount,
  normalizeReference,
  isValidPlayerId,
  hasUsefulSlipData
} = require('../utils/helpers');

const MS_24H = 24 * 60 * 60 * 1000;
const REVIEWABLE_STATUSES = new Set(['PENDING', 'AI_REVIEW', 'MANUAL_REVIEW']);

const noopLogger = {
  info() {},
  warn() {},
  error() {},
  debug() {}
};

function createDepositModule({ db, config, userModule, logger = noopLogger, now = () => Date.now() }) {
  function findByImageHash(imageHash) {
    return (
      db.get(
        'SELECT * FROM deposits WHERE image_hash = ? AND COALESCE(is_deleted, 0) = 0',
        [imageHash]
      ) || null
    );
  }

  function getDeposit(id) {
    return db.get('SELECT * FROM deposits WHERE id = ?', [id]) || null;
  }

  function findByReference(reference, excludeJid = null) {
    const norm = normalizeReference(reference);
    if (!norm) return null;

    if (excludeJid) {
      return (
        db.get(
          `SELECT * FROM deposits
           WHERE LOWER(REPLACE(COALESCE(reference, ''), ' ', '')) = ?
             AND user_jid != ?
             AND COALESCE(is_deleted, 0) = 0
           LIMIT 1`,
          [norm, excludeJid]
        ) || null
      );
    }
    return (
      db.get(
        `SELECT * FROM deposits
         WHERE LOWER(REPLACE(COALESCE(reference, ''), ' ', '')) = ?
           AND COALESCE(is_deleted, 0) = 0
         LIMIT 1`,
        [norm]
      ) || null
    );
  }

  function findByReferenceIn24h(reference) {
    const norm = normalizeReference(reference);
    if (!norm) return null;

    const cutoff = Math.floor((now() - MS_24H) / 1000);
    return (
      db.get(
        `SELECT * FROM deposits
         WHERE LOWER(REPLACE(COALESCE(reference, ''), ' ', '')) = ?
           AND created_at >= datetime(?, 'unixepoch')
           AND COALESCE(is_deleted, 0) = 0
         LIMIT 1`,
        [norm, cutoff]
      ) || null
    );
  }

  function _insertDeposit({
    userJid,
    bankName = null,
    amount = null,
    amountText = null,
    detectedDateTime = null,
    reference = null,
    sender = null,
    receiver = null,
    imageHash = null,
    aiResult = null,
    status = 'AI_REVIEW'
  }) {
    const aiJson = aiResult ? JSON.stringify(aiResult) : null;
    const normalizedRef = normalizeReference(reference);

    try {
      const result = db.run(
        `INSERT INTO deposits
           (user_jid, bank_name, amount, amount_text, detected_date_time,
            reference, sender, receiver, image_hash, ai_result, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userJid,
          bankName,
          amount,
          amountText,
          detectedDateTime,
          normalizedRef,
          sender,
          receiver,
          imageHash,
          aiJson,
          status
        ]
      );
      return Number(result.lastInsertRowid);
    } catch (e) {
      logger.warn({ err: e.message }, 'Full deposit insert failed → minimal insert');
      const result = db.run(
        `INSERT INTO deposits
           (user_jid, bank_name, amount, amount_text, detected_date_time,
            image_hash, ai_result, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [userJid, bankName, amount, amountText, detectedDateTime, imageHash, aiJson, status]
      );
      return Number(result.lastInsertRowid);
    }
  }

  function _setPlayerId(id, playerId) {
    db.run(
      `UPDATE deposits
       SET player_id = ?,
           status = CASE WHEN status = 'MANUAL_REVIEW' THEN 'MANUAL_REVIEW' ELSE 'PENDING' END,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [playerId, id]
    );
  }

  /**
   * Fast pre-OCR check for exact image duplicate.
   */
  function checkImageDuplicate(imageBuffer) {
    const imageHash = sha256Buffer(imageBuffer);
    const existing = findByImageHash(imageHash);
    return { imageHash, existing };
  }

  /**
   * Core deposit slip ingestion: reference dedup, cross-user check, LKR status rule,
   * DB persistence, caption Player ID fast-path, and AWAITING_ID state transition.
   */
  function processSlipSubmission({
    jid,
    imageHash,
    caption = '',
    aiData = {},
    selectedBankName = null
  }) {
    const lang = userModule.getLanguage(jid);

    const existingImage = findByImageHash(imageHash);
    if (existingImage) {
      return { ok: false, reason: 'duplicate_image', existing: existingImage, lang };
    }

    const amount = normalizeAmount(aiData.amount);
    const amountText = aiData.amount || 'Unidentified';
    const bankName =
      aiData.bank_name && aiData.bank_name !== 'null'
        ? aiData.bank_name
        : selectedBankName || 'Unidentified';
    const reference = aiData.reference || null;

    if (reference) {
      const refDup24h = findByReferenceIn24h(reference);
      if (refDup24h && refDup24h.image_hash !== imageHash) {
        return {
          ok: false,
          reason: 'duplicate_ref_24h',
          reference,
          existing: refDup24h,
          lang
        };
      }
    }

    const crossUserDup = findByReference(reference, jid);
    const hasCrossUserDup = !!(reference && crossUserDup);
    const aiFound = hasUsefulSlipData(aiData);

    let status;
    if (hasCrossUserDup) {
      status = 'MANUAL_REVIEW';
    } else if (
      aiFound &&
      amount &&
      amount >= config.MIN_DEPOSIT_LKR &&
      amount <= config.MAX_DEPOSIT_LKR
    ) {
      status = 'AI_REVIEW';
    } else {
      status = 'MANUAL_REVIEW';
    }

    userModule.ensureUser(jid);
    const depositId = _insertDeposit({
      userJid: jid,
      bankName,
      amount,
      amountText,
      detectedDateTime: aiData.date_time || null,
      reference,
      sender: aiData.sender || null,
      receiver: aiData.receiver || null,
      imageHash,
      aiResult: aiData,
      status
    });

    const captionIdMatch = String(caption || '').trim().match(/\b(\d{5,12})\b/);
    const captionPlayerId = captionIdMatch ? captionIdMatch[1] : null;

    if (captionPlayerId && isValidPlayerId(captionPlayerId)) {
      _setPlayerId(depositId, captionPlayerId);
      db.deleteState(jid);
      return {
        ok: true,
        deposit: getDeposit(depositId),
        aiFound,
        hasCrossUserDup,
        crossUserDup,
        needsPlayerId: false,
        lang
      };
    }

    db.setState(jid, {
      step: 'AWAITING_ID',
      depositId,
      expires: now() + config.AWAITING_ID_TIMEOUT_MS
    });

    return {
      ok: true,
      deposit: getDeposit(depositId),
      aiFound,
      hasCrossUserDup,
      crossUserDup,
      needsPlayerId: true,
      lang
    };
  }

  /**
   * Attach Player ID to a pending slip during `AWAITING_ID` step.
   */
  function submitPlayerId(jid, depositId, playerIdText) {
    const lang = userModule.getLanguage(jid);
    const trimmed = String(playerIdText || '').trim();

    if (!isValidPlayerId(trimmed)) {
      return { ok: false, reason: 'invalid_player_id', lang };
    }

    const deposit = getDeposit(depositId);
    if (!deposit) {
      db.deleteState(jid);
      return { ok: false, reason: 'not_found', lang };
    }

    _setPlayerId(deposit.id, trimmed);
    db.deleteState(jid);

    return {
      ok: true,
      deposit: getDeposit(deposit.id),
      lang
    };
  }

  /**
   * Admin approve/reject with strict state-transition guard (only open, non-deleted deposits).
   */
  function reviewByAdmin(idRaw, decision, reason = null) {
    const id = Number(idRaw);
    if (Number.isNaN(id) || id <= 0) {
      return { ok: false, reason: 'invalid_id' };
    }

    const deposit = getDeposit(id);
    if (!deposit) {
      return { ok: false, reason: 'not_found' };
    }

    if (deposit.is_deleted) {
      return { ok: false, reason: 'deleted', deposit };
    }

    if (!REVIEWABLE_STATUSES.has(deposit.status)) {
      return {
        ok: false,
        reason: 'invalid_state',
        currentStatus: deposit.status,
        deposit
      };
    }

    if (decision !== 'approve' && decision !== 'reject') {
      return { ok: false, reason: 'invalid_decision' };
    }

    const nextStatus = decision === 'approve' ? 'APPROVED' : 'REJECTED';
    const rejectionReason = nextStatus === 'REJECTED' ? reason || null : null;

    db.run(
      `UPDATE deposits
       SET status = ?,
           rejection_reason = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [nextStatus, rejectionReason, id]
    );

    const updated = getDeposit(id) || deposit;
    const userLang = userModule.getLanguage(deposit.user_jid);

    return {
      ok: true,
      deposit: updated,
      status: nextStatus,
      reason: rejectionReason,
      userLang
    };
  }

  /**
   * Soft-delete a deposit (preserves row for audit).
   */
  function softDeleteByAdmin(idRaw) {
    const id = Number(idRaw);
    if (Number.isNaN(id) || id <= 0) {
      return { ok: false, reason: 'invalid_id' };
    }

    const deposit = getDeposit(id);
    if (!deposit) {
      return { ok: false, reason: 'not_found' };
    }

    db.run(
      `UPDATE deposits
       SET is_deleted = 1,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [id]
    );

    return { ok: true, deposit: getDeposit(id) || deposit };
  }

  function getPendingDeposits(limit = 10) {
    return db.all(
      `SELECT * FROM deposits
       WHERE status IN ('PENDING', 'AI_REVIEW', 'MANUAL_REVIEW')
         AND COALESCE(is_deleted, 0) = 0
       ORDER BY created_at DESC
       LIMIT ?`,
      [limit]
    );
  }

  function getUserDeposits(jid, limit = 10, offset = 0) {
    return db.all(
      `SELECT id, bank_name, amount_text, status, rejection_reason, created_at
       FROM deposits
       WHERE user_jid = ?
         AND COALESCE(is_deleted, 0) = 0
       ORDER BY created_at DESC
       LIMIT ? OFFSET ?`,
      [jid, limit, offset]
    );
  }

  return {
    checkImageDuplicate,
    processSlipSubmission,
    submitPlayerId,
    reviewByAdmin,
    softDeleteByAdmin,
    getDeposit,
    getPendingDeposits,
    getUserDeposits
  };
}

module.exports = { createDepositModule };
