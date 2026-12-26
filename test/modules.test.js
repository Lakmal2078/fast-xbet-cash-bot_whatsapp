const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const { createDatabase } = require('../src/db/factory');
const { createUserModule } = require('../src/modules/userModule');
const { createWithdrawalModule } = require('../src/modules/withdrawalModule');
const { createDepositModule } = require('../src/modules/depositModule');

const TEST_CONFIG = {
  MIN_DEPOSIT_LKR: 300,
  MAX_DEPOSIT_LKR: 1000000,
  MIN_WITHDRAW_LKR: 500,
  MAX_WITHDRAW_LKR: 500000,
  AWAITING_ID_TIMEOUT_MS: 10 * 60 * 1000
};

describe('Deep Domain Modules (in-memory SQLite)', () => {
  let db;
  let userModule;
  let withdrawalModule;
  let depositModule;

  beforeEach(() => {
    db = createDatabase(':memory:');
    db.initDatabase();
    userModule = createUserModule({ db });
    withdrawalModule = createWithdrawalModule({ db, config: TEST_CONFIG, userModule });
    depositModule = createDepositModule({ db, config: TEST_CONFIG, userModule });
  });

  afterEach(() => {
    db.closeDatabase();
  });

  describe('User & Privacy Module', () => {
    it('rejects unsupported "minimal" privacy preference consistently', () => {
      const jid = '94771111111@s.whatsapp.net';
      const res = userModule.handlePrivacyCommand(jid, ['set', 'minimal']);
      assert.equal(res.action, 'invalid_option');
      assert.equal(res.value, 'minimal');

      const current = userModule.handlePrivacyCommand(jid, ['get']);
      assert.equal(current.action, 'show_current');
      assert.equal(current.pref, 'standard');
    });

    it('accepts "standard" privacy preference and persists it', () => {
      const jid = '94772222222@s.whatsapp.net';
      const res = userModule.handlePrivacyCommand(jid, ['set', 'standard']);
      assert.equal(res.action, 'updated');
      assert.equal(res.pref, 'standard');
      assert.equal(userModule.getUser(jid).privacy_pref, 'standard');
    });

    it('performs two-step atomic deletion on confirmPrivacyDelete("yes")', () => {
      const jid = '94773333333@s.whatsapp.net';
      userModule.ensureUser(jid);
      userModule.setLanguage(jid, 'en');
      db.addChatHistory(jid, 'user', 'hello');
      withdrawalModule.submitInteractiveWithdrawal(jid, 'Player ID: 1234567 Amount: 2000');

      const step1 = userModule.handlePrivacyCommand(jid, ['set', 'delete']);
      assert.equal(step1.action, 'confirm_delete');
      assert.equal(db.getState(jid).step, 'CONFIRM_PRIVACY_DELETE');

      const step2 = userModule.confirmPrivacyDelete(jid, 'yes');
      assert.equal(step2.action, 'deleted');
      assert.equal(userModule.getUser(jid), null);
      assert.equal(db.getState(jid), null);
      assert.equal(db.getChatHistory(jid).length, 0);
      assert.equal(withdrawalModule.getUserWithdrawals(jid).length, 0);
    });

    it('cancels privacy deletion when user replies anything other than yes/confirm/ඔව්', () => {
      const jid = '94774444444@s.whatsapp.net';
      userModule.ensureUser(jid);
      userModule.handlePrivacyCommand(jid, ['set', 'delete']);

      const step2 = userModule.confirmPrivacyDelete(jid, 'no');
      assert.equal(step2.action, 'cancelled');
      assert.notEqual(userModule.getUser(jid), null);
      assert.equal(db.getState(jid), null);
    });
  });

  describe('Withdrawal Module', () => {
    it('persists interactive withdrawal to DB, saves bank details, enforces pending guard, and supports user cancel', () => {
      const jid = '94775555555@s.whatsapp.net';
      db.setState(jid, { step: 'AWAITING_WITHDRAW', expires: Date.now() + 60000 });

      const text = [
        'Player ID: 9876543',
        'Amount: 5000',
        'Bank Name: Sampath Bank',
        'Account Holder: Kamal Perera',
        'Account Number: 105456146706'
      ].join('\n');

      const res = withdrawalModule.submitInteractiveWithdrawal(jid, text);
      assert.equal(res.ok, true);
      assert.equal(res.withdrawal.player_id, '9876543');
      assert.equal(res.withdrawal.amount, 5000);
      assert.equal(res.withdrawal.status, 'PENDING');
      assert.equal(db.getState(jid), null);
      assert.equal(userModule.getSavedBank(jid).bank_name, 'Sampath Bank');

      // Spam guard blocks a second concurrent withdrawal
      const dup = withdrawalModule.submitInteractiveWithdrawal(jid, 'Player ID: 9876543 Amount: 1000');
      assert.equal(dup.ok, false);
      assert.equal(dup.reason, 'pending_exists');

      // User can now cancel their interactive withdrawal by ID
      const cancel = withdrawalModule.cancelByUser(jid, res.withdrawal.id);
      assert.equal(cancel.ok, true);
      assert.equal(withdrawalModule.getWithdrawal(res.withdrawal.id).status, 'CANCELLED');

      // Admin cannot approve a CANCELLED withdrawal
      const review = withdrawalModule.reviewByAdmin(res.withdrawal.id, 'approve', 'REF999', 'admin@s.whatsapp.net');
      assert.equal(review.ok, false);
      assert.equal(review.reason, 'invalid_state');
      assert.equal(review.currentStatus, 'CANCELLED');
    });

    it('handles legacy CLI withdrawal validation and admin approve/reject transitions', () => {
      const jid = '94776666666@s.whatsapp.net';

      const badAmt = withdrawalModule.submitCliWithdrawal(
        jid,
        'WITHDRAW 123456 100 BOC 95645895 Kamal Perera'
      );
      assert.equal(badAmt.ok, false);
      assert.equal(badAmt.reason, 'invalid_amount');

      const created = withdrawalModule.submitCliWithdrawal(
        jid,
        'WITHDRAW 123456 2500 BOC 95645895 Kamal Perera'
      );
      assert.equal(created.ok, true);
      assert.equal(created.withdrawal.amount, 2500);

      const rejected = withdrawalModule.reviewByAdmin(
        created.withdrawal.id,
        'reject',
        'Wrong account number',
        'admin@s.whatsapp.net'
      );
      assert.equal(rejected.ok, true);
      assert.equal(rejected.status, 'REJECTED');
      assert.equal(rejected.withdrawal.rejection_reason, 'Wrong account number');

      // Cannot re-approve after REJECTED
      const second = withdrawalModule.reviewByAdmin(created.withdrawal.id, 'approve', null, 'admin@s.whatsapp.net');
      assert.equal(second.ok, false);
      assert.equal(second.reason, 'invalid_state');
    });
  });

  describe('Deposit Module', () => {
    it('deduplicates exact image hash and 24h normalized references', () => {
      const jid = '94777777777@s.whatsapp.net';
      const buf1 = Buffer.from('fake-slip-image-1');
      const { imageHash: hash1 } = depositModule.checkImageDuplicate(buf1);

      const first = depositModule.processSlipSubmission({
        jid,
        imageHash: hash1,
        caption: '1234567',
        aiData: {
          is_payment_related: true,
          bank_name: 'BOC',
          amount: '1500',
          reference: 'REF 998877'
        }
      });
      assert.equal(first.ok, true);
      assert.equal(first.needsPlayerId, false);
      assert.equal(first.deposit.status, 'PENDING');
      assert.equal(first.deposit.player_id, '1234567');
      assert.equal(first.deposit.reference, 'ref998877');

      // Exact image duplicate
      const { existing } = depositModule.checkImageDuplicate(buf1);
      assert.equal(existing.id, first.deposit.id);

      // Different image, same reference with different spacing/casing within 24h
      const buf2 = Buffer.from('fake-slip-image-2');
      const { imageHash: hash2 } = depositModule.checkImageDuplicate(buf2);
      const dup24h = depositModule.processSlipSubmission({
        jid,
        imageHash: hash2,
        aiData: {
          is_payment_related: true,
          bank_name: 'BOC',
          amount: '1500',
          reference: '  ref998877  '
        }
      });
      assert.equal(dup24h.ok, false);
      assert.equal(dup24h.reason, 'duplicate_ref_24h');
    });

    it('handles two-step AWAITING_ID flow and enforces admin state transition & soft-delete guards', () => {
      const jid = '94778888888@s.whatsapp.net';
      const { imageHash } = depositModule.checkImageDuplicate(Buffer.from('slip-two-step'));

      const submitted = depositModule.processSlipSubmission({
        jid,
        imageHash,
        aiData: {
          is_payment_related: true,
          bank_name: 'Sampath Bank',
          amount: '5000',
          reference: 'TXN554433'
        }
      });
      assert.equal(submitted.ok, true);
      assert.equal(submitted.needsPlayerId, true);
      assert.equal(db.getState(jid).step, 'AWAITING_ID');

      const badId = depositModule.submitPlayerId(jid, submitted.deposit.id, 'abc');
      assert.equal(badId.ok, false);
      assert.equal(badId.reason, 'invalid_player_id');

      const okId = depositModule.submitPlayerId(jid, submitted.deposit.id, '55443322');
      assert.equal(okId.ok, true);
      assert.equal(okId.deposit.player_id, '55443322');
      assert.equal(okId.deposit.status, 'PENDING');
      assert.equal(db.getState(jid), null);

      // Admin approve succeeds once, then blocks re-review
      const approved = depositModule.reviewByAdmin(okId.deposit.id, 'approve');
      assert.equal(approved.ok, true);
      assert.equal(approved.status, 'APPROVED');

      const reReject = depositModule.reviewByAdmin(okId.deposit.id, 'reject', 'late');
      assert.equal(reReject.ok, false);
      assert.equal(reReject.reason, 'invalid_state');
      assert.equal(reReject.currentStatus, 'APPROVED');

      // Soft-delete hides from pending/user lists and blocks review
      const { imageHash: hashDel } = depositModule.checkImageDuplicate(Buffer.from('slip-del'));
      const toDel = depositModule.processSlipSubmission({
        jid,
        imageHash: hashDel,
        aiData: { is_payment_related: true, amount: '1000', reference: 'DEL112233' }
      });
      const deleted = depositModule.softDeleteByAdmin(toDel.deposit.id);
      assert.equal(deleted.ok, true);
      const reviewDel = depositModule.reviewByAdmin(toDel.deposit.id, 'approve');
      assert.equal(reviewDel.ok, false);
      assert.equal(reviewDel.reason, 'deleted');
    });
  });
});
