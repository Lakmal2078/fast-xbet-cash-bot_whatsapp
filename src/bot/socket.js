const fs = require('fs');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion
} = require('@whiskeysockets/baileys');
const qrcode = require('qrcode-terminal');

const config = require('../config');
const logger = require('../utils/logger');

const { registerMessageHandler } = require('./messageRouter');

// Known-stable Baileys version used when the network fetch fails.
// Update this when upgrading the @whiskeysockets/baileys package.
const FALLBACK_WA_VERSION = [2, 3000, 1023291690];
const MAX_RETRIES = 10;

let _activeSock = null;
let _reconnectTimer = null;
let _currentRetryCount = 0;
let _stopping = false;

function _cleanupSocket(sock) {
  if (!sock) return;
  try {
    sock.ev.removeAllListeners();
  } catch {
    // Ignore listener cleanup errors
  }
}

async function startBot() {
  _stopping = false;
  const backoffMs = Math.min(1000 * 2 ** _currentRetryCount, 30000);

  try {
    fs.mkdirSync(config.SESSION_DIR, { recursive: true });

    const { state, saveCreds } = await useMultiFileAuthState(config.SESSION_DIR);

    // ── WhatsApp protocol version ─────────────────────────────────────────
    let version = FALLBACK_WA_VERSION;
    try {
      const result = await fetchLatestBaileysVersion();
      if (Array.isArray(result.version) && result.version.length === 3) {
        version = result.version;
        logger.info({ version }, 'Fetched latest WA version');
      } else {
        logger.warn('fetchLatestBaileysVersion returned unexpected shape — using fallback');
      }
    } catch (err) {
      logger.warn(
        { err: err.message, fallback: FALLBACK_WA_VERSION },
        'Could not fetch WA version — using fallback'
      );
    }

    _cleanupSocket(_activeSock);

    const sock = makeWASocket({
      auth: state,
      version,
      printQRInTerminal: false,
      syncFullHistory: false,
      browser: ['Mac OS', 'Chrome', '121.0.0'],
      generateHighQualityLinkPreview: false,
      markOnlineOnConnect: false,
      defaultQueryTimeoutMs: 60000,
      connectTimeoutMs: 60000,
      keepAliveIntervalMs: 30000
    });

    _activeSock = sock;

    sock.ev.on('creds.update', saveCreds);

    // ═══════════════════════════════════════════════════
    // PAIRING CODE — same phone එකෙන් pair කරන්න
    // ═══════════════════════════════════════════════════
    let pairingRequested = false;

    sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
      if (qr) {
        console.log('\n📱 QR Code (වෙන device එකකින් scan කරන්න පුළුවන්):\n');
        qrcode.generate(qr, { small: true });
      }

      if (
        !pairingRequested &&
        !state.creds?.registered &&
        config.PAIRING_PHONE_NUMBER &&
        qr
      ) {
        pairingRequested = true;

        await new Promise((r) => setTimeout(r, 2500));

        try {
          const rawCode = await sock.requestPairingCode(config.PAIRING_PHONE_NUMBER);
          const formatted = rawCode.match(/.{1,4}/g)?.join('-') || rawCode;

          console.log('\n' + '═'.repeat(45));
          console.log('🔑  PAIRING CODE (same phone එකෙන් enter කරන්න)');
          console.log('═'.repeat(45));
          console.log('\n        ➜   ' + formatted + '   ⬅\n');
          console.log('═'.repeat(45));
          console.log('\n📲 දැන් ඔබගේ phone එකේම WhatsApp වලට යන්න:');
          console.log('   1. WhatsApp → ⋮ (menu) → Linked Devices');
          console.log('   2. "Link a Device" tap කරන්න');
          console.log('   3. "Link with phone number instead" තෝරන්න');
          console.log('   4. ඉහත code එක type කරන්න: ' + formatted);
          console.log('\n⏱️  Code එක මිනිත්තු කිහිපයක් වලංගුයි.\n');
        } catch (err) {
          logger.error({ err: err.message }, 'Pairing code request failed');
          pairingRequested = false;
        }
      }

      if (connection === 'close') {
        if (_stopping) return;

        const statusCode = lastDisconnect?.error?.output?.statusCode;

        if (statusCode === DisconnectReason.loggedOut) {
          logger.error('Logged out. Run: rm -rf ./session && npm start');
          return;
        }

        if (_currentRetryCount >= MAX_RETRIES) {
          logger.error('Max reconnection attempts reached.');
          process.exit(1);
        }

        _currentRetryCount += 1;
        const nextDelayMs = Math.min(1000 * 2 ** (_currentRetryCount - 1), 30000);
        logger.warn(`Reconnecting... attempt ${_currentRetryCount}/${MAX_RETRIES}`);

        _cleanupSocket(sock);
        if (_reconnectTimer) clearTimeout(_reconnectTimer);
        _reconnectTimer = setTimeout(() => {
          _reconnectTimer = null;
          startBot();
        }, nextDelayMs);
      }

      if (connection === 'open') {
        _currentRetryCount = 0;
        logger.info('✅ WhatsApp bot connected successfully');
      }
    });

    registerMessageHandler(sock);
  } catch (error) {
    logger.error({ err: error.message }, 'Bot startup error');

    if (!_stopping && _currentRetryCount < MAX_RETRIES) {
      _currentRetryCount += 1;
      if (_reconnectTimer) clearTimeout(_reconnectTimer);
      _reconnectTimer = setTimeout(() => {
        _reconnectTimer = null;
        startBot();
      }, backoffMs);
    } else if (!_stopping) {
      process.exit(1);
    }
  }
}

/**
 * Gracefully close the active WhatsApp socket WITHOUT logging out,
 * preserving the linked session in SESSION_DIR across restarts.
 */
async function stopBot() {
  _stopping = true;
  if (_reconnectTimer) {
    clearTimeout(_reconnectTimer);
    _reconnectTimer = null;
  }

  if (_activeSock) {
    const sock = _activeSock;
    _activeSock = null;
    _cleanupSocket(sock);
    try {
      if (typeof sock.end === 'function') {
        sock.end(undefined);
      } else {
        sock.ws?.close();
      }
    } catch {
      sock.ws?.close();
    }
  }
}

module.exports = { startBot, stopBot };
