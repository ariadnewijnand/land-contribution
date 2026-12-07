/**
 * Reads and writes the Google Sheet this script is bound to.
 * You do not need to edit this file.
 */

var SHEET_TABLES_ = {
  Settings: ['key', 'value'],
  People: ['id', 'name', 'active', 'joined_month', 'created_at', 'updated_at'],
  Months: ['month_key', 'label', 'target_usd_cents', 'per_person_usd_cents', 'i1_cents', 'i1_due', 'i2_cents', 'i2_due', 'i3_cents', 'i3_due', 'created_at', 'updated_at'],
  Obligations: ['id', 'month_key', 'person_id', 'amount_usd_cents', 'custom', 'created_at', 'updated_at'],
  Payments: ['id', 'person_id', 'month_key', 'amount_usd_cents', 'paid_on', 'note', 'status', 'idempotency_key', 'source', 'submitted_at', 'decided_at', 'decided_by', 'telegram_user_id', 'parent_payment_id'],
  CompanyLedger: ['id', 'entry_date', 'description', 'zar_cents', 'month_key', 'status', 'created_at', 'created_by', 'updated_at', 'entry_type', 'receipt_file_id', 'fee_eur_cents', 'fee_zar_cents'],
  IdentityLinks: ['id', 'person_id', 'telegram_user_id', 'username', 'first_name', 'status', 'requested_at', 'decided_at', 'decided_by'],
  LateFlags: ['id', 'person_id', 'month_key', 'expected_date', 'note', 'status', 'created_at', 'updated_at', 'telegram_user_id'],
  NotificationLog: ['id', 'key', 'kind', 'person_id', 'recipient_id', 'month_key', 'due_date', 'text', 'status', 'created_at', 'sent_at', 'telegram_message_id'],
  Audit: ['id', 'at', 'actor_telegram_id', 'action', 'entity', 'entity_id', 'detail']
};

function spreadsheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error('Open the script from the new spreadsheet (Extensions, then Apps Script), not as a standalone script.');
  }
  var guard = assertSpreadsheetAllowed(ss.getId());
  if (!guard.ok) throw new Error(guard.message);
  return ss;
}

var SHEET_CACHE_TTL_ = 180;
function sheetCacheKey_(name) { return 'lc_tbl_v1_' + name; }
function normalizeCacheRows_(rows) {
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    var src = rows[i], row = {}, k, v;
    for (k in src) {
      if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
      v = src[k];
      if (v instanceof Date && !isNaN(v.getTime())) row[k] = Utilities.formatDate(v, 'Africa/Johannesburg', 'yyyy-MM-dd');
      else row[k] = v;
    }
    out.push(row);
  }
  return out;
}
function invalidateSheetCaches_(name) {
  try {
    if (typeof CacheService === 'undefined') return;
    var cache = CacheService.getScriptCache();
    if (name) cache.remove(sheetCacheKey_(name));
    else {
      var keys = ['lc_sheet_ok'];
      for (var n in SHEET_TABLES_) keys.push(sheetCacheKey_(n));
      cache.removeAll(keys);
    }
    bumpComputedCache_();
  } catch (e) { try { bumpComputedCache_(); } catch (ignore) {} }
}

var COMPUTED_CACHE_TTL_ = 600;
var COMPUTED_GEN_KEY_ = 'lc_gen';
function cacheService_() {
  return (typeof CacheService === 'undefined') ? null : CacheService.getScriptCache();
}
function computedGen_() {
  try {
    var cache = cacheService_();
    if (!cache) return '';
    return cache.get(COMPUTED_GEN_KEY_) || '1';
  } catch (e) { return ''; }
}
function bumpComputedCache_() {
  try {
    var cache = cacheService_();
    if (!cache) return;
    cache.put(COMPUTED_GEN_KEY_, String(Date.now()), 21600);
  } catch (e) {}
}
function computedCacheKey_(kind, suffix) {
  var gen = computedGen_();
  if (!gen) return '';
  return 'lc_c_' + gen + '_' + kind + (suffix ? '_' + suffix : '');
}
function getComputedCache_(kind, suffix) {
  try {
    var cache = cacheService_();
    var key = computedCacheKey_(kind, suffix);
    if (!cache || !key) return null;
    var raw = cache.get(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}
function putComputedCache_(kind, suffix, value) {
  try {
    var cache = cacheService_();
    var key = computedCacheKey_(kind, suffix);
    if (!cache || !key || value == null) return false;
    var text = JSON.stringify(value);
    if (text.length > 90000) return false;
    cache.put(key, text, COMPUTED_CACHE_TTL_);
    return true;
  } catch (e) { return false; }
}

function asText_(value) {
  if (value instanceof Date) {
    return Utilities.formatDate(value, 'Africa/Johannesburg', 'yyyy-MM-dd');
  }
  return String(value == null ? '' : value).trim();
}

function asInt_(value) {
  if (typeof value === 'number' && isFinite(value)) return Math.round(value);
  var text = asText_(value).replace(/[^\d-]/g, '');
  if (!text || text === '-') return 0;
  var number = Number(text);
  return isFinite(number) ? Math.round(number) : 0;
}

function asBool_(value) {
  return parseYesNo_(value) === true;
}

function readObjects_(sheet, headers) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var values = sheet.getRange(2, 1, last - 1, headers.length).getValues();
  var rows = [];
  for (var i = 0; i < values.length; i++) {
    var obj = {};
    var empty = true;
    for (var c = 0; c < headers.length; c++) {
      var cell = values[i][c];
      if (cell !== '' && cell != null) empty = false;
      obj[headers[c]] = cell;
    }
    if (!empty) rows.push(obj);
  }
  return rows;
}

function writeRow_(sheet, rowNumber, headers, record) {
  var row = [];
  for (var i = 0; i < headers.length; i++) {
    var value = record[headers[i]];
    row.push(sheetSafeText(value == null ? '' : value));
  }
  var range = sheet.getRange(rowNumber, 1, 1, headers.length);
  range.setNumberFormat('@');
  range.setValues([row]);
}

function findRowByFirst_(sheet, value) {
  var last = sheet.getLastRow();
  if (last < 2) return 0;
  var values = sheet.getRange(2, 1, last - 1, 1).getValues();
  var wanted = String(value);
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0]) === wanted) return i + 2;
  }
  return 0;
}

function createSheetStore() {
  var ss = null;
  function getss_() {
    if (!ss) ss = spreadsheet_();
    return ss;
  }

  function sheet_(name) {
    var book = getss_();
    var sheet = book.getSheetByName(name);
    if (!sheet && (name === 'LateFlags' || name === 'NotificationLog')) sheet = ensureSheet_(book, name, SHEET_TABLES_[name]);
    if (!sheet) throw new Error('Missing tab ' + name + '. Run Set up tabs from the Meteornek menu.');
    return sheet;
  }

  var mem_ = {};
  var prefetched_ = false;
  function prefetchTableCaches_() {
    if (prefetched_) return;
    prefetched_ = true;
    try {
      var cache = cacheService_();
      if (!cache) return;
      var keys = [];
      for (var n in SHEET_TABLES_) keys.push(sheetCacheKey_(n));
      var all = cache.getAll(keys);
      for (var name in SHEET_TABLES_) {
        if (Object.prototype.hasOwnProperty.call(mem_, name)) continue;
        var raw = all[sheetCacheKey_(name)];
        if (!raw) continue;
        try { mem_[name] = JSON.parse(raw); } catch (e) {}
      }
    } catch (e) {}
  }
  function rows_(name) {
    prefetchTableCaches_();
    if (Object.prototype.hasOwnProperty.call(mem_, name)) return mem_[name];
    try {
      var cache = cacheService_();
      if (cache) {
        var cached = cache.get(sheetCacheKey_(name));
        if (cached) {
          mem_[name] = JSON.parse(cached);
          return mem_[name];
        }
      }
    } catch (e) {}
    if ((name === 'LateFlags' || name === 'NotificationLog') && !getss_().getSheetByName(name)) {
      mem_[name] = [];
      return mem_[name];
    }
    var rows = readObjects_(sheet_(name), SHEET_TABLES_[name]);
    mem_[name] = rows;
    try {
      var cachePut = cacheService_();
      if (cachePut) {
        cachePut.put(sheetCacheKey_(name), JSON.stringify(normalizeCacheRows_(rows)), SHEET_CACHE_TTL_);
      }
    } catch (e) {}
    return rows;
  }

  function upsert_(name, key, record) {
    var sheet = sheet_(name);
    var headers = SHEET_TABLES_[name];
    var rowNumber = findRowByFirst_(sheet, key);
    if (!rowNumber) rowNumber = Math.max(sheet.getLastRow(), 1) + 1;
    writeRow_(sheet, rowNumber, headers, record);
    delete mem_[name];
    invalidateSheetCaches_(name);
  }

  function personFrom_(row) {
    return {
      id: asText_(row.id),
      name: asText_(row.name),
      active: asBool_(row.active),
      joinedMonth: asText_(row.joined_month) || START_MONTH,
      createdAt: asText_(row.created_at),
      updatedAt: asText_(row.updated_at)
    };
  }

  function personTo_(person) {
    return {
      id: person.id,
      name: person.name,
      active: person.active ? 'yes' : 'no',
      joined_month: person.joinedMonth,
      created_at: person.createdAt || '',
      updated_at: person.updatedAt || ''
    };
  }

  function instalmentsFrom_(row) {
    var list = [];
    for (var n = 1; n <= 3; n++) {
      var cents = asInt_(row['i' + n + '_cents']);
      var due = asText_(row['i' + n + '_due']);
      if (!cents && !due) continue;
      list.push({ amountUsdCents: cents, due: due });
    }
    return list;
  }

  function monthFrom_(row) {
    return {
      monthKey: asText_(row.month_key),
      label: asText_(row.label),
      targetUsdCents: asInt_(row.target_usd_cents),
      perPersonUsdCents: asInt_(row.per_person_usd_cents),
      instalments: instalmentsFrom_(row),
      createdAt: asText_(row.created_at),
      updatedAt: asText_(row.updated_at)
    };
  }

  function monthTo_(month) {
    var record = {
      month_key: month.monthKey,
      label: month.label,
      target_usd_cents: month.targetUsdCents,
      per_person_usd_cents: month.perPersonUsdCents,
      i1_cents: '',
      i1_due: '',
      i2_cents: '',
      i2_due: '',
      i3_cents: '',
      i3_due: '',
      created_at: month.createdAt || '',
      updated_at: month.updatedAt || ''
    };
    var instalments = month.instalments || [];
    for (var n = 0; n < instalments.length && n < 3; n++) {
      record['i' + (n + 1) + '_cents'] = instalments[n].amountUsdCents;
      record['i' + (n + 1) + '_due'] = instalments[n].due;
    }
    return record;
  }

  function obligationFrom_(row) {
    return {
      id: asText_(row.id),
      monthKey: asText_(row.month_key),
      personId: asText_(row.person_id),
      amountUsdCents: asInt_(row.amount_usd_cents),
      custom: asBool_(row.custom),
      createdAt: asText_(row.created_at),
      updatedAt: asText_(row.updated_at)
    };
  }

  function obligationTo_(obligation) {
    return {
      id: obligation.id,
      month_key: obligation.monthKey,
      person_id: obligation.personId,
      amount_usd_cents: obligation.amountUsdCents,
      custom: obligation.custom ? 'yes' : 'no',
      created_at: obligation.createdAt || '',
      updated_at: obligation.updatedAt || ''
    };
  }

  function paymentFrom_(row) {
    return {
      id: asText_(row.id),
      personId: asText_(row.person_id),
      monthKey: asText_(row.month_key),
      amountUsdCents: asInt_(row.amount_usd_cents),
      paidOn: asText_(row.paid_on),
      note: asText_(row.note),
      status: asText_(row.status),
      idempotencyKey: asText_(row.idempotency_key),
      source: asText_(row.source),
      submittedAt: asText_(row.submitted_at),
      decidedAt: asText_(row.decided_at),
      decidedBy: asText_(row.decided_by),
      telegramUserId: asText_(row.telegram_user_id),
      parentPaymentId: asText_(row.parent_payment_id)
    };
  }

  function paymentTo_(payment) {
    return {
      id: payment.id,
      person_id: payment.personId,
      month_key: payment.monthKey,
      amount_usd_cents: payment.amountUsdCents,
      paid_on: payment.paidOn,
      note: payment.note || '',
      status: payment.status,
      idempotency_key: payment.idempotencyKey || '',
      source: payment.source || '',
      submitted_at: payment.submittedAt || '',
      decided_at: payment.decidedAt || '',
      decided_by: payment.decidedBy || '',
      telegram_user_id: payment.telegramUserId || '',
      parent_payment_id: payment.parentPaymentId || ''
    };
  }

  function ledgerFrom_(row) {
    return {
      id: asText_(row.id),
      date: asText_(row.entry_date),
      description: asText_(row.description),
      zarCents: asInt_(row.zar_cents),
      monthKey: asText_(row.month_key),
      status: asText_(row.status) || 'active',
      createdAt: asText_(row.created_at),
      createdBy: asText_(row.created_by),
      updatedAt: asText_(row.updated_at),
      entryType: normalizeLedgerType(row.entry_type, 'transfer'),
      receiptFileId: asText_(row.receipt_file_id),
      feeEurCents: asInt_(row.fee_eur_cents),
      feeZarCents: asInt_(row.fee_zar_cents)
    };
  }

  function ledgerTo_(line) {
    return {
      id: line.id,
      entry_date: line.date,
      description: line.description,
      zar_cents: line.zarCents,
      month_key: line.monthKey,
      status: line.status,
      created_at: line.createdAt || '',
      created_by: line.createdBy || '',
      updated_at: line.updatedAt || '',
      entry_type: normalizeLedgerType(line.entryType, 'transfer'),
      receipt_file_id: line.receiptFileId || '',
      fee_eur_cents: line.feeEurCents || 0,
      fee_zar_cents: line.feeZarCents || 0
    };
  }

  function linkFrom_(row) {
    return {
      id: asText_(row.id),
      personId: asText_(row.person_id),
      telegramUserId: asText_(row.telegram_user_id),
      username: asText_(row.username),
      firstName: asText_(row.first_name),
      status: asText_(row.status),
      requestedAt: asText_(row.requested_at),
      decidedAt: asText_(row.decided_at),
      decidedBy: asText_(row.decided_by)
    };
  }

  function linkTo_(link) {
    return {
      id: link.id,
      person_id: link.personId,
      telegram_user_id: link.telegramUserId,
      username: link.username || '',
      first_name: link.firstName || '',
      status: link.status,
      requested_at: link.requestedAt || '',
      decided_at: link.decidedAt || '',
      decided_by: link.decidedBy || ''
    };
  }

  return {
    isReady: function () {
      try {
        var cache = cacheService_();
        if (cache && cache.get('lc_sheet_ok') === 'yes') return true;
      } catch (e) {}
      prefetchTableCaches_();
      var cachedReady = true;
      for (var readyName in SHEET_TABLES_) {
        if (readyName === 'LateFlags' || readyName === 'NotificationLog') continue;
        if (!Object.prototype.hasOwnProperty.call(mem_, readyName)) { cachedReady = false; break; }
      }
      if (cachedReady) {
        try {
          var cacheYes = cacheService_();
          if (cacheYes) cacheYes.put('lc_sheet_ok', 'yes', 300);
        } catch (e) {}
        return true;
      }
      var book = getss_();
      for (var name in SHEET_TABLES_) {
        if (name !== 'LateFlags' && name !== 'NotificationLog' && !book.getSheetByName(name)) return false;
      }
      try {
        var cacheOk = cacheService_();
        if (cacheOk) cacheOk.put('lc_sheet_ok', 'yes', 300);
      } catch (e) {}
      return true;
    },
    getSetting: function (key, fallback) {
      var list = rows_('Settings');
      for (var i = 0; i < list.length; i++) {
        if (asText_(list[i].key) === key) return asText_(list[i].value);
      }
      return fallback;
    },
    setSetting: function (key, value) {
      var list = rows_('Settings');
      for (var i = 0; i < list.length; i++) {
        if (asText_(list[i].key) === key) {
          upsert_('Settings', key, { key: key, value: String(value) });
          return;
        }
      }
      upsert_('Settings', key, { key: key, value: String(value) });
    },
    listPeople: function () {
      return rows_('People').map(personFrom_);
    },
    getPerson: function (id) {
      var list = rows_('People');
      for (var i = 0; i < list.length; i++) if (asText_(list[i].id) === id) return personFrom_(list[i]);
      return null;
    },
    insertPerson: function (person) {
      upsert_('People', person.id, personTo_(person));
    },
    updatePerson: function (person) {
      upsert_('People', person.id, personTo_(person));
    },
    listMonths: function () {
      return rows_('Months').map(monthFrom_);
    },
    getMonth: function (monthKey) {
      var list = rows_('Months');
      for (var i = 0; i < list.length; i++) if (asText_(list[i].month_key) === monthKey) return monthFrom_(list[i]);
      return null;
    },
    insertMonth: function (month) {
      upsert_('Months', month.monthKey, monthTo_(month));
    },
    updateMonth: function (month) {
      upsert_('Months', month.monthKey, monthTo_(month));
    },
    listObligations: function (monthKey) {
      return rows_('Obligations').map(obligationFrom_).filter(function (row) {
        return !monthKey || row.monthKey === monthKey;
      });
    },
    findObligation: function (personId, monthKey) {
      var list = rows_('Obligations').map(obligationFrom_);
      for (var i = 0; i < list.length; i++) {
        if (list[i].personId === personId && list[i].monthKey === monthKey) return list[i];
      }
      return null;
    },
    insertObligation: function (obligation) {
      upsert_('Obligations', obligation.id, obligationTo_(obligation));
    },
    updateObligation: function (obligation) {
      upsert_('Obligations', obligation.id, obligationTo_(obligation));
    },
    listPayments: function () {
      return rows_('Payments').map(paymentFrom_);
    },
    getPayment: function (id) {
      var list = rows_('Payments');
      for (var i = 0; i < list.length; i++) if (asText_(list[i].id) === id) return paymentFrom_(list[i]);
      return null;
    },
    findPaymentByIdempotency: function (personId, key) {
      if (!key) return null;
      var list = rows_('Payments').map(paymentFrom_);
      for (var i = 0; i < list.length; i++) {
        if (list[i].personId === personId && list[i].idempotencyKey === key) return list[i];
      }
      return null;
    },
    insertPayment: function (payment) {
      upsert_('Payments', payment.id, paymentTo_(payment));
    },
    updatePayment: function (payment) {
      upsert_('Payments', payment.id, paymentTo_(payment));
    },
    listLedger: function () {
      return rows_('CompanyLedger').map(ledgerFrom_);
    },
    getLedger: function (id) {
      var list = rows_('CompanyLedger');
      for (var i = 0; i < list.length; i++) if (asText_(list[i].id) === id) return ledgerFrom_(list[i]);
      return null;
    },
    insertLedger: function (line) {
      upsert_('CompanyLedger', line.id, ledgerTo_(line));
    },
    updateLedger: function (line) {
      upsert_('CompanyLedger', line.id, ledgerTo_(line));
    },
    listLinks: function () {
      return rows_('IdentityLinks').map(linkFrom_);
    },
    getLink: function (id) {
      var list = rows_('IdentityLinks');
      for (var i = 0; i < list.length; i++) if (asText_(list[i].id) === id) return linkFrom_(list[i]);
      return null;
    },
    insertLink: function (link) {
      upsert_('IdentityLinks', link.id, linkTo_(link));
    },
    updateLink: function (link) {
      upsert_('IdentityLinks', link.id, linkTo_(link));
    },
    listLateFlags: function () {
      return rows_('LateFlags').map(function (r) {
        return { id: asText_(r.id), personId: asText_(r.person_id), monthKey: asText_(r.month_key),
          expectedDate: asText_(r.expected_date), note: asText_(r.note), status: asText_(r.status),
          createdAt: asText_(r.created_at), updatedAt: asText_(r.updated_at), telegramUserId: asText_(r.telegram_user_id) };
      });
    },
    saveLateFlag: function (r) {
      upsert_('LateFlags', r.id, { id: r.id, person_id: r.personId, month_key: r.monthKey,
        expected_date: r.expectedDate, note: r.note, status: r.status, created_at: r.createdAt,
        updated_at: r.updatedAt, telegram_user_id: r.telegramUserId });
    },
    listNotifications: function () {
      return rows_('NotificationLog').map(function (r) {
        return { id: asText_(r.id), key: asText_(r.key), kind: asText_(r.kind), personId: asText_(r.person_id),
          recipientId: asText_(r.recipient_id), monthKey: asText_(r.month_key), dueDate: asText_(r.due_date),
          text: asText_(r.text), status: asText_(r.status), createdAt: asText_(r.created_at),
          sentAt: asText_(r.sent_at), telegramMessageId: asText_(r.telegram_message_id) };
      });
    },
    saveNotification: function (r) {
      upsert_('NotificationLog', r.id, { id: r.id, key: r.key, kind: r.kind, person_id: r.personId || '',
        recipient_id: r.recipientId, month_key: r.monthKey || '', due_date: r.dueDate || '', text: r.text,
        status: r.status, created_at: r.createdAt, sent_at: r.sentAt || '', telegram_message_id: r.telegramMessageId || '' });
    },
    listAudit: function () {
      return rows_('Audit').map(function (row) {
        return {
          id: asText_(row.id),
          at: asText_(row.at),
          actorTelegramId: asText_(row.actor_telegram_id),
          action: asText_(row.action),
          entity: asText_(row.entity),
          entityId: asText_(row.entity_id),
          detail: asText_(row.detail)
        };
      });
    },
    appendAudit: function (event) {
      var sheet = sheet_('Audit');
      writeRow_(sheet, Math.max(sheet.getLastRow(), 1) + 1, SHEET_TABLES_.Audit, {
        id: event.id,
        at: event.at,
        actor_telegram_id: event.actorTelegramId,
        action: event.action,
        entity: event.entity,
        entity_id: event.entityId,
        detail: event.detail || ''
      });
      delete mem_['Audit'];
      invalidateSheetCaches_('Audit');
    },
    ensureTableHeaders: function (name) {
      ensureTableHeaders_(name);
    },
    flush: function () { SpreadsheetApp.flush(); },
    nextId: function (prefix) {
      return prefix + '_' + Utilities.getUuid().replace(/-/g, '').slice(0, 12);
    },
    withLock: function (fn) {
      var lock = LockService.getScriptLock();
      lock.waitLock(15000);
      try {
        return fn();
      } finally {
        lock.releaseLock();
      }
    }
  };
}

function ensureSheet_(ss, name, headers) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  if (!asText_(sheet.getRange(1, 1).getValue())) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function ensureTableHeaders_(name) {
  var headers = SHEET_TABLES_[name];
  if (!headers) return;
  var ss = spreadsheet_();
  var sheet = ss.getSheetByName(name);
  if (!sheet) return;
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var current = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var existingCount = 0;
  for (var i = 0; i < current.length; i++) {
    if (!asText_(current[i])) break;
    existingCount++;
  }
  var n = Math.min(existingCount, headers.length);
  for (var j = 0; j < n; j++) {
    if (asText_(current[j]) !== headers[j]) return;
  }
  if (existingCount < headers.length) {
    sheet.getRange(1, existingCount + 1, 1, headers.length - existingCount).setValues([headers.slice(existingCount)]);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  }
}

function setupSheets() {
  var ss = spreadsheet_();
  for (var name in SHEET_TABLES_) {
    ensureSheet_(ss, name, SHEET_TABLES_[name]);
    ensureTableHeaders_(name);
  }
  var settings = ss.getSheetByName('Settings');
  var existing = {};
  var last = settings.getLastRow();
  if (last >= 2) {
    var keys = settings.getRange(2, 1, last - 1, 1).getValues();
    for (var i = 0; i < keys.length; i++) existing[asText_(keys[i][0])] = true;
  }
  var defaults = [
    ['fx_zar_to_usd', DEFAULT_FX],
    ['eur_to_zar', DEFAULT_EUR_TO_ZAR],
    ['auth_max_age_seconds', String(DEFAULT_MAX_AUTH_AGE_SECONDS)],
    ['start_month', START_MONTH],
    ['send_member_reminders', 'no'],
    ['send_group_summary', 'no'],
    ['admin_pings', 'yes'],
    ['reminder_days', '2'],
    ['payment_details', ''],
    ['summary_group_chat_id', '']
  ];
  for (var d = 0; d < defaults.length; d++) {
    if (existing[defaults[d][0]]) continue;
    writeRow_(settings, Math.max(settings.getLastRow(), 1) + 1, SHEET_TABLES_.Settings, {
      key: defaults[d][0],
      value: defaults[d][1]
    });
    invalidateSheetCaches_('Settings');
  }
  var paste = ss.getSheetByName('ImportPaste');
  if (!paste) paste = ss.insertSheet('ImportPaste');
  paste.setColumnWidth(1, 720);
  paste.getRange('A:A').setNumberFormat('@');
  if (paste.getLastRow() === 0) {
    paste.getRange(1, 1).setValue('# Paste your import below this line. Put one line of the file in each row of column A. Then use the Meteornek menu and choose Import from ImportPaste tab. Do not paste a Notes column.');
  }
  notify_('Tabs are ready on this sheet.');
}

function notify_(message) {
  Logger.log(message);
  try {
    SpreadsheetApp.getActiveSpreadsheet().toast(message, 'Meteornek', 8);
  } catch (err) {}
}

function importFromPasteTab() {
  var ss = spreadsheet_();
  var sheet = ss.getSheetByName('ImportPaste');
  if (!sheet || !createSheetStore().isReady()) {
    notify_('Run Set up tabs first.');
    return;
  }
  var last = sheet.getLastRow();
  if (last < 1) {
    notify_('Paste the import into column A of ImportPaste.');
    return;
  }
  var values = sheet.getRange(1, 1, last, 1).getValues();
  var lines = [];
  for (var i = 0; i < values.length; i++) lines.push(asText_(values[i][0]));
  var service = createService(createSheetStore(), {
    adminTelegramId: PropertiesService.getScriptProperties().getProperty('ADMIN_TELEGRAM_ID') || '',
    nowMs: function () { return Date.now(); }
  });
  var result = service.importData({ telegramUserId: 'setup', setup: true }, lines.join('\n'));
  notify_(result && result.message ? result.message : 'Import failed.');
}

function checkConfiguration() {
  var ss = spreadsheet_();
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('BOT_TOKEN') || '';
  var admin = String(props.getProperty('ADMIN_TELEGRAM_ID') || '').trim();
  var ready = false;
  try {
    ready = createSheetStore().isReady();
  } catch (err) {
    ready = false;
  }
  var adminState = 'MISSING';
  if (/^[1-9]\d{0,19}$/.test(admin)) adminState = 'set';
  else if (admin) adminState = 'does not look like a numeric id';
  Logger.log('Sheet: ' + ss.getName());
  Logger.log('Tabs ready: ' + ready);
  Logger.log('Bot token: ' + (token ? 'set' : 'MISSING'));
  Logger.log('Admin Telegram ID: ' + adminState);
  notify_('Tabs ' + (ready ? 'ready' : 'NOT ready') + '. Bot token ' + (token ? 'set' : 'MISSING') + '. Admin ID ' + adminState + '.');
}

function eraseAppData() {
  var ss = spreadsheet_();
  var ui;
  try {
    ui = SpreadsheetApp.getUi();
  } catch (err) {
    notify_('Use the Meteornek menu inside the spreadsheet to erase data.');
    return;
  }
  var response = ui.prompt(
    'Erase app data on this sheet?',
    'Type ERASE to clear people, payments, company lines and the audit log on THIS sheet only. The original land spreadsheet is not touched.',
    ui.ButtonSet.OK_CANCEL
  );
  if (response.getSelectedButton() !== ui.Button.OK || response.getResponseText() !== 'ERASE') {
    notify_('Nothing was erased.');
    return;
  }
  for (var name in SHEET_TABLES_) {
    if (name === 'Settings') continue;
    var sheet = ss.getSheetByName(name);
    if (!sheet) continue;
    var last = sheet.getLastRow();
    var cols = Math.max(sheet.getLastColumn(), 1);
    if (last > 1) sheet.getRange(2, 1, last - 1, cols).clearContent();
  }
  invalidateSheetCaches_();
  notify_('App data on this sheet was erased. Settings and ImportPaste were kept.');
}
