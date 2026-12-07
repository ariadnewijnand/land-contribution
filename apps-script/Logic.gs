/**
 * Pure rules for the Meteornek contributions app.
 * No spreadsheet and no network calls. Apps Script and the Node tests both use this file.
 * You do not need to edit it.
 */

var START_MONTH = '2026-08';
var FORBIDDEN_SPREADSHEET_ID = 'YOUR_ORIGINAL_LAND_SHEET_ID';
var DEFAULT_FX = '0.0605';
var DEFAULT_MAX_AUTH_AGE_SECONDS = 86400;
var MAX_AUTH_FUTURE_SKEW_SECONDS = 30;
var MAX_PAYMENT_CENTS = 10000000;
var MAX_TARGET_CENTS = 100000000;
var MAX_ZAR_CENTS = 10000000000;

function publicErrorMessage(err) {
  var message = err && err.message ? String(err.message) : String(err || '');
  message = message.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!message) return 'Something went wrong. Please try again.';
  if (/BOT_TOKEN|bearer\s+[A-Za-z0-9._\-]+|ya29\.|xox[a-z]-/i.test(message)) {
    return 'Something went wrong. Please try again.';
  }
  if (message.length > 180) message = message.slice(0, 180).trim();
  return message;
}

function assertSpreadsheetAllowed(spreadsheetId) {
  if (String(spreadsheetId) === FORBIDDEN_SPREADSHEET_ID) {
    return {
      ok: false,
      error: 'forbidden_sheet',
      message: 'This script is bound to the original spreadsheet. Make a new Google Sheet and put the script there. Nothing was changed.'
    };
  }
  return { ok: true };
}

function hmacSha256Bytes_(key, message) {
  if (typeof nodeCrypto !== 'undefined' && nodeCrypto.createHmac) {
    var keyBuf = typeof key === 'string' ? Buffer.from(key, 'utf8') : Buffer.from(key);
    return Array.prototype.slice.call(
      nodeCrypto.createHmac('sha256', keyBuf).update(String(message), 'utf8').digest()
    );
  }
  if (typeof Utilities !== 'undefined' && Utilities.computeHmacSha256Signature) {
    var sig;
    if (typeof key === 'string') {
      sig = Utilities.computeHmacSha256Signature(String(message), key, Utilities.Charset.UTF_8);
    } else {
      var keyBytes = [];
      for (var k = 0; k < key.length; k++) { var v = key[k] & 255; keyBytes.push(v > 127 ? v - 256 : v); }
      var msgBytes = Utilities.newBlob(String(message)).getBytes();
      sig = Utilities.computeHmacSha256Signature(msgBytes, keyBytes);
    }
    var out = [];
    for (var i = 0; i < sig.length; i++) out.push((sig[i] + 256) % 256);
    return out;
  }
  throw new Error('HMAC unavailable');
}

function bytesToHex_(bytes) {
  var hex = '';
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i] & 255;
    hex += (b < 16 ? '0' : '') + b.toString(16);
  }
  return hex;
}

function timingSafeEqualString_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  var len = Math.max(a.length, b.length);
  var diff = a.length === b.length ? 0 : 1;
  for (var i = 0; i < len; i++) {
    var ca = i < a.length ? a.charCodeAt(i) : 0;
    var cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

function parseInitPairs_(initData) {
  if (typeof initData !== 'string' || initData.length === 0) {
    return { ok: false, error: 'missing' };
  }
  if (initData.length > 10000) return { ok: false, error: 'malformed' };
  var parts = initData.split('&');
  if (parts.length > 30) return { ok: false, error: 'malformed' };
  var map = {};
  for (var i = 0; i < parts.length; i++) {
    var part = parts[i];
    if (!part) return { ok: false, error: 'malformed' };
    var eq = part.indexOf('=');
    if (eq <= 0) return { ok: false, error: 'malformed' };
    var key;
    var value;
    try {
      key = decodeURIComponent(part.slice(0, eq).replace(/\+/g, ' '));
      value = decodeURIComponent(part.slice(eq + 1).replace(/\+/g, ' '));
    } catch (err) {
      return { ok: false, error: 'malformed' };
    }
    if (!key) return { ok: false, error: 'malformed' };
    if (Object.prototype.hasOwnProperty.call(map, key)) {
      return { ok: false, error: 'duplicate' };
    }
    map[key] = value;
  }
  return { ok: true, map: map };
}

function verifyTelegramInitData(initData, botToken, options) {
  options = options || {};
  if (typeof botToken !== 'string' || botToken.length < 10) {
    return { ok: false, error: 'server_not_configured' };
  }
  var parsed = parseInitPairs_(initData);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  var map = parsed.map;
  if (!Object.prototype.hasOwnProperty.call(map, 'hash')) {
    return { ok: false, error: 'missing_hash' };
  }
  if (!/^[0-9a-f]{64}$/.test(map.hash)) return { ok: false, error: 'bad_hash' };

  var keys = [];
  for (var key in map) {
    if (Object.prototype.hasOwnProperty.call(map, key) && key !== 'hash') keys.push(key);
  }
  keys.sort();
  var check = [];
  for (var i = 0; i < keys.length; i++) check.push(keys[i] + '=' + map[keys[i]]);
  var dataCheckString = check.join('\n');

  var secret = hmacSha256Bytes_('WebAppData', botToken);
  var digest = bytesToHex_(hmacSha256Bytes_(secret, dataCheckString));
  if (!timingSafeEqualString_(digest, map.hash)) {
    return { ok: false, error: 'bad_signature' };
  }

  if (!map.auth_date || !/^\d{10,12}$/.test(map.auth_date)) {
    return { ok: false, error: 'bad_auth_date' };
  }
  var authDate = Number(map.auth_date);
  var now = options.now != null ? Number(options.now) : Math.floor(Date.now() / 1000);
  var maxAge = options.maxAgeSeconds != null ? Number(options.maxAgeSeconds) : DEFAULT_MAX_AUTH_AGE_SECONDS;
  var skew = options.maxFutureSkewSeconds != null ? Number(options.maxFutureSkewSeconds) : MAX_AUTH_FUTURE_SKEW_SECONDS;
  if (authDate > now + skew) return { ok: false, error: 'future_auth' };
  if (now - authDate > maxAge) return { ok: false, error: 'stale_auth' };

  if (!map.user) return { ok: false, error: 'missing_user' };
  var user;
  try {
    user = JSON.parse(map.user);
  } catch (err) {
    return { ok: false, error: 'malformed_user' };
  }
  if (!user || typeof user !== 'object' || Array.isArray(user)) {
    return { ok: false, error: 'malformed_user' };
  }
  if (typeof user.id !== 'number' || !Number.isSafeInteger(user.id) || user.id <= 0) {
    return { ok: false, error: 'malformed_user' };
  }

  return {
    ok: true,
    authDate: authDate,
    user: {
      id: user.id,
      username: typeof user.username === 'string' ? user.username.slice(0, 64) : '',
      first_name: typeof user.first_name === 'string' ? user.first_name.slice(0, 64) : '',
      last_name: typeof user.last_name === 'string' ? user.last_name.slice(0, 64) : ''
    }
  };
}

function extractInitData(telegramInitData, locationHash) {
  if (typeof telegramInitData === 'string' && telegramInitData.indexOf('hash=') !== -1) {
    return telegramInitData;
  }
  var hash = String(locationHash || '');
  if (hash.charAt(0) === '#') hash = hash.slice(1);
  if (!hash) return '';
  var parts = hash.split('&');
  for (var i = 0; i < parts.length; i++) {
    var eq = parts[i].indexOf('=');
    if (eq <= 0) continue;
    var key;
    try {
      key = decodeURIComponent(parts[i].slice(0, eq).replace(/\+/g, ' '));
    } catch (err) {
      continue;
    }
    if (key !== 'tgWebAppData') continue;
    try {
      return decodeURIComponent(parts[i].slice(eq + 1).replace(/\+/g, ' '));
    } catch (err2) {
      return '';
    }
  }
  return '';
}

function parseRate(rateStr) {
  var match = String(rateStr == null ? '' : rateStr).trim().match(/^(\d+)(?:\.(\d{1,8}))?$/);
  if (!match) return { ok: false, error: 'bad_rate' };
  var whole = match[1];
  var fracRaw = match[2] || '';
  var frac = fracRaw.replace(/0+$/, '');
  var wholeNorm = whole.replace(/^0+/, '');
  if (!wholeNorm) wholeNorm = '0';
  var normalized = frac ? wholeNorm + '.' + frac : wholeNorm;
  if (normalized === '0') return { ok: false, error: 'bad_rate' };
  var places = fracRaw.length;
  var den = places ? Math.pow(10, places) : 1;
  var num = Number(whole) * den + (fracRaw ? Number(fracRaw) : 0);
  if (!Number.isSafeInteger(num) || num <= 0) return { ok: false, error: 'bad_rate' };
  if (num > 10 * den) return { ok: false, error: 'bad_rate' };
  return { ok: true, normalized: normalized, num: num, den: den };
}

function divRoundHalfUp_(numer, denom) {
  return Math.floor((numer + Math.floor(denom / 2)) / denom);
}

function zarCentsToUsdCents(zarCents, rateStr) {
  var rate = parseRate(rateStr);
  if (!rate.ok) return rate;
  if (typeof zarCents !== 'number' || !Number.isSafeInteger(zarCents) || zarCents < 0) {
    return { ok: false, error: 'bad_amount' };
  }
  var numer = zarCents * rate.num;
  if (!Number.isSafeInteger(numer)) return { ok: false, error: 'bad_amount' };
  return { ok: true, cents: divRoundHalfUp_(numer, rate.den) };
}

function usdCentsToZarCents(usdCents, rateStr) {
  var rate = parseRate(rateStr);
  if (!rate.ok) return rate;
  if (typeof usdCents !== 'number' || !Number.isSafeInteger(usdCents) || usdCents < 0) {
    return { ok: false, error: 'bad_amount' };
  }
  var numer = usdCents * rate.den;
  if (!Number.isSafeInteger(numer)) return { ok: false, error: 'bad_amount' };
  return { ok: true, cents: divRoundHalfUp_(numer, rate.num) };
}

function normalizeLedgerType(value, fallback) {
  var raw = String(value == null ? '' : value).trim().toLowerCase();
  if (raw === 'transfer' || raw === 'transfer to company account') return 'transfer';
  if (raw === 'direct' || raw === 'paid directly by ari' || raw === 'direct payment') return 'direct';
  return fallback || '';
}

function ledgerTypeLabel(type) {
  return type === 'direct' ? 'Paid directly by Ari' : 'Transfer to company account';
}

// v18.8: one rand-path conversion for received, outflow, and still-to-transfer.
function companyPosition(receivedUsdCents, outflowZarCents, fx) {
  var receivedUsd = (typeof receivedUsdCents === 'number' && Number.isSafeInteger(receivedUsdCents) && receivedUsdCents >= 0)
    ? receivedUsdCents
    : 0;
  var outflowZar = (typeof outflowZarCents === 'number' && Number.isSafeInteger(outflowZarCents))
    ? outflowZarCents
    : 0;
  var receivedZar = usdCentsToZarCents(receivedUsd, fx);
  var receivedZarCents = receivedZar.ok ? receivedZar.cents : 0;
  var outflowUsd = outflowZar >= 0 ? zarCentsToUsdCents(outflowZar, fx) : { ok: false };
  var stillZarCents = receivedZarCents - outflowZar;
  var stillUsd = zarCentsToUsdCents(Math.abs(stillZarCents), fx);
  return {
    receivedUsdCents: receivedUsd,
    receivedZarCents: receivedZarCents,
    outflowZarCents: outflowZar,
    outflowUsdCents: outflowUsd.ok ? outflowUsd.cents : 0,
    stillZarCents: stillZarCents,
    stillUsdCents: stillUsd.ok ? stillUsd.cents : 0,
    ahead: stillZarCents < 0
  };
}


// v18.9: receipt photos for costs paid directly by Ari.
// v18.10: when Ari has paid out more than came in, the Company card shows Owed to Ari.
// v18.10 also tracks an optional transfer fee paid by Ari on each transfer (default €18).
var DEFAULT_TRANSFER_FEE_EUR = 18;
var DEFAULT_EUR_TO_ZAR = '18.8569';
var MAX_FEE_EUR_CENTS = 20000;
var MAX_EUR_ZAR_RATE = 100;

function parseZarPerEurRate(rateStr) {
  var match = String(rateStr == null ? '' : rateStr).trim().match(/^(\d+)(?:\.(\d{1,8}))?$/);
  if (!match) return { ok: false, error: 'bad_rate' };
  var whole = match[1];
  var fracRaw = match[2] || '';
  var den = fracRaw.length ? Math.pow(10, fracRaw.length) : 1;
  var num = Number(whole) * den + (fracRaw ? Number(fracRaw) : 0);
  if (!Number.isSafeInteger(num) || num <= 0) return { ok: false, error: 'bad_rate' };
  if (num > MAX_EUR_ZAR_RATE * den) return { ok: false, error: 'bad_rate' };
  var frac = fracRaw.replace(/0+$/, '');
  var wholeNorm = whole.replace(/^0+/, '') || '0';
  var normalized = frac ? wholeNorm + '.' + frac : wholeNorm;
  if (normalized === '0') return { ok: false, error: 'bad_rate' };
  return { ok: true, normalized: normalized, num: num, den: den };
}

function parseFeeEurToCents(input, allowEmpty) {
  var raw = String(input == null ? '' : input).trim();
  if (!raw) return allowEmpty ? { ok: true, empty: true, cents: 0 } : { ok: false, error: 'bad_amount' };
  raw = raw.replace(/^€\s*/, '');
  return parseMoneyToCents(raw, MAX_FEE_EUR_CENTS, true);
}

function eurCentsToZarCents(eurCents, rateStr) {
  var rate = parseZarPerEurRate(rateStr);
  if (!rate.ok) return rate;
  if (typeof eurCents !== 'number' || !Number.isSafeInteger(eurCents) || eurCents < 0) {
    return { ok: false, error: 'bad_amount' };
  }
  var numer = eurCents * rate.num;
  if (!Number.isSafeInteger(numer)) return { ok: false, error: 'bad_amount' };
  return { ok: true, cents: divRoundHalfUp_(numer, rate.den) };
}

function resolveTransferFee(input, options) {
  options = options || {};
  var isTransfer = options.entryType === 'transfer';
  if (!isTransfer) return { ok: true, feeEurCents: 0, feeZarCents: 0 };
  var rate = options.eurToZar || DEFAULT_EUR_TO_ZAR;
  var rawEur = input && (input.feeEur != null ? input.feeEur : input.fee_eur);
  var rawZar = input && (input.feeZar != null ? input.feeZar : (input.fee_zar != null ? input.fee_zar : input.feeZarCents));
  var eur = parseFeeEurToCents(rawEur, true);
  if (!eur.ok) return { ok: false, error: 'bad_fee', message: 'Enter the transfer fee in euros, or 0 if there was no fee.' };
  var zarEmpty = rawZar == null || String(rawZar).trim() === '';
  var zar;
  if (zarEmpty) {
    zar = { ok: true, empty: true, cents: 0 };
  } else if (typeof rawZar === 'number' && Number.isSafeInteger(rawZar)) {
    zar = { ok: true, cents: rawZar };
  } else {
    zar = parseMoneyToCents(rawZar, MAX_ZAR_CENTS, true);
  }
  if (!zar.ok) return { ok: false, error: 'bad_fee', message: 'Enter the transfer fee in rand, or 0 if there was no fee.' };
  if (eur.empty && zar.empty) {
    if (options.isNew) {
      var defEur = (typeof options.defaultFeeEurCents === 'number' ? options.defaultFeeEurCents : DEFAULT_TRANSFER_FEE_EUR * 100);
      var converted = eurCentsToZarCents(defEur, rate);
      if (!converted.ok) return { ok: false, error: 'bad_fee', message: 'The euro-to-rand rate could not be used.' };
      return { ok: true, feeEurCents: defEur, feeZarCents: converted.cents };
    }
    return {
      ok: true,
      feeEurCents: options.existing && options.existing.feeEurCents || 0,
      feeZarCents: options.existing && options.existing.feeZarCents || 0
    };
  }
  var feeEurCents = eur.empty ? 0 : eur.cents;
  var feeZarCents = zar.empty ? 0 : zar.cents;
  if (zar.empty && feeEurCents > 0) {
    var made = eurCentsToZarCents(feeEurCents, rate);
    if (!made.ok) return { ok: false, error: 'bad_fee', message: 'The euro-to-rand rate could not be used.' };
    feeZarCents = made.cents;
  }
  return { ok: true, feeEurCents: feeEurCents, feeZarCents: feeZarCents };
}

var MAX_RECEIPT_BYTES = 2 * 1024 * 1024;
var RECEIPTS_FOLDER_NAME = 'Land Contribution receipts';
var RECEIPTS_FOLDER_SETTING = 'receipts_folder_id';

function receiptFileName(ledgerId, date) {
  var id = String(ledgerId || '').replace(/[^A-Za-z0-9_-]/g, '');
  var day = String(date || '').replace(/[^0-9-]/g, '');
  if (!id) return '';
  return 'receipt_' + id + (day ? '_' + day : '') + '.jpg';
}

function parseReceiptImage(input) {
  var raw = String(input == null ? '' : input).trim();
  if (!raw) return { ok: false, error: 'bad_image', message: 'Choose a photo of the receipt.' };
  var payload = raw;
  var mime = 'image/jpeg';
  var data = raw.match(/^data:([A-Za-z0-9.+-]+\/[A-Za-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (data) {
    mime = data[1].toLowerCase();
    payload = data[2];
  } else if (raw.indexOf('data:') === 0) {
    return { ok: false, error: 'bad_image', message: 'Please send a photo of the receipt.' };
  }
  payload = payload.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload) || payload.length < 32) {
    return { ok: false, error: 'bad_image', message: 'That photo could not be read.' };
  }
  if (mime !== 'image/jpeg' && mime !== 'image/jpg') {
    return { ok: false, error: 'bad_image', message: 'Please send a photo of the receipt.' };
  }
  var bytes = Math.floor(payload.length * 3 / 4);
  if (payload.slice(-2) === '==') bytes -= 2;
  else if (payload.slice(-1) === '=') bytes -= 1;
  if (bytes > MAX_RECEIPT_BYTES) {
    return { ok: false, error: 'too_large', message: 'That photo is too large. Try a smaller picture.' };
  }
  return { ok: true, base64: payload, mimeType: 'image/jpeg', byteLength: bytes };
}

var MAX_SPLIT_SHARES = 10;
var MAX_SPLIT_NOTE_CHARS = 240;

function joinEnglishList(parts) {
  if (!parts || !parts.length) return '';
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return parts[0] + ' and ' + parts[1];
  return parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];
}

function formatSplitPayerNote(sharesWithNames) {
  var parts = [];
  for (var i = 0; i < (sharesWithNames || []).length; i++) {
    parts.push(formatUsd(sharesWithNames[i].amountUsdCents) + ' for ' + sharesWithNames[i].name);
  }
  return 'Includes ' + joinEnglishList(parts);
}

function formatSplitChildNote(payerName, otherName) {
  return 'Paid by ' + payerName + ' for ' + otherName;
}

function composeSplitPayerNote(splitSentence, existingNote) {
  var existing = cleanText(existingNote || '', 140);
  if (!existing) return cleanText(splitSentence, MAX_SPLIT_NOTE_CHARS);
  var room = MAX_SPLIT_NOTE_CHARS - splitSentence.length - 2;
  if (room <= 0) return cleanText(splitSentence, MAX_SPLIT_NOTE_CHARS);
  if (existing.length > room) existing = existing.slice(0, room).trim();
  return splitSentence + '. ' + existing;
}

function normalizeShareList(raw) {
  if (raw == null || raw === '') return [];
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch (e) { return []; }
  }
  if (Object.prototype.toString.call(raw) === '[object Array]') return raw;
  if (typeof raw === 'object' && (raw.personId || raw.amountUsd || raw.amountUsdCents)) return [raw];
  if (typeof raw === 'object') {
    var out = [];
    var i = 0;
    while (raw[i] != null) {
      out.push(raw[i]);
      i++;
    }
    return out;
  }
  return [];
}

function parseSplitShares(totalCents, rawShares) {
  rawShares = normalizeShareList(rawShares);
  if (!rawShares.length) {
    return { ok: false, error: 'bad_split', message: 'Choose who the extra amount is for, and an amount greater than zero.' };
  }
  if (rawShares.length > MAX_SPLIT_SHARES) {
    return { ok: false, error: 'bad_split', message: 'You can split a payment across at most ' + MAX_SPLIT_SHARES + ' people.' };
  }
  if (typeof totalCents !== 'number' || !Number.isSafeInteger(totalCents) || totalCents <= 0) {
    return { ok: false, error: 'bad_amount', message: 'That payment total is not valid.' };
  }
  var seen = {};
  var shares = [];
  var allocated = 0;
  for (var i = 0; i < rawShares.length; i++) {
    var raw = rawShares[i] || {};
    var personId = cleanText(raw.personId || '', 40);
    if (!personId) return { ok: false, error: 'bad_split', message: 'Choose a person for each share.' };
    if (seen[personId]) return { ok: false, error: 'bad_split', message: 'Use each person only once.' };
    seen[personId] = true;
    var amount;
    if (Number.isSafeInteger(raw.amountUsdCents)) {
      if (raw.amountUsdCents <= 0 || raw.amountUsdCents > MAX_PAYMENT_CENTS) {
        return { ok: false, error: 'bad_amount', message: 'Enter an amount greater than zero for each person.' };
      }
      amount = { ok: true, cents: raw.amountUsdCents };
    } else {
      var amountInput = raw.amountUsd != null ? raw.amountUsd : raw.amount;
      amount = parseUsdToCents(amountInput, { maxCents: MAX_PAYMENT_CENTS });
    }
    if (!amount.ok || amount.cents <= 0) {
      return { ok: false, error: 'bad_amount', message: 'Enter an amount greater than zero for each person.' };
    }
    if (amount.cents >= totalCents) {
      return { ok: false, error: 'bad_amount', message: 'The amount for someone else must be less than the payment total.' };
    }
    allocated += amount.cents;
    shares.push({ personId: personId, amountUsdCents: amount.cents });
  }
  if (allocated <= 0 || allocated >= totalCents) {
    return { ok: false, error: 'bad_amount', message: 'The amount for someone else must be greater than zero and less than the payment total.' };
  }
  return { ok: true, shares: shares, remainderCents: totalCents - allocated };
}

function parseMoneyToCents(input, maxCents, allowZero) {
  var raw = String(input == null ? '' : input).trim();
  raw = raw.replace(/^[Rr$]\s*/, '').replace(/\s/g, '');
  if (/^\d+,\d{1,2}$/.test(raw)) raw = raw.replace(',', '.');
  raw = raw.replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return { ok: false, error: 'bad_amount' };
  var parts = raw.split('.');
  var whole = Number(parts[0]);
  var frac = parts[1] || '';
  if (frac.length === 1) frac += '0';
  if (!frac) frac = '00';
  if (!Number.isSafeInteger(whole)) return { ok: false, error: 'bad_amount' };
  var cents = whole * 100 + Number(frac);
  if (!Number.isSafeInteger(cents) || cents < 0 || cents > maxCents) {
    return { ok: false, error: 'bad_amount' };
  }
  if (cents === 0 && !allowZero) return { ok: false, error: 'bad_amount' };
  return { ok: true, cents: cents };
}

function parseUsdToCents(input, opts) {
  opts = opts || {};
  return parseMoneyToCents(input, opts.maxCents || MAX_PAYMENT_CENTS, !!opts.allowZero);
}

function parseZarToCents(input) {
  return parseMoneyToCents(input, MAX_ZAR_CENTS, false);
}

function formatMoney(cents, symbol) {
  var neg = cents < 0;
  var abs = Math.abs(Math.round(cents));
  var whole = Math.floor(abs / 100);
  var frac = String(abs % 100);
  if (frac.length < 2) frac = '0' + frac;
  var grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (neg ? '-' : '') + symbol + grouped + '.' + frac;
}

function formatUsd(cents) {
  return formatMoney(cents, '$');
}

function formatZar(cents) {
  return formatMoney(cents, 'R');
}

function sheetSafeText(value) {
  if (value == null) return '';
  var text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) return "'" + text;
  return text;
}

function cleanText(value, maxLen) {
  var text = String(value == null ? '' : value);
  text = text.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (text.length > maxLen) text = text.slice(0, maxLen).trim();
  return text;
}

function isMonthKey(value) {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

function isTrackedMonth(value) {
  return isMonthKey(value) && value >= START_MONTH;
}

function isValidDateOnly(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  var year = Number(value.slice(0, 4));
  var month = Number(value.slice(5, 7));
  var day = Number(value.slice(8, 10));
  var date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function labelForMonth(monthKey) {
  var names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var year = Number(monthKey.slice(0, 4));
  var month = Number(monthKey.slice(5, 7));
  return names[month - 1] + ' ' + year;
}

function formatDateOnly(iso) {
  var names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return Number(iso.slice(8, 10)) + ' ' + names[Number(iso.slice(5, 7)) - 1] + ' ' + iso.slice(0, 4);
}

function sastToday(nowMs) {
  var parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Johannesburg',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date(nowMs));
  var bag = {};
  for (var i = 0; i < parts.length; i++) bag[parts[i].type] = parts[i].value;
  return bag.year + '-' + bag.month + '-' + bag.day;
}

// January 2027 is selectable from 30 Nov 2026, before the usual 28 December open.
var EARLY_OPEN_MONTH = '2027-01';

function monthKeyOf(item) {
  if (item == null) return '';
  return typeof item === 'string' ? String(item) : String(item.monthKey || '');
}

function nextMonthKey(monthKey) {
  if (!isMonthKey(monthKey)) return '';
  var year = Number(monthKey.slice(0, 4));
  var month = Number(monthKey.slice(5, 7)) + 1;
  if (month > 12) {
    month = 1;
    year += 1;
  }
  return year + '-' + (month < 10 ? '0' : '') + month;
}

function monthKeyDelta(fromKey, toKey) {
  if (!isMonthKey(fromKey) || !isMonthKey(toKey)) return 0;
  return (Number(toKey.slice(0, 4)) * 12 + Number(toKey.slice(5, 7))) -
    (Number(fromKey.slice(0, 4)) * 12 + Number(fromKey.slice(5, 7)));
}

function shiftIsoDateByMonths(dateStr, deltaMonths) {
  if (!isValidDateOnly(dateStr)) return dateStr || '';
  var delta = Number(deltaMonths) || 0;
  var year = Number(dateStr.slice(0, 4));
  var month = Number(dateStr.slice(5, 7)) + delta;
  var day = Number(dateStr.slice(8, 10));
  while (month > 12) {
    month -= 12;
    year += 1;
  }
  while (month < 1) {
    month += 12;
    year -= 1;
  }
  var last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > last) day = last;
  return year + '-' + (month < 10 ? '0' : '') + month + '-' + (day < 10 ? '0' : '') + day;
}

function instalmentsForMonth(instalments, fromKey, toKey) {
  var delta = monthKeyDelta(fromKey, toKey);
  var src = instalments || [];
  var out = [];
  for (var i = 0; i < src.length; i++) {
    out.push({
      amountUsdCents: src[i].amountUsdCents,
      due: shiftIsoDateByMonths(src[i].due, delta)
    });
  }
  return out;
}

function requiredThroughMonthKey(todayStr) {
  var dayStr = String(todayStr || '');
  var calendarMonth = dayStr.slice(0, 7);
  if (!isMonthKey(calendarMonth)) return EARLY_OPEN_MONTH;
  var day = Number(dayStr.slice(8, 10));
  var required = day >= 28 ? nextMonthKey(calendarMonth) : calendarMonth;
  if (EARLY_OPEN_MONTH && EARLY_OPEN_MONTH > required) return EARLY_OPEN_MONTH;
  return required;
}

function defaultMonthKey(months, todayStr) {
  if (!months || !months.length) return '';
  var dayStr = String(todayStr || '');
  var calendarMonth = dayStr.slice(0, 7);
  var day = Number(dayStr.slice(8, 10));
  var preferred = calendarMonth;
  if (day >= 28) preferred = nextMonthKey(calendarMonth);
  var keys = [];
  var i, key;
  for (i = 0; i < months.length; i++) {
    key = monthKeyOf(months[i]);
    if (key) keys.push(key);
  }
  if (!keys.length) return '';
  for (i = 0; i < keys.length; i++) {
    if (keys[i] === preferred) return preferred;
  }
  var fallback = '';
  for (i = 0; i < keys.length; i++) {
    if (keys[i] <= calendarMonth && keys[i] > fallback) fallback = keys[i];
  }
  if (fallback) return fallback;
  keys.sort();
  return keys[0];
}

function formatSast(isoOrMs) {
  var parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Johannesburg',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  }).formatToParts(new Date(isoOrMs));
  var bag = {};
  for (var i = 0; i < parts.length; i++) {
    if (parts[i].type !== 'literal') bag[parts[i].type] = parts[i].value;
  }
  return bag.day + ' ' + bag.month + ' ' + bag.year + ', ' + bag.hour + ':' + bag.minute + ' ' + String(bag.dayPeriod || '').toUpperCase();
}

function progressPercent(receivedCents, targetCents) {
  if (!targetCents || targetCents <= 0) return 0;
  var pct = (receivedCents / targetCents) * 100;
  if (pct < 0) pct = 0;
  return Math.round(pct * 10) / 10;
}

function personMonthFigures(obligationCents, payments) {
  var confirmed = [];
  var pending = [];
  for (var i = 0; i < payments.length; i++) {
    if (payments[i].status === 'confirmed') confirmed.push(payments[i]);
    else if (payments[i].status === 'pending') pending.push(payments[i]);
  }
  confirmed.sort(function (a, b) {
    if (a.paidOn !== b.paidOn) return a.paidOn < b.paidOn ? -1 : 1;
    if (a.id === b.id) return 0;
    return a.id < b.id ? -1 : 1;
  });
  var sum = 0;
  for (var c = 0; c < confirmed.length; c++) sum += confirmed[c].amountUsdCents;
  var pendingSum = 0;
  for (var p = 0; p < pending.length; p++) pendingSum += pending[p].amountUsdCents;
  var outstanding = obligationCents - sum;
  if (outstanding < 0) outstanding = 0;
  var extra = sum - obligationCents;
  if (extra < 0) extra = 0;
  var kind = 'none';
  if (confirmed.length === 1 && obligationCents > 0 && sum >= obligationCents) kind = 'transfer';
  else if (confirmed.length >= 1) kind = 'instalments';
  return {
    confirmed: confirmed,
    pending: pending,
    confirmedUsdCents: sum,
    pendingUsdCents: pendingSum,
    outstandingUsdCents: outstanding,
    extraUsdCents: extra,
    paidInFull: obligationCents > 0 && sum >= obligationCents,
    kind: kind
  };
}

// v18.3: Unassigned is the month target minus the sum of personal obligations (hidden at 0).
function summarizeMonth(rows, targetCents) {
  var received = 0;
  var outstanding = 0;
  var extra = 0;
  var obligations = 0;
  var full = 0;
  var counted = 0;
  for (var i = 0; i < rows.length; i++) {
    received += rows[i].confirmedUsdCents;
    outstanding += rows[i].outstandingUsdCents;
    extra += rows[i].extraUsdCents;
    obligations += rows[i].obligationUsdCents;
    if (rows[i].obligationUsdCents > 0) {
      counted += 1;
      if (rows[i].paidInFull) full += 1;
    }
  }
  var target = targetCents > 0 ? targetCents : obligations;
  var unassigned = target - obligations;
  if (unassigned < 0) unassigned = 0;
  return {
    receivedUsdCents: received,
    outstandingUsdCents: outstanding,
    extraUsdCents: extra,
    obligationUsdCents: obligations,
    unassignedUsdCents: unassigned,
    stillToCollectUsdCents: outstanding + unassigned,
    targetUsdCents: target,
    paidInFull: full,
    peopleCount: counted,
    progressPercent: progressPercent(received, target)
  };
}

function sumConfirmedSince(payments, startMonth) {
  var total = 0;
  for (var i = 0; i < payments.length; i++) {
    var payment = payments[i];
    if (payment.status !== 'confirmed') continue;
    if (payment.monthKey < startMonth) continue;
    total += payment.amountUsdCents;
  }
  return total;
}

function parseCsvLine(line) {
  var out = [];
  var cur = '';
  var inQuotes = false;
  for (var i = 0; i < line.length; i++) {
    var ch = line.charAt(i);
    if (inQuotes) {
      if (ch === '"') {
        if (line.charAt(i + 1) === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function importFail_(lineNo, message) {
  return { ok: false, error: 'import', message: 'Line ' + lineNo + ': ' + message };
}

function checkImportHeaders_(section, headers, lineNo) {
  var spec = {
    people: { required: ['id', 'name', 'active'], optional: ['joined_month'] },
    months: {
      required: ['month', 'label', 'target_usd', 'per_person_usd'],
      optional: ['i1_usd', 'i1_due', 'i2_usd', 'i2_due', 'i3_usd', 'i3_due']
    },
    obligations: { required: ['person_id', 'month', 'amount_usd'], optional: [] },
    payments: {
      required: ['id', 'person_id', 'month', 'amount_usd', 'paid_on'],
      optional: ['note']
    },
    company: { required: ['id', 'date', 'description', 'zar'], optional: ['month', 'type'] },
    links: { required: ['person_id', 'telegram_user_id'], optional: [] }
  }[section];
  var allowed = {};
  var i;
  for (i = 0; i < spec.required.length; i++) allowed[spec.required[i]] = true;
  for (i = 0; i < spec.optional.length; i++) allowed[spec.optional[i]] = true;
  for (i = 0; i < headers.length; i++) {
    var name = headers[i];
    if (!name) return importFail_(lineNo, 'There is a blank column heading.');
    if (section === 'people' && /note|comment|private/i.test(name)) {
      return importFail_(lineNo, 'The Notes column is private and is not imported. Delete that column and try again.');
    }
    if (!allowed[name]) {
      return importFail_(lineNo, 'Unexpected column "' + name + '". Remove it and try again.');
    }
  }
  for (i = 0; i < spec.required.length; i++) {
    if (headers.indexOf(spec.required[i]) === -1) {
      return importFail_(lineNo, 'Missing column ' + spec.required[i] + '.');
    }
  }
  return null;
}

function looksLikeTotalRow_(value) {
  return /^(total|subtotal|grand total|carry|carry forward|balance|sum)$/i.test(String(value || '').trim());
}

function parseImportText(text) {
  if (typeof text !== 'string' || !text.trim()) {
    return { ok: false, error: 'import', message: 'The import is empty.' };
  }
  if (text.length > 500000) {
    return { ok: false, error: 'import', message: 'That import is too long.' };
  }
  var lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  var section = '';
  var headers = null;
  var result = { people: [], months: [], obligations: [], payments: [], company: [], links: [] };
  var seen = {};

  function takeId(lineNo, id) {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) {
      return importFail_(lineNo, 'Ids can use letters, numbers, _ and - only.');
    }
    if (seen[id]) return importFail_(lineNo, 'The id ' + id + ' is used more than once.');
    seen[id] = true;
    return null;
  }

  for (var i = 0; i < lines.length; i++) {
    var lineNo = i + 1;
    var trimmed = lines[i].trim();
    if (!trimmed || trimmed.charAt(0) === '#') continue;
    var sectionMatch = trimmed.match(/^\[([a-zA-Z]+)\]$/);
    if (sectionMatch) {
      section = sectionMatch[1].toLowerCase();
      headers = null;
      if (['people', 'months', 'obligations', 'payments', 'company', 'links'].indexOf(section) === -1) {
        return importFail_(lineNo, 'Unknown section [' + section + '].');
      }
      continue;
    }
    if (!section) return importFail_(lineNo, 'Add a section such as [people] before this row.');
    var cols = parseCsvLine(lines[i]);
    if (!headers) {
      headers = [];
      for (var h = 0; h < cols.length; h++) headers.push(cols[h].toLowerCase());
      var headerError = checkImportHeaders_(section, headers, lineNo);
      if (headerError) return headerError;
      continue;
    }
    if (cols.length === 1 && cols[0] === '') continue;
    var row = {};
    for (var c = 0; c < headers.length; c++) row[headers[c]] = cols[c] != null ? cols[c] : '';

    if (section === 'people') {
      if (looksLikeTotalRow_(row.name) || looksLikeTotalRow_(row.id)) {
        return importFail_(lineNo, 'That looks like a totals row, not a person. Delete it.');
      }
      var idError = takeId(lineNo, row.id);
      if (idError) return idError;
      var name = cleanText(row.name, 60);
      if (name.length < 2 || /^[=+\-@]/.test(name)) {
        return importFail_(lineNo, 'Enter a normal name.');
      }
      var active = parseYesNo_(row.active);
      if (active == null) return importFail_(lineNo, 'Active should be yes or no.');
      var joined = row.joined_month ? row.joined_month : START_MONTH;
      if (!isTrackedMonth(joined)) return importFail_(lineNo, 'joined_month must be Aug 2026 or later, written 2026-08.');
      result.people.push({ id: row.id, name: name, active: active, joinedMonth: joined, line: lineNo });
    } else if (section === 'months') {
      if (!isTrackedMonth(row.month)) return importFail_(lineNo, 'Month must look like 2026-08 and be Aug 2026 or later.');
      var label = cleanText(row.label, 40) || labelForMonth(row.month);
      var target = parseUsdToCents(row.target_usd, { maxCents: MAX_TARGET_CENTS });
      var per = parseUsdToCents(row.per_person_usd, { maxCents: MAX_PAYMENT_CENTS });
      if (!target.ok || !per.ok) return importFail_(lineNo, 'Check the target and per-person amounts.');
      var instalments = [];
      for (var n = 1; n <= 3; n++) {
        var amountRaw = row['i' + n + '_usd'] || '';
        var dueRaw = row['i' + n + '_due'] || '';
        if (!String(amountRaw).trim() && !String(dueRaw).trim()) continue;
        var inst = parseUsdToCents(amountRaw, { maxCents: MAX_PAYMENT_CENTS });
        if (!inst.ok || !isValidDateOnly(dueRaw)) {
          return importFail_(lineNo, 'Instalment ' + n + ' needs an amount and a due date.');
        }
        instalments.push({ amountUsdCents: inst.cents, due: dueRaw });
      }
      result.months.push({
        monthKey: row.month,
        label: label,
        targetUsdCents: target.cents,
        perPersonUsdCents: per.cents,
        instalments: instalments,
        line: lineNo
      });
    } else if (section === 'obligations') {
      if (looksLikeTotalRow_(row.person_id)) {
        return importFail_(lineNo, 'That looks like a totals row. Delete it.');
      }
      if (!isTrackedMonth(row.month)) return importFail_(lineNo, 'Month must look like 2026-08.');
      var obligationAmount = parseUsdToCents(row.amount_usd, { maxCents: MAX_PAYMENT_CENTS, allowZero: true });
      if (!obligationAmount.ok) return importFail_(lineNo, 'Check the amount.');
      result.obligations.push({
        personId: row.person_id,
        monthKey: row.month,
        amountUsdCents: obligationAmount.cents,
        line: lineNo
      });
    } else if (section === 'payments') {
      if (looksLikeTotalRow_(row.person_id) || looksLikeTotalRow_(row.id)) {
        return importFail_(lineNo, 'That looks like a totals row, not a payment. Delete it.');
      }
      var paymentIdError = takeId(lineNo, row.id);
      if (paymentIdError) return paymentIdError;
      if (!isTrackedMonth(row.month)) return importFail_(lineNo, 'Month must look like 2026-08.');
      var paid = parseUsdToCents(row.amount_usd, { maxCents: MAX_PAYMENT_CENTS });
      if (!paid.ok) return importFail_(lineNo, 'Check the amount.');
      if (row.paid_on && !isValidDateOnly(row.paid_on)) return importFail_(lineNo, 'paid_on must look like 2026-08-05, or be left blank when the date was not recorded.');
      result.payments.push({
        id: row.id,
        personId: row.person_id,
        monthKey: row.month,
        amountUsdCents: paid.cents,
        paidOn: row.paid_on || '',
        note: cleanText(row.note || '', 140),
        line: lineNo
      });
    } else if (section === 'company') {
      var companyIdError = takeId(lineNo, row.id);
      if (companyIdError) return companyIdError;
      var description = cleanText(row.description, 160);
      if (description.length < 2) return importFail_(lineNo, 'Add a description.');
      if (row.date && !isValidDateOnly(row.date)) return importFail_(lineNo, 'Date must look like 2026-08-12, or be left blank when it was not recorded.');
      var zar = parseZarToCents(row.zar);
      if (!zar.ok) return importFail_(lineNo, 'Check the rand amount.');
      var companyMonth = row.month ? row.month : (row.date ? row.date.slice(0, 7) : '');
      if (!row.date && !row.month) return importFail_(lineNo, 'A company line with no date needs a month, like 2026-08.');
      if (!isTrackedMonth(companyMonth)) return importFail_(lineNo, 'Month must be Aug 2026 or later.');
      var companyType = '';
      if (row.type != null && String(row.type).trim()) {
        companyType = normalizeLedgerType(row.type);
        if (!companyType) return importFail_(lineNo, 'Type must be Transfer to company account or Paid directly by Ari.');
      }
      result.company.push({
        id: row.id,
        date: row.date,
        description: description,
        zarCents: zar.cents,
        monthKey: companyMonth,
        entryType: companyType || 'transfer',
        line: lineNo
      });
    } else if (section === 'links') {
      if (!/^[1-9]\d{0,19}$/.test(row.telegram_user_id)) {
        return importFail_(lineNo, 'Telegram ID should be the numeric id, not a @username.');
      }
      result.links.push({
        personId: row.person_id,
        telegramUserId: row.telegram_user_id,
        line: lineNo
      });
    }
  }

  if (!result.people.length) {
    return { ok: false, error: 'import', message: 'Add a [people] section with at least one person.' };
  }
  return {
    ok: true,
    people: result.people,
    months: result.months,
    obligations: result.obligations,
    payments: result.payments,
    company: result.company,
    links: result.links
  };
}

function parseYesNo_(value) {
  var text = String(value == null ? '' : value).trim().toLowerCase();
  if (['yes', 'true', 'y', '1', 'active'].indexOf(text) !== -1) return true;
  if (['no', 'false', 'n', '0', 'inactive'].indexOf(text) !== -1) return false;
  return null;
}
