const Groq = require('groq-sdk');

const config = require('../config');
const logger = require('../utils/logger');
const { buildChatSystemPrompt, KNOWLEDGE_BASE } = require('./knowledgeBase');
const {
  aiSlipSchema,
  extractFromRawText,
  normalizeReference,
  maskAccountNumber,
  truncateForLog
} = require('../utils/helpers');

let groqInstance = null;

function getGroqClient() {
  if (!groqInstance) {
    if (!config.GROQ_API_KEY) {
      logger.warn('GROQ_API_KEY is missing in config.');
      return null;
    }
    groqInstance = new Groq({ apiKey: config.GROQ_API_KEY });
  }
  return groqInstance;
}

const EMPTY = {
  is_payment_related: false,
  bank_name: null,
  amount: null,
  currency: null,
  date_time: null,
  reference: null,
  sender: null,
  receiver: null,
  account_number: null,
  raw_text: null
};

// ═══════════════════════════════════════════════════════════
// VISION PROMPT
// ═══════════════════════════════════════════════════════════
const VISION_PROMPT = `You are a payment-receipt OCR assistant specialised in Sri Lankan banking and mobile payment apps.
The image may be a photo, a SCREENSHOT, a cropped image, or a photo of a screen.
NEVER reject an image because it is a screenshot, has black borders, or is slightly blurry.
Read EVERYTHING visible and extract payment / transfer details.

Sri Lankan apps and banks to recognise by their UI patterns:
- FriMi (Dialog Finance) — blue/green gradient, "FriMi" logo, shows "Transaction Successful", reference starts with "FRM"
- Genie (HNB) — orange theme, "Genie" logo, reference starts with "GEN" or shows "Transfer Successful"
- eZ Cash (Mobitel) — red/white theme, "eZ Cash" branding, "Transaction ID" field
- mCash (Dialog) — teal/blue theme, "mCash" branding
- Bank of Ceylon (BOC) — BOC logo, green/gold colors, shows "BOC Internet Banking" or "BOC Mobile"
- Sampath Bank — Sampath Vishwa app, blue header, "Transaction Reference" or "TXN"
- Commercial Bank — ComBank app, red theme, "Transaction Successful", "Reference No"
- People's Bank — People's Wave app, red/white, "Transfer Confirmation"
- Seylan Bank — blue wave logo, "Seylan Online Banking"
- Nations Trust Bank (NTB) — FriMi partner, "American Express" co-brand
- DFCC — DFCC Virtual Wallet, purple/blue theme
- LOLC Finance — LOLC branding, orange theme
- iPay — yellow/orange theme, "iPay" logo

Rules:
- is_payment_related = true if the image contains ANY bank, payment, transfer, deposit, receipt, transaction, balance, reference number, or money text. false ONLY for totally unrelated images.
- Extract every field you can see. If not visible, use null. NEVER invent values.
- Copy numbers, names and references EXACTLY as shown.
- Put ALL readable text verbatim into raw_text.

Return STRICT JSON only:
{
  "is_payment_related": true,
  "bank_name": "bank or app name or null",
  "amount": "amount exactly as shown e.g. LKR 1,000.00 or null",
  "currency": "LKR/USD/etc or null",
  "date_time": "date and/or time as shown or null",
  "reference": "transaction reference / receipt no / txn ref or null",
  "sender": "sender / From name or null",
  "receiver": "receiver / To name or null",
  "account_number": "account number or null",
  "raw_text": "all visible text verbatim"
}`;

const FRUSTRATION_KEYWORDS = [
  'scam', 'fraud', 'cheat', 'cheating', 'fake', 'lie', 'liar', 'thief', 'theft',
  'stolen', 'robbery', 'not received', 'never got', 'money missing', 'missing money',
  'still waiting', 'no response', 'useless', 'terrible', 'disgusting', 'pathetic',
  'complaint', 'report', 'police', 'sue', 'legal',
  'රවටා', 'රවටනවා', 'කොල්ල', 'ගත්තා', 'ගන්නවා', 'ආවේ නැහැ', 'ගිහිල්ල',
  'ආවේ නෑ', 'නෑ ආවේ', 'නෑ ගිය', 'වංචා', 'මාරු', 'හොරකම', 'නඩු',
  'ravata', 'kolla', 'wancha', 'hora', 'nadu', 'police'
];

const FALLBACK_REPLY_SI = `🙏 දැනට AI සේවාව තාවකාලිකව නොලැබේ. කරුණාකර "menu" ලෙස ටයිප් කර ප්‍රධාන menu ලබාගන්න, හෝ "7" ලෙස ටයිප් කර admin සමඟ සෘජුවම කතා කරන්න.`;
const FALLBACK_REPLY_EN = `🙏 AI service is temporarily unavailable. Please type "menu" to open the main menu, or "7" to contact an admin directly.`;

async function withRetry(fn, retries = 2) {
  let lastError;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
  throw lastError;
}

function checkImageQuality(buffer) {
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, reason: 'empty' };
  }

  const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
  const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  const isWebp = buffer.length >= 12 && buffer.slice(8, 12).toString('ascii') === 'WEBP';

  if (!isJpeg && !isPng && !isWebp) {
    return { ok: false, reason: 'unsupported_format' };
  }

  if (buffer.length < 3 * 1024) {
    return { ok: false, reason: 'too_small' };
  }

  return { ok: true };
}

function detectFrustration(text) {
  if (!text || typeof text !== 'string') return false;
  const lower = text.toLowerCase();
  return FRUSTRATION_KEYWORDS.some((kw) => lower.includes(kw.toLowerCase()));
}

async function analyzeSlipImage(base64Image) {
  const client = getGroqClient();
  if (!client) {
    return { ...EMPTY };
  }

  try {
    const response = await withRetry(() =>
      client.chat.completions.create({
        model: config.GROQ_VISION_MODEL || 'meta-llama/llama-4-scout-17b-16e-instruct',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: VISION_PROMPT },
              { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${base64Image}` } }
            ]
          }
        ],
        temperature: 0,
        response_format: { type: 'json_object' }
      })
    );

    const content = response.choices[0]?.message?.content || '{}';
    let parsed = {};
    try {
      parsed = JSON.parse(content);
    } catch (e) {
      logger.warn({ err: e.message }, 'Failed to parse JSON response from Vision API');
    }

    const validated = aiSlipSchema.safeParse(parsed);
    const ai = validated.success ? { ...EMPTY, ...validated.data } : { ...EMPTY };

    const fallback = extractFromRawText(ai.raw_text);
    if (!ai.amount && fallback.amount) ai.amount = fallback.amount;
    if (!ai.reference && fallback.reference) ai.reference = fallback.reference;
    if ((!ai.bank_name || ai.bank_name === 'null') && fallback.bank_name) ai.bank_name = fallback.bank_name;
    if (!ai.is_payment_related && (ai.amount || ai.reference || ai.bank_name)) ai.is_payment_related = true;
    ai.reference = normalizeReference(ai.reference);

    logger.info(
      {
        related: ai.is_payment_related,
        bank: ai.bank_name,
        amount: ai.amount,
        ref: ai.reference,
        account: maskAccountNumber(ai.account_number),
        raw_preview: truncateForLog(ai.raw_text, 60)
      },
      'Slip analysis result'
    );
    return ai;
  } catch (error) {
    logger.warn({ err: error.message, status: error.status }, 'AI slip analysis failed (continuing as manual review)');
    return { ...EMPTY };
  }
}

async function chatWithAI(userMessage, conversationHistory = [], lang = 'si', context = {}) {
  const client = getGroqClient();
  if (!client) {
    return lang === 'en' ? FALLBACK_REPLY_EN : FALLBACK_REPLY_SI;
  }

  try {
    let activeBanks = context?.activeBanks;
    if (!Array.isArray(activeBanks)) {
      try {
        const bankService = require('./bankService');
        activeBanks = bankService.getActiveBanks();
      } catch {
        activeBanks = [];
      }
    }

    const systemPrompt = buildChatSystemPrompt({
      lang,
      state: context?.state,
      activeBanks
    });

    const historySlice = Array.isArray(conversationHistory)
      ? conversationHistory.slice(-6)
      : [];

    const messages = [
      { role: 'system', content: systemPrompt },
      ...historySlice,
      { role: 'user', content: userMessage }
    ];

    const response = await withRetry(() =>
      client.chat.completions.create({
        model: config.GROQ_CHAT_MODEL || 'llama-3.1-8b-instant',
        messages,
        temperature: config.AI_TEMPERATURE ?? 0.6,
        max_tokens: config.AI_MAX_TOKENS ?? 350
      })
    );

    const reply = response.choices[0]?.message?.content?.trim();
    return reply || (lang === 'en' ? FALLBACK_REPLY_EN : FALLBACK_REPLY_SI);
  } catch (error) {
    logger.warn({ err: error.message }, 'Chat AI failed — returning hardcoded fallback');
    return lang === 'en' ? FALLBACK_REPLY_EN : FALLBACK_REPLY_SI;
  }
}

module.exports = {
  analyzeSlipImage,
  chatWithAI,
  checkImageQuality,
  detectFrustration,
  buildChatSystemPrompt,
  KNOWLEDGE_BASE
};