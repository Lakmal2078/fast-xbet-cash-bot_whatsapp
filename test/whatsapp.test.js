const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  isViewOnceMessage,
  unwrapMessage,
  extractText,
  shouldIgnoreJid,
  resolveJid
} = require('../src/bot/messageUtils');

describe('WhatsApp / Baileys v7 Message Utils', () => {
  describe('unwrapMessage & extractText', () => {
    it('unwraps disappearing messages (ephemeralMessage) for text and images', () => {
      const ephemeralText = {
        ephemeralMessage: {
          message: { extendedTextMessage: { text: 'menu' } }
        }
      };
      assert.equal(extractText(ephemeralText), 'menu');

      const ephemeralImg = {
        ephemeralMessage: {
          message: { imageMessage: { caption: '1234567' } }
        }
      };
      const inner = unwrapMessage(ephemeralImg);
      assert.equal(inner.imageMessage.caption, '1234567');
    });

    it('unwraps documentWithCaptionMessage', () => {
      const wrapped = {
        documentWithCaptionMessage: {
          message: { documentMessage: { fileName: 'slip.pdf' } }
        }
      };
      assert.equal(unwrapMessage(wrapped).documentMessage.fileName, 'slip.pdf');
    });

    it('detects view-once messages including inside ephemeralMessage', () => {
      assert.equal(isViewOnceMessage({ viewOnceMessage: { message: {} } }), true);
      assert.equal(isViewOnceMessage({ imageMessage: { viewOnce: true } }), true);
      assert.equal(
        isViewOnceMessage({
          ephemeralMessage: { message: { viewOnceMessageV2: { message: {} } } }
        }),
        true
      );
      assert.equal(isViewOnceMessage({ conversation: 'hello' }), false);
    });
  });

  describe('shouldIgnoreJid', () => {
    it('ignores groups, broadcasts, and newsletters, but allows @s.whatsapp.net and @lid', () => {
      assert.equal(shouldIgnoreJid('120363012345@g.us'), true);
      assert.equal(shouldIgnoreJid('status@broadcast'), true);
      assert.equal(shouldIgnoreJid('12345@newsletter'), true);
      assert.equal(shouldIgnoreJid(''), true);

      assert.equal(shouldIgnoreJid('94776763093@s.whatsapp.net'), false);
      assert.equal(shouldIgnoreJid('145548338266338@lid'), false);
    });
  });

  describe('resolveJid', () => {
    it('prefers remoteJidAlt when remoteJid is @lid', async () => {
      const jid = await resolveJid({
        remoteJid: '145548338266338@lid',
        remoteJidAlt: '94765865387@s.whatsapp.net'
      });
      assert.equal(jid, '94765865387@s.whatsapp.net');
    });

    it('falls back to sock.signalRepository.lidMapping.getPNForLID when remoteJidAlt is absent', async () => {
      const fakeSock = {
        signalRepository: {
          lidMapping: {
            async getPNForLID(lid) {
              return lid === '145548338266338@lid' ? '94765865387:0@s.whatsapp.net' : null;
            }
          }
        }
      };
      const jid = await resolveJid({ remoteJid: '145548338266338@lid' }, fakeSock);
      assert.equal(jid, '94765865387@s.whatsapp.net');
    });

    it('returns raw @lid when no mapping exists, and returns normal @s.whatsapp.net unchanged', async () => {
      assert.equal(
        await resolveJid({ remoteJid: '145548338266338@lid' }),
        '145548338266338@lid'
      );
      assert.equal(
        await resolveJid({ remoteJid: '94776763093@s.whatsapp.net' }),
        '94776763093@s.whatsapp.net'
      );
    });
  });
});
