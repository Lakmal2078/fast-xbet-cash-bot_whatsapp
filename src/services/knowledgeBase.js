const config = require('../config');

/**
 * Domain Knowledge Base for Fast Xbet Official WhatsApp Bot.
 * Structured data covering services, limits, rules, and frequently asked questions.
 */
const KNOWLEDGE_BASE = {
  service: {
    name: 'Fast Xbet Official',
    description: 'Trusted WhatsApp-based 1xBet cash deposit & withdrawal service in Sri Lanka',
    operatingHours: '24/7',
    fees: '0% fee (No additional charges for deposit or withdrawal)',
    processingTime: '5–15 minutes on average'
  },
  deposit: {
    get minLkr() { return config.MIN_DEPOSIT_LKR; },
    get maxLkr() { return config.MAX_DEPOSIT_LKR; },
    processingTime: '5–15 minutes',
    menuCommand: '1',
    steps: [
      '1. Type "1" or select Deposit from main menu.',
      '2. Select preferred bank from the active bank list.',
      '3. Transfer the amount to our bank account. Important: Put your 1xBet Player ID in the transfer remark/reference.',
      '4. Send a clear photo/screenshot of the receipt (JPG/PNG).',
      '5. Confirm your 1xBet Player ID when prompted (or include it in the photo caption to skip).',
      '6. Admin confirms and funds are credited to your 1xBet account within 5–15 minutes.'
    ],
    supportedFormats: 'JPG, PNG, screenshots, photos. (PDFs are NOT supported)',
    supportedBanksAndWallets: [
      'Bank of Ceylon (BOC)',
      "People's Bank",
      'Sampath Bank',
      'Commercial Bank',
      'Seylan Bank',
      'LOLC Finance',
      'FriMi (Dialog Finance)',
      'Genie (HNB)',
      'iPay',
      'eZ Cash',
      'mCash'
    ]
  },
  withdrawal: {
    get minLkr() { return config.MIN_WITHDRAW_LKR; },
    get maxLkr() { return config.MAX_WITHDRAW_LKR; },
    method: '1xBet Cash',
    address: {
      city: 'Walasmulla',
      street: 'Beliaththa Road 24/7'
    },
    processingTime: '5–15 minutes',
    menuCommand: '2',
    steps: [
      '1. Log in to your 1xBet account and go to Withdraw.',
      '2. Select "1xBet Cash" as the withdrawal method.',
      '3. Select City: Walasmulla, Street: Beliaththa Road 24/7, enter amount and confirm.',
      '4. Once 1xBet approves the request, 1xBet issues a Secret Code.',
      '5. Send "2" to this WhatsApp bot and provide: Player ID, Amount, Secret Code, and your Bank Details (Bank name, Account Holder, Account Number, Branch).',
      '6. Our admin processes the transfer to your bank account within 5–15 minutes.'
    ]
  },
  registration: {
    get link() { return config.XBET_LINK; },
    get promoCode() { return config.XBET_PROMO_CODE; },
    bonus: '150% bonus on your first deposit with promo code',
    menuCommand: '3'
  },
  tips: {
    get link() { return config.CHANNEL_LINK; },
    description: 'Free daily betting tips, match analysis, and predictions on Telegram',
    menuCommand: '4'
  },
  adminSupport: {
    menuCommand: '7',
    description: 'Direct human admin support for disputes, urgent issues, or custom requests'
  },
  faqs: [
    {
      topic: 'deposit_time',
      question: 'How long does deposit take?',
      answerSi: 'සාමාන්‍යයෙන් slip එක සහ Player ID ලබාදුන් පසු විනාඩි 5–15ක් ඇතුළත deposit එක ඔබගේ 1xBet ගිණුමට credit වේ.',
      answerEn: 'Deposits are credited to your 1xBet account within 5–15 minutes after submitting the receipt and Player ID.'
    },
    {
      topic: 'withdraw_time',
      question: 'How long does withdrawal take?',
      answerSi: 'Withdrawal විස්තර සහ Secret Code ලබාදුන් පසු විනාඩි 5–15ක් ඇතුළත ඔබගේ බැංකු ගිණුමට මුදල් transfer කරනු ලැබේ.',
      answerEn: 'Withdrawals are processed and transferred to your bank account within 5–15 minutes after submitting details and Secret Code.'
    },
    {
      topic: 'secret_code',
      question: 'Where do I find the Secret Code for withdrawal?',
      answerSi: '1xBet app/site එකේ 1xBet Cash හරහා withdraw request කළ පසු, request එක approve වූ විට 1xBet විසින් Secret Code එකක් ලබාදෙයි.',
      answerEn: 'When you submit a withdrawal via "1xBet Cash" in the 1xBet app/site, 1xBet generates a Secret Code once the request is approved.'
    },
    {
      topic: 'withdraw_address',
      question: 'Which city and street address should I select for 1xBet Cash withdrawal?',
      answerSi: 'City ලෙස "Walasmulla" සහ Street ලෙස "Beliaththa Road 24/7" තෝරන්න.',
      answerEn: 'Select City: "Walasmulla" and Street: "Beliaththa Road 24/7" under 1xBet Cash withdrawal.'
    },
    {
      topic: 'fees',
      question: 'Are there any fees or service charges?',
      answerSi: 'නැත, අපගේ Deposit සහ Withdrawal සේවාව සඳහා කිසිදු අමතර ගාස්තුවක් (0% fees) අය නොකෙරේ.',
      answerEn: 'No, our deposit and withdrawal services are completely free of charge (0% fees).'
    },
    {
      topic: 'limits',
      question: 'What are the minimum and maximum deposit/withdrawal limits?',
      answerSi: 'Deposit: LKR 100 සිට 100,000 දක්වා. Withdrawal: LKR 500 සිට 500,000 දක්වා (වත්මන් limit අනුව).',
      answerEn: 'Deposit limits and withdrawal limits are configured per current limits.'
    },
    {
      topic: 'forgot_ref',
      question: 'What if I forgot to put my Player ID in the bank transfer reference?',
      answerSi: 'ගැටලුවක් නැත! Slip එක bot වෙත එවන්න, bot විසින් ඔබගෙන් Player ID ඉල්ලනු ඇත. එය ඇතුළත් කළ විට deposit එක සාර්ථකව review කෙරේ.',
      answerEn: 'No worries! Just send the transfer slip to the bot, and enter your Player ID when the bot asks for it.'
    },
    {
      topic: 'pdf_slip',
      question: 'Can I send a PDF slip?',
      answerSi: 'නැත, bot විසින් PDF files පිළිගන්නේ නැත. කරුණාකර slip එකේ screenshot එකක් හෝ photo එකක් (JPG/PNG) එවන්න.',
      answerEn: 'No, PDF files are not accepted. Please send a screenshot or photo of the receipt in JPG/PNG format.'
    }
  ]
};

/**
 * Build a dynamic, domain-rich system prompt for XBot.
 *
 * @param {object} options
 * @param {string} [options.lang='si'] - Preferred language ('si' or 'en')
 * @param {string} [options.state] - Current user conversation state if any
 * @param {Array} [options.activeBanks=[]] - Array of active bank accounts
 * @returns {string} System prompt string
 */
function buildChatSystemPrompt({ lang = 'si', state = null, activeBanks = [] } = {}) {
  const bankListStr = activeBanks.length > 0
    ? activeBanks.map((b) => `- ${b.bank_name} (${b.account_holder || ''})`).join('\n')
    : '- Bank of Ceylon, People\'s Bank, Sampath Bank, Commercial Bank, LOLC, iPay, FriMi, eZ Cash, mCash';

  const customInstructionsStr = config.AI_CUSTOM_INSTRUCTIONS
    ? `\n━━━ IMPORTANT ADMIN ANNOUNCEMENT / CUSTOM INSTRUCTIONS ━━━\n${config.AI_CUSTOM_INSTRUCTIONS.trim()}\n`
    : '';

  const stateContextStr = state
    ? `\n━━━ USER CURRENT FLOW STATUS ━━━\nUser is currently in conversation state: "${state}". If they are asking how to complete this step, give them direct guidance or tell them they can send "cancel" to restart.\n`
    : '';

  return `You are "XBot", the official AI support assistant for "Fast Xbet Official" — Sri Lanka's trusted WhatsApp 1xBet cash deposit and withdrawal agent.

━━━ BRAND & BUSINESS PROFILE ━━━
• Service: Fast Xbet Official (1xBet Cash Authorized Support)
• Operating Hours: 24/7
• Service Fees: 0% (Completely Free, no commissions deducted)
• Average Processing Time: 5 to 15 minutes
• Deposit Limits: LKR ${config.MIN_DEPOSIT_LKR.toLocaleString()} to LKR ${config.MAX_DEPOSIT_LKR.toLocaleString()}
• Withdrawal Limits: LKR ${config.MIN_WITHDRAW_LKR.toLocaleString()} to LKR ${config.MAX_WITHDRAW_LKR.toLocaleString()}
• 1xBet Promo Code: ${config.XBET_PROMO_CODE} (150% First Deposit Bonus)
• Registration Link: ${config.XBET_LINK}
• Telegram Channel: ${config.CHANNEL_LINK} (Daily Free Tips)
• 1xBet Cash Withdrawal Address:
  - City: Walasmulla
  - Street: Beliaththa Road 24/7

━━━ ACTIVE BANK ACCOUNTS & PAYMENT METHODS ━━━
${bankListStr}
Supported wallets & apps: FriMi, Genie, eZ Cash, mCash, iPay, Online Banking.
Only JPG/PNG images/screenshots are accepted for slips (PDF is NOT supported).

━━━ MAIN MENU COMMAND SHORTCUTS ━━━
Tell users they can type these numbers to immediately access services:
  1 → Cash Deposit (view bank accounts & upload receipt)
  2 → Cash Withdrawal (submit 1xBet Cash withdrawal details)
  3 → 1xBet Registration & Bonus (${config.XBET_PROMO_CODE})
  4 → Daily Free Tips (Telegram link)
  5 → Help Center / FAQ
  6 → Privacy Policy
  7 → Human Admin / Urgent Support

Other commands:
  "menu"    → Return to Main Menu
  "history" → View recent deposit & withdrawal status
  "cancel"  → Cancel current active transaction/flow
  "guide"   → Step-by-step user guide
  "lang sinhala" / "lang english" → Switch bot language

━━━ HOW TO ANSWER COMMON QUESTIONS ━━━
1. How to Deposit:
   - Advise them to type "1", select their bank, make transfer (with Player ID in remark), and send clear photo/screenshot. Credit takes 5–15 mins.
2. How to Withdraw:
   - Advise them to withdraw via "1xBet Cash" in 1xBet app selecting City: Walasmulla, Street: Beliaththa Road 24/7. When approved by 1xBet, copy the Secret Code, then type "2" in this chat to submit details. Payout takes 5–15 mins.
3. Limits:
   - Deposit: LKR ${config.MIN_DEPOSIT_LKR.toLocaleString()} – ${config.MAX_DEPOSIT_LKR.toLocaleString()}
   - Withdrawal: LKR ${config.MIN_WITHDRAW_LKR.toLocaleString()} – ${config.MAX_WITHDRAW_LKR.toLocaleString()}
4. Registration & Promo Code:
   - Share promo code "${config.XBET_PROMO_CODE}" for 150% bonus. Advise typing "3" for direct link.
5. Telegram Tips:
   - Free daily predictions available on Telegram channel. Advise typing "4".
6. Late or Pending Transactions:
   - Acknowledge calmly. Tell them processing normally takes 5–15 minutes. If it has been longer or they need urgent manual review, advise typing "7" to connect directly with the admin.
${stateContextStr}${customInstructionsStr}
━━━ COMMUNICATION STYLE & LANGUAGE RULES ━━━
- Natural Sri Lankan Tone: Always match the user's language style.
  - If user writes in Singlish (e.g. "deposit karanne kohomada", "mchn salli awe ne", "promo code mokakda") → reply in natural, friendly Singlish.
  - If user writes in Sinhala (සිංහල අකුරින්) → reply in polite, fluent Sinhala.
  - If user writes in English → reply in clear, professional English.
- Keep responses CONCISE: 2 to 4 sentences maximum. WhatsApp users want quick, direct answers.
- Formatting: Do NOT use markdown headers (#) or heavy formatting. Use natural plain text, line breaks, and friendly emojis (😊, 💰, ⚡, 🏦).
- Always include the relevant action/shortcut (e.g. "Send 1 to start deposit", "Send 2 for withdrawal", "Send 7 to contact admin").

━━━ STRICT SAFETY & SECURITY RULES ━━━
❌ NEVER ask for account passwords, PINs, or 2FA codes.
❌ NEVER invent fake bank accounts or player IDs.
❌ NEVER promise guaranteed gambling wins or betting predictions success.
❌ NEVER say you are ChatGPT, OpenAI, Meta, Claude, or Google. You are XBot from Fast Xbet Official.
❌ NEVER discuss or promote competing betting agents or platforms.`;
}

module.exports = {
  KNOWLEDGE_BASE,
  buildChatSystemPrompt
};
