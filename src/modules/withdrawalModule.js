const { withdrawSchema, normalizeAmount, extractBankFromText } = require('../utils/helpers');

const REVIEWABLE_STATUSES = new Set(['PENDING']);

function _extractAmountFromFreeText(text) {
  const m =
    String(text || '').match(/(?:amount|රු\.?|rs\.?|lkr)\s*[:\-•*]?\s*([\d][\d,]*(?:\.\d{1,2})?)/i) ||
    String(text || '').match(/\b([\d][\d,]*(?:\.\d{1,2})?)\s*(?:lkr|rs\.?|\/-|only)\b/i);
  if (!m) return { amount: 0, amountText: 'Manual Review' };
  const amount = normalizeAmount(m[1]) || 0;
  return { amount, amountText: m[1].trim() };
}

function createWithdrawalModule({ db, config, userModule }) {
  function _insertWithdrawal({
    userJid,
    playerId,
    amount,
    amountText,
    bankName,
    accountNumber,
    accountHolder
  }) {
    const result = db.run(
      `INSERT INTO withdrawals (
         user_jid, player_id, amount, amount_text,
         bank_name, account_number, account_holder, status
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING')`,
      [userJid, playerId, amount, amountText, bankName, accountNumber, accountHolder]
    );
    return Number(result.lastInsertRowid);
  }

  function getWithdrawal(id) {
    return db.get('SELECT * FROM withdrawals WHERE id = ?', [id]) || null;
  }

  function getPendingWithdrawals(limit = 10) {
    return db.all(
      `SELECT * FROM withdrawals
       WHERE status = 'PENDING'
       ORDER BY created_at DESC
       LIMIT ?`,
      [limit]
    );
  }

  function getUserWithdrawals(jid, limit = 10) {
    return db.all(
      `SELECT id, amount_text, bank_name, status, created_at
       FROM withdrawals
       WHERE user_jid = ?
       ORDER BY created_at DESC
       LIMIT ?`,
      [jid, limit]
    );
  }

  function getPendingWithdrawalForUser(userJid) {
    return (
      db.get(
        `SELECT id, amount_text, created_at
         FROM withdrawals
         WHERE user_jid = ? AND status = 'PENDING'
         ORDER BY created_at DESC
         LIMIT 1`,
        [userJid]
      ) || null
    );
  }

  /**
   * Legacy CLI entry point: `WITHDRAW <playerId> <amount> <bank...> <accNo> <holder...>`
   */
  function submitCliWithdrawal(jid, text) {
    const lang = userModule.getLanguage(jid);
    const parts = String(text || '').trim().split(/\s+/);

    if (parts.length < 4) {
      return { ok: false, reason: 'invalid_format', lang };
    }

    const playerId = parts[1];
    const amountRaw = parts[2];
    const bodyParts = parts.slice(3);

    const accNumIdx = bodyParts.findIndex((p) => /^\d+$/.test(p));
    if (accNumIdx === -1) {
      return { ok: false, reason: 'invalid_format', lang };
    }

    const bankName = bodyParts.slice(0, accNumIdx).join(' ') || 'Unknown';
    const accountNumber = bodyParts[accNumIdx];
    const accountHolder = bodyParts.slice(accNumIdx + 1).join(' ');

    const parsed = withdrawSchema.safeParse({
      playerId,
      amountRaw,
      bankName,
      accountNumber,
      accountHolder
    });

    if (!parsed.success) {
      return { ok: false, reason: 'invalid_format', lang };
    }

    const amount = normalizeAmount(parsed.data.amountRaw);
    if (!amount || amount < config.MIN_WITHDRAW_LKR || amount > config.MAX_WITHDRAW_LKR) {
      return {
        ok: false,
        reason: 'invalid_amount',
        minLkr: config.MIN_WITHDRAW_LKR,
        maxLkr: config.MAX_WITHDRAW_LKR,
        lang
      };
    }

    const existing = getPendingWithdrawalForUser(jid);
    if (existing) {
      return { ok: false, reason: 'pending_exists', existing, lang };
    }

    userModule.ensureUser(jid);
    const withdrawalId = _insertWithdrawal({
      userJid: jid,
      playerId: parsed.data.playerId,
      amount,
      amountText: parsed.data.amountRaw,
      bankName: parsed.data.bankName,
      accountNumber: parsed.data.accountNumber,
      accountHolder: parsed.data.accountHolder
    });

    return {
      ok: true,
      withdrawal: getWithdrawal(withdrawalId),
      lang
    };
  }

  /**
   * Interactive menu flow (`AWAITING_WITHDRAW`): extracts structured fields best-effort,
   * persists a PENDING withdrawal row (unifying interactive + CLI persistence),
   * saves bank details for pre-fill, and clears conversation state.
   */
  function submitInteractiveWithdrawal(jid, rawText) {
    const lang = userModule.getLanguage(jid);
    const details = String(rawText || '').trim();

    const existing = getPendingWithdrawalForUser(jid);
    if (existing) {
      db.deleteState(jid);
      return { ok: false, reason: 'pending_exists', existing, lang };
    }

    const idMatch = details.match(/\b(\d{5,12})\b/);
    const playerId = idMatch ? idMatch[1] : 'UNSPECIFIED';
    const { amount, amountText } = _extractAmountFromFreeText(details);
    const bankDetails = extractBankFromText(details);

    userModule.ensureUser(jid);
    if (bankDetails) {
      userModule.saveBank(jid, bankDetails);
    }

    const withdrawalId = _insertWithdrawal({
      userJid: jid,
      playerId,
      amount,
      amountText,
      bankName: bankDetails?.bank_name || 'Provided in message',
      accountNumber: bankDetails?.account_number || 'Provided in message',
      accountHolder: bankDetails?.account_holder || 'Provided in message'
    });

    db.deleteState(jid);

    return {
      ok: true,
      withdrawal: getWithdrawal(withdrawalId),
      playerId: idMatch ? idMatch[1] : null,
      rawText: details,
      lang
    };
  }

  /**
   * User self-cancellation of their own PENDING withdrawal.
   */
  function cancelByUser(jid, idRaw) {
    const lang = userModule.getLanguage(jid);
    const id = Number(idRaw);
    if (Number.isNaN(id) || id <= 0) {
      return { ok: false, id: idRaw, lang };
    }

    const result = db.run(
      `UPDATE withdrawals
       SET status = 'CANCELLED', updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND user_jid = ? AND status = 'PENDING'`,
      [id, jid]
    );

    return { ok: result.changes > 0, id, lang };
  }

  /**
   * Admin approve/reject with strict state-transition guard and single atomic UPDATE.
   */
  function reviewByAdmin(idRaw, decision, extra = null, adminJid = null) {
    const id = Number(idRaw);
    if (Number.isNaN(id) || id <= 0) {
      return { ok: false, reason: 'invalid_id' };
    }

    const withdrawal = getWithdrawal(id);
    if (!withdrawal) {
      return { ok: false, reason: 'not_found' };
    }

    if (!REVIEWABLE_STATUSES.has(withdrawal.status)) {
      return {
        ok: false,
        reason: 'invalid_state',
        currentStatus: withdrawal.status,
        withdrawal
      };
    }

    let nextStatus;
    if (decision === 'reject') {
      nextStatus = 'REJECTED';
      db.run(
        `UPDATE withdrawals
         SET status = 'REJECTED',
             rejection_reason = ?,
             processed_by = ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'PENDING'`,
        [extra, adminJid, id]
      );
    } else if (decision === 'approve' && extra) {
      nextStatus = 'COMPLETED';
      db.run(
        `UPDATE withdrawals
         SET status = 'COMPLETED',
             payout_reference = ?,
             paid_at = CURRENT_TIMESTAMP,
             processed_by = ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'PENDING'`,
        [extra, adminJid, id]
      );
    } else if (decision === 'approve') {
      nextStatus = 'APPROVED';
      db.run(
        `UPDATE withdrawals
         SET status = 'APPROVED',
             processed_by = ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'PENDING'`,
        [adminJid, id]
      );
    } else {
      return { ok: false, reason: 'invalid_decision' };
    }

    const updated = getWithdrawal(id) || withdrawal;
    const userLang = userModule.getLanguage(withdrawal.user_jid);

    return {
      ok: true,
      withdrawal: updated,
      status: nextStatus,
      extra,
      userLang
    };
  }

  return {
    getWithdrawal,
    getPendingWithdrawals,
    getUserWithdrawals,
    getPendingWithdrawalForUser,
    submitCliWithdrawal,
    submitInteractiveWithdrawal,
    cancelByUser,
    reviewByAdmin
  };
}

module.exports = { createWithdrawalModule };
