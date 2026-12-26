const logger = require('../utils/logger');
const templates = require('../templates');

const { depositModule, withdrawalModule } = require('../modules');
const adminService = require('../services/adminService');
const bankService = require('../services/bankService');

const BROADCAST_MIN_DELAY_MS = 1500; // anti-ban minimum delay between broadcast messages
const BROADCAST_MAX_DELAY_MS = 3000; // anti-ban maximum jitter delay

function _broadcastJitterMs() {
  return (
    BROADCAST_MIN_DELAY_MS +
    Math.floor(Math.random() * (BROADCAST_MAX_DELAY_MS - BROADCAST_MIN_DELAY_MS + 1))
  );
}

async function handleAdminCommand(sock, msg, jid, text) {
  if (!adminService.isAdmin(jid)) {
    await sock.sendMessage(jid, {
      text: templates.accessDenied()
    }).catch((e) => logger.warn({ err: e.message, jid }, 'Failed to send access denied msg'));
    return;
  }

  const args = text.trim().split(/\s+/).slice(1);
  const [command, subCommand, idRaw] = args;

  try {
    if (!command || command === 'stats') {
      const stats = adminService.getStats();
      adminService.logAction(jid, 'stats');

      await sock.sendMessage(jid, {
        text: templates.adminStats(stats)
      });
      return;
    }

    if (command === 'deposits') {
      const deposits = depositModule.getPendingDeposits(10);

      await sock.sendMessage(jid, {
        text: templates.adminDepositList(deposits)
      });
      return;
    }

    if (command === 'withdrawals') {
      const withdrawals = withdrawalModule.getPendingWithdrawals(10);

      await sock.sendMessage(jid, {
        text: templates.adminWithdrawalList(withdrawals)
      });
      return;
    }

    if (command === 'banks') {
      const banks = bankService.getActiveBanks();

      await sock.sendMessage(jid, {
        text: templates.adminBankList(banks)
      });
      return;
    }

    if (command === 'deposit' && subCommand === 'delete' && idRaw) {
      const result = depositModule.softDeleteByAdmin(idRaw);
      if (!result.ok) {
        const msgText = result.reason === 'invalid_id'
          ? '⚠️ Invalid Deposit ID.'
          : templates.notFound('Deposit');
        await sock.sendMessage(jid, { text: msgText });
        return;
      }

      adminService.logAction(jid, 'deposit_delete', String(result.deposit.id), result.deposit.player_id || '');
      await sock.sendMessage(jid, {
        text: `🗑️ Deposit #${result.deposit.id} soft-deleted (hidden from lists; record preserved for audit).`
      });
      return;
    }

    if (
      command === 'deposit' &&
      (subCommand === 'approve' || subCommand === 'reject') &&
      idRaw
    ) {
      const reason = args.slice(3).join(' ').trim() || null;
      const result = depositModule.reviewByAdmin(idRaw, subCommand, reason);

      if (!result.ok) {
        if (result.reason === 'invalid_id') {
          await sock.sendMessage(jid, { text: '⚠️ Invalid Deposit ID.' });
        } else if (result.reason === 'not_found') {
          await sock.sendMessage(jid, { text: templates.notFound('Deposit') });
        } else if (result.reason === 'deleted') {
          await sock.sendMessage(jid, { text: `⚠️ Deposit #${idRaw} is deleted and cannot be updated.` });
        } else if (result.reason === 'invalid_state') {
          await sock.sendMessage(jid, {
            text: `⚠️ Deposit #${idRaw} is already ${result.currentStatus} and cannot be updated.`
          });
        }
        return;
      }

      adminService.logAction(
        jid,
        `deposit_${subCommand}`,
        String(result.deposit.id),
        result.reason ? `${result.deposit.player_id || ''} | reason: ${result.reason}` : result.deposit.player_id || ''
      );

      await sock
        .sendMessage(result.deposit.user_jid, {
          text: templates.userDepositStatus(result.deposit, result.status, result.reason, result.userLang)
        })
        .catch((e) => logger.warn({ err: e.message, userJid: result.deposit.user_jid }, 'User deposit notification failed'));

      await sock.sendMessage(jid, {
        text: templates.statusUpdated('Deposit', result.deposit.id, result.status, result.reason)
      });
      return;
    }

    if (
      command === 'withdraw' &&
      (subCommand === 'approve' || subCommand === 'reject') &&
      idRaw
    ) {
      const extra = args.slice(3).join(' ').trim() || null;
      const result = withdrawalModule.reviewByAdmin(idRaw, subCommand, extra, jid);

      if (!result.ok) {
        if (result.reason === 'invalid_id') {
          await sock.sendMessage(jid, { text: '⚠️ Invalid Withdrawal ID.' });
        } else if (result.reason === 'not_found') {
          await sock.sendMessage(jid, { text: templates.notFound('Withdrawal') });
        } else if (result.reason === 'invalid_state') {
          await sock.sendMessage(jid, {
            text: `⚠️ Withdrawal #${idRaw} is already ${result.currentStatus} and cannot be updated.`
          });
        }
        return;
      }

      adminService.logAction(
        jid,
        `withdraw_${subCommand}`,
        String(result.withdrawal.id),
        result.extra ? `${result.withdrawal.player_id} | ${result.extra}` : result.withdrawal.player_id
      );

      await sock
        .sendMessage(result.withdrawal.user_jid, {
          text: templates.userWithdrawStatus(result.withdrawal, result.status, result.extra, result.userLang)
        })
        .catch((e) => logger.warn({ err: e.message, userJid: result.withdrawal.user_jid }, 'User withdraw status send failed'));

      await sock.sendMessage(jid, {
        text: templates.statusUpdated('Withdrawal', result.withdrawal.id, result.status, result.extra)
      });
      return;
    }

    if (command === 'broadcast') {
      const message = args.slice(1).join(' ').trim();
      if (!message) {
        await sock.sendMessage(jid, {
          text: '⚠️ Usage: /admin broadcast <message>'
        });
        return;
      }

      const userJids = adminService.getAllUserJids() || [];
      let sent = 0;
      let failed = 0;

      await sock.sendMessage(jid, {
        text: `📢 Broadcasting to ${userJids.length} users (with anti-ban pacing)...`
      });

      for (const userJid of userJids) {
        try {
          await sock.sendMessage(userJid, { text: message });
          sent++;
        } catch (e) {
          failed++;
          logger.warn({ err: e.message, userJid }, 'broadcast send failed');
        }
        await new Promise((r) => setTimeout(r, _broadcastJitterMs()));
      }

      adminService.logAction(jid, 'broadcast', String(userJids.length), message.slice(0, 120));
      await sock.sendMessage(jid, { text: templates.broadcastResult(sent, failed) });
      return;
    }

    await sock.sendMessage(jid, {
      text: templates.adminHelp()
    });
  } catch (error) {
    logger.error({ err: error.message, stack: error.stack }, 'Admin command failed');

    await sock.sendMessage(jid, {
      text: templates.genericError()
    }).catch(() => {});
  }
}

module.exports = {
  handleAdminCommand
};
