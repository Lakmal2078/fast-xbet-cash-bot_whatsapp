const config = require('../config');
const db = require('../db');
const logger = require('../utils/logger');
const { parsePhoneNumber } = require('../utils/helpers');

/**
 * Returns true when jid belongs to a configured admin.
 */
function isAdmin(jid) {
  const phone = parsePhoneNumber(jid ?? '');
  if (!phone) return false;
  const adminIds = Array.isArray(config.ADMIN_IDS) ? config.ADMIN_IDS : [];
  return adminIds.includes(phone);
}

/**
 * Appends an entry to admin_logs.
 */
function logAction(adminJid, action, target = '', details = '') {
  try {
    db.run(
      `INSERT INTO admin_logs (admin_jid, action, target, details)
       VALUES (?, ?, ?, ?)`,
      [adminJid, action, String(target), String(details)]
    );
  } catch (err) {
    logger.warn({ err: err.message, adminJid, action }, 'adminService.logAction failed');
  }
}

/**
 * Returns aggregate counts for the admin stats panel.
 */
function getStats() {
  let users = 0;
  let pendingDeposits = 0;
  let pendingWithdrawals = 0;

  try {
    users = db.get('SELECT COUNT(*) AS count FROM users')?.count ?? 0;
  } catch (err) {
    logger.error({ err: err.message }, 'adminService.getStats: users count failed');
  }

  try {
    pendingDeposits =
      db.get(
        `SELECT COUNT(*) AS count FROM deposits
         WHERE status IN ('PENDING', 'AI_REVIEW', 'MANUAL_REVIEW')
           AND COALESCE(is_deleted, 0) = 0`
      )?.count ?? 0;
  } catch (err) {
    logger.error({ err: err.message }, 'adminService.getStats: deposits count failed');
  }

  try {
    pendingWithdrawals =
      db.get(
        `SELECT COUNT(*) AS count FROM withdrawals WHERE status = 'PENDING'`
      )?.count ?? 0;
  } catch (err) {
    logger.error({ err: err.message }, 'adminService.getStats: withdrawals count failed');
  }

  return { users, pendingDeposits, pendingWithdrawals };
}

/**
 * Returns an array of every user JID in the DB.
 */
function getAllUserJids() {
  try {
    return db.all('SELECT jid FROM users').map((r) => r.jid);
  } catch (err) {
    logger.error({ err: err.message }, 'adminService.getAllUserJids failed');
    return [];
  }
}

/**
 * Sends a text message to every configured admin.
 */
async function notifyAdmins(sock, text) {
  if (!sock || typeof sock.sendMessage !== 'function') {
    logger.error('adminService.notifyAdmins called without valid socket instance');
    return;
  }

  const adminIds = Array.isArray(config.ADMIN_IDS) ? config.ADMIN_IDS : [];
  await Promise.allSettled(
    adminIds.map(async (adminId) => {
      try {
        await sock.sendMessage(`${adminId}@s.whatsapp.net`, { text });
      } catch (err) {
        logger.warn({ err: err.message, adminId }, 'adminService.notifyAdmins failed for single admin');
      }
    })
  );
}

module.exports = {
  isAdmin,
  logAction,
  getStats,
  getAllUserJids,
  notifyAdmins
};