/** Land Contribution v10. No member/group messages until Ari explicitly enables them. */
var DEFAULT_PAYMENT_DETAILS = "Wise: YOUR_WISE_PAYMENT_LINK\nYOUR_WISE_IBAN\nBIC/SWIFT: YOUR_WISE_BIC\n\nRevolut: YOUR_REVOLUT_PAYMENT_LINK\nYOUR_REVOLUT_IBAN\nBIC/SWIFT: YOUR_REVOLUT_BIC\n\nBunq: YOUR_BUNQ_PAYMENT_LINK\nYOUR_BUNQ_IBAN\nBIC: YOUR_BUNQ_BIC\n\nPayPal: YOUR_PAYPAL_LINK";

// v18.4: first reminder offers the full amount or the first instalment (both due the same day);
// later reminders go only to people still paying in instalments (paid-in-full people are skipped upstream).
// opts: { fullRemainingCents, isFirst }. Without opts the plain amount wording is used.
function reminderText(name, amountCents, monthKey, due, isToday, opts) {
  opts = opts || {};
  var when = isToday ? 'today' : 'on ' + formatDateOnly(due);
  var full = opts.fullRemainingCents > 0 ? opts.fullRemainingCents : amountCents;
  var tail = ' If you’ve already sent it, log it in the app so Ari can confirm. Thank you 🙏🏼';
  var month = labelForMonth(monthKey);
  if (opts.isFirst) {
    if (full > amountCents) {
      return 'Hi ' + name + ', a little reminder: your ' + month + ' land contribution is due ' + when +
        '. You can pay the full ' + formatUsd(full) + ', or the first instalment of ' + formatUsd(amountCents) + '.' + tail;
    }
    return 'Hi ' + name + ', a little reminder: your ' + month + ' land contribution of ' + formatUsd(amountCents) +
      ' is due ' + when + '.' + tail;
  }
  if (opts.fullRemainingCents > 0 || opts.isFirst === false) {
    return 'Hi ' + name + ', a little reminder: your next ' + month + ' land contribution instalment of ' + formatUsd(amountCents) +
      ' is due ' + when + '.' + (full > amountCents ? ' You can also pay the remaining ' + formatUsd(full) + ' in one go.' : '') + tail;
  }
  return 'Hi ' + name + ', a little reminder: ' + formatUsd(amountCents) + ' of your ' + month +
    ' land contribution is due ' + when + '.' + tail;
}
function paymentPingText(name, payment) {
  return name + ' logged ' + formatUsd(payment.amountUsdCents) + ' for ' + labelForMonth(payment.monthKey) +
    '.\nNote: ' + (payment.note || 'None') + '\nOpen the app to confirm the payment.';
}
function claimPingText(name, link) {
  return (link.firstName || 'Someone') + ' has asked to link their Telegram account to ' + name +
    '.\nTelegram ID: ' + link.telegramUserId + '\nOpen the app to approve or reject the name.';
}
function latePingText(name, flag) {
  return name + ' says their ' + labelForMonth(flag.monthKey) + ' contribution will be late, expected ' +
    formatDateOnly(flag.expectedDate) + '.\nNote: ' + (flag.note || 'None') + '\nOpen the app to see the update.';
}
function monthlySummaryText(monthKey, month, ledger, fx) {
  return 'Land Contribution — ' + labelForMonth(monthKey) + '\nTarget: ' + formatUsd(month.targetUsdCents) +
    '\nReceived: ' + formatUsd(month.receivedUsdCents) + ' (' + month.progressPercent + '%)' +
    '\nPaid in full: ' + month.paidInFull + ' of ' + month.peopleCount +
    '\nCompany transfers & cash spends: ' + formatZar(ledger.zarCents) + ' / ' + formatUsd(ledger.usdCents) +
    '\nUSD uses the app’s fixed rate: 1 ZAR = ' + fx + ' USD.\nThank you for your contributions 🙏🏼';
}

// Same cumulative split rule as My contribution: custom obligations have no invented due dates.
// Pending money counts as covered for reminders only, so nobody is chased while Ari confirms it.
function reminderCandidates(month, today, leadDays) {
  var result = [];
  var dueGroups = {};
  var running = 0;
  (month.instalments || []).slice().filter(function (i) {
    return isValidDateOnly(i.due) && i.amountUsdCents > 0;
  }).sort(function (a, b) { return a.due.localeCompare(b.due); }).forEach(function (i) {
    running += i.amountUsdCents;
    dueGroups[i.due] = running;
  });
  var dueList = Object.keys(dueGroups).sort();
  (month.people || []).forEach(function (person) {
    if (!person.active || person.paidInFull || person.obligationUsdCents !== month.perPersonUsdCents || !person.outstandingUsdCents) return;
    var covered = person.confirmedUsdCents + person.pendingUsdCents;
    var fullRemaining = Math.max(0, person.obligationUsdCents - covered);
    // Covered in full (confirmed + pending): nothing left to remind about.
    if (fullRemaining <= 0) return;
    dueList.forEach(function (due) {
      var days = Math.round((Date.parse(due + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);
      if (days !== 0 && days !== leadDays) return;
      var amount = Math.max(0, Math.min(person.obligationUsdCents, dueGroups[due]) - person.confirmedUsdCents - person.pendingUsdCents);
      if (amount > 0) result.push({ personId: person.personId, name: person.name, monthKey: month.monthKey,
        due: due, amountUsdCents: amount, isToday: days === 0, fullRemainingUsdCents: fullRemaining,
        isFirst: due === dueList[0] && covered === 0 });
    });
  });
  return result;
}

function createFeatureService(store, options) {
  options = options || {};
  var adminId = String(options.adminTelegramId || '');
  function now() { return options.nowMs ? options.nowMs() : Date.now(); }
  function stamp() { return new Date(now()).toISOString(); }
  function today() { return sastToday(now()); }
  function admin(session) { return !!adminId && !!session && String(session.telegramUserId) === adminId; }
  function denied() { return { ok: false, error: 'not_admin', message: 'Only Ari can change these settings.' }; }
  function settings() {
    var days = Number(store.getSetting('reminder_days', '2'));
    return {
      sendMemberReminders: store.getSetting('send_member_reminders', 'no') === 'yes',
      sendGroupSummary: store.getSetting('send_group_summary', 'no') === 'yes',
      adminPings: store.getSetting('admin_pings', 'yes') === 'yes',
      reminderDays: Number.isInteger(days) && days >= 0 && days <= 30 ? days : 2,
      paymentDetails: store.getSetting('payment_details', ''),
      summaryGroupChatId: store.getSetting('summary_group_chat_id', '')
    };
  }
  function seedPaymentDetails() {
    if (store.getSetting('payment_details_seeded_v8', 'no') === 'yes') return;
    store.withLock(function () {
      if (store.getSetting('payment_details_seeded_v8', 'no') === 'yes') return;
      if (!store.getSetting('payment_details', '')) store.setSetting('payment_details', DEFAULT_PAYMENT_DETAILS);
      store.setSetting('payment_details_seeded_v8', 'yes');
    });
  }
  function isPaid(personId, monthKey) {
    var obligation = store.findObligation(personId, monthKey);
    if (!obligation || !obligation.amountUsdCents) return true;
    return personMonthFigures(obligation.amountUsdCents, store.listPayments().filter(function (p) {
      return p.personId === personId && p.monthKey === monthKey;
    })).paidInFull;
  }
  function activeLateFlags(monthKey) {
    return store.listLateFlags().filter(function (f) {
      return f.status === 'active' && (!monthKey || f.monthKey === monthKey) && !isPaid(f.personId, f.monthKey);
    });
  }
  function clearPaidLateFlags(personId, monthKey) {
    if (!isPaid(personId, monthKey)) return;
    store.listLateFlags().forEach(function (flag) {
      if (flag.personId === personId && flag.monthKey === monthKey && flag.status === 'active') {
        flag.status = 'cleared'; flag.updatedAt = stamp(); store.saveLateFlag(flag);
      }
    });
  }
  // Call with the script lock held. Reserve BEFORE contacting Telegram: ambiguous failures
  // are never retried automatically (at-most-once beats duplicate reminders).
  function deliver(key, recipientId, text, meta) {
    if (store.listNotifications().some(function (r) { return r.key === key; })) return { ok: true, skipped: true };
    var record = { id: store.nextId('msg'), key: key, recipientId: String(recipientId), text: text,
      kind: meta.kind, personId: meta.personId || '', monthKey: meta.monthKey || '', dueDate: meta.dueDate || '',
      status: 'reserved', createdAt: stamp(), sentAt: '', telegramMessageId: '' };
    store.saveNotification(record);
    // Make the reservation durable even if execution stops after Telegram receives the message.
    if (store.flush) store.flush();
    try {
      if (!options.sendMessage) throw new Error('Sender not configured');
      var result = options.sendMessage(record.recipientId, text);
      record.status = 'sent'; record.sentAt = stamp(); record.telegramMessageId = String(result && result.message_id || '');
      store.saveNotification(record);
      return { ok: true };
    } catch (err) {
      record.status = 'failed_or_unknown';
      // Never store raw fetch errors: they can contain the bot URL/token.
      try { store.saveNotification(record); } catch (ignore) {}
      return { ok: false, error: 'notification_failed', message: 'The message could not be confirmed. Run authorizeOnce in the script editor, then try a new test.' };
    }
  }
  function notifyAdmin(kind, entityId, text) {
    try {
      if (!adminId || !settings().adminPings) return;
      return deliver('admin:' + kind + ':' + entityId, adminId, text, { kind: kind });
    } catch (err) {
      // The payment, name claim or late flag is already saved. Notification failures
      // MUST NOT make the member retry a successful write.
      return { ok: false, error: 'notification_failed' };
    }
  }
  return {
    settings: settings,
    seedPaymentDetails: seedPaymentDetails,
    activeLateFlags: activeLateFlags,
    clearPaidLateFlags: clearPaidLateFlags,
    publicLateFlag: function (flags, personId) {
      var flag = flags.filter(function (f) { return f.personId === personId; })[0];
      return flag ? { expectedDate: flag.expectedDate, note: flag.note || '' } : null;
    },
    adminLateFlags: function () {
      return activeLateFlags().map(function (f) {
        var p = store.getPerson(f.personId);
        return { id: f.id, personId: f.personId, personName: p ? p.name : '', monthKey: f.monthKey,
          expectedDate: f.expectedDate, note: f.note, updatedAt: f.updatedAt };
      }).sort(function (a, b) { return a.personName.localeCompare(b.personName, undefined, { sensitivity: 'base' }); });
    },
    notifyAdmin: notifyAdmin,
    saveSettings: function (session, input) {
      if (!admin(session)) return denied();
      input = input || {};
      var days = Number(input.reminderDays);
      if (!Number.isInteger(days) || days < 0 || days > 30) return { ok: false, message: 'Use a reminder lead time from 0 to 30 days.' };
      var group = String(input.summaryGroupChatId || '').trim();
      if (group && !/^-[1-9]\d{0,19}$/.test(group)) return { ok: false, message: 'Use the numeric group chat ID, starting with a minus sign.' };
      if (input.sendGroupSummary === true && !group) return { ok: false, message: 'Add a group chat ID before turning on group summaries.' };
      var details = String(input.paymentDetails || '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
      if (details.length > 2000) return { ok: false, message: 'Keep the payment details under 2,000 characters.' };
      return store.withLock(function () {
        store.setSetting('send_member_reminders', input.sendMemberReminders === true ? 'yes' : 'no');
        store.setSetting('send_group_summary', input.sendGroupSummary === true ? 'yes' : 'no');
        store.setSetting('admin_pings', input.adminPings === true ? 'yes' : 'no');
        store.setSetting('reminder_days', String(days));
        store.setSetting('payment_details', details);
        store.setSetting('payment_details_seeded_v8', 'yes');
        store.setSetting('summary_group_chat_id', group);
        return { ok: true };
      });
    },
    flagLate: function (session, input) {
      input = input || {};
      if (!session || !session.telegramUserId) return { ok: false, message: 'Open the app from Telegram.' };
      var link = store.listLinks().filter(function (l) { return l.status === 'approved' && String(l.telegramUserId) === String(session.telegramUserId); })[0];
      var person = link && store.getPerson(link.personId);
      if (!person || !person.active) return { ok: false, message: 'Confirm your name before flagging a delay.' };
      if (!isTrackedMonth(input.monthKey) || !store.getMonth(input.monthKey)) return { ok: false, message: 'Choose a contribution month.' };
      if (!isValidDateOnly(input.expectedDate) || input.expectedDate < today()) return { ok: false, message: 'Choose today or a later expected date.' };
      var note = cleanText(input.note || '', 140);
      if (!note) return { ok: false, message: 'Please add a short note so everyone can see why.' };
      return store.withLock(function () {
        if (isPaid(person.id, input.monthKey)) return { ok: false, message: 'There is no contribution outstanding for you this month.' };
        var existing = store.listLateFlags().filter(function (f) { return f.personId === person.id && f.monthKey === input.monthKey && f.status === 'active'; })[0];
        if (existing && existing.expectedDate === input.expectedDate && existing.note === note) return { ok: true, idempotent: true };
        var flag = existing || { id: store.nextId('late'), personId: person.id, monthKey: input.monthKey, createdAt: stamp() };
        flag.expectedDate = input.expectedDate; flag.note = note; flag.status = 'active'; flag.updatedAt = stamp();
        flag.telegramUserId = String(session.telegramUserId);
        store.saveLateFlag(flag);
        notifyAdmin('late', flag.id + ':' + flag.updatedAt, latePingText(person.name, flag));
        return { ok: true };
      });
    },
    testReminder: function (session) {
      if (!admin(session)) return denied();
      return store.withLock(function () {
        var candidate = null;
        var months = store.listMonths().sort(function (a, b) { return b.monthKey.localeCompare(a.monthKey); });
        var mine = store.listLinks().filter(function (l) { return l.status === 'approved' && String(l.telegramUserId) === adminId; })[0];
        months.some(function (m) {
          var overview = options.buildOverview(m.monthKey).month;
          var people = (overview && overview.people || []).filter(function (p) { return mine && p.personId === mine.personId; });
          if (!people.length) return false;
          var p = people[0], running = 0;
          function firstDue(mm) { return (mm.instalments || []).map(function (x) { return x.due; }).filter(isValidDateOnly).sort()[0]; }
          (m.instalments || []).slice().sort(function (a, b) { return a.due.localeCompare(b.due); }).some(function (i) {
            running += i.amountUsdCents;
            if (isValidDateOnly(i.due) && p.obligationUsdCents === m.perPersonUsdCents && running > p.confirmedUsdCents) {
              candidate = { name: p.name, monthKey: m.monthKey, due: i.due, amountUsdCents: Math.min(p.outstandingUsdCents, running - p.confirmedUsdCents),
                opts: { fullRemainingCents: p.outstandingUsdCents, isFirst: p.confirmedUsdCents === 0 && i.due === firstDue(m) } };
              return true;
            }
            return false;
          });
          return !!candidate;
        });
        // If Ari has no remaining scheduled instalment, explicitly label illustrative values.
        var prefix = 'Test reminder — only sent to you.\n\n';
        if (!candidate) {
          var date = new Date(Date.parse(today() + 'T00:00:00Z') + settings().reminderDays * 86400000).toISOString().slice(0, 10);
          candidate = { name: 'Ari', monthKey: today().slice(0, 7), due: date, amountUsdCents: 20000,
            opts: { fullRemainingCents: 50000, isFirst: true } };
          prefix = 'Test reminder — example amount and date, only sent to you.\n\n';
        }
        return deliver('test:' + store.nextId('test'), adminId, prefix + reminderText(candidate.name, candidate.amountUsdCents,
          candidate.monthKey, candidate.due, candidate.due === today(), candidate.opts), { kind: 'test_reminder' });
      });
    },
    setupTriggers: function (session) {
      if (!admin(session)) return denied();
      try {
        if (!options.setupTriggers) throw new Error('Not configured');
        return options.setupTriggers();
      } catch (err) { return { ok: false, message: 'Run authorizeOnce in the script editor to authorize notifications and set up the timers.' }; }
    },
    runReminders: function () {
      return store.withLock(function () {
        var config = settings(), sent = 0, failed = 0;
        if (!config.sendMemberReminders) return { ok: true, disabled: true, sent: 0 };
        var links = store.listLinks().filter(function (l) { return l.status === 'approved' && /^[1-9]\d{0,19}$/.test(String(l.telegramUserId)); });
        store.listMonths().forEach(function (m) {
          var month = options.buildOverview(m.monthKey).month;
          if (!month) return;
          reminderCandidates(month, today(), config.reminderDays).forEach(function (c) {
            var link = links.filter(function (l) { return l.personId === c.personId; })[0];
            if (!link) return;
            var result = deliver('reminder:' + c.personId + ':' + c.due, link.telegramUserId,
              reminderText(c.name, c.amountUsdCents, c.monthKey, c.due, c.isToday,
                { fullRemainingCents: c.fullRemainingUsdCents, isFirst: c.isFirst }),
              { kind: 'reminder', personId: c.personId, monthKey: c.monthKey, dueDate: c.due });
            if (result.ok && !result.skipped) sent++; else if (!result.ok) failed++;
          });
        });
        return { ok: !failed, sent: sent, failed: failed };
      });
    },
    runMonthlySummary: function () {
      return store.withLock(function () {
        // Guard even when run manually: monthly delivery is only on the 1st, SAST.
        var date = today();
        if (date.slice(8) !== '01') return { ok: true, skipped: true };
        var previous = new Date(Date.parse(date + 'T00:00:00Z') - 86400000).toISOString().slice(0, 7);
        if (!store.getMonth(previous)) return { ok: true, skipped: true };
        var month = options.buildOverview(previous).month;
        var totals = { zarCents: 0, usdCents: 0 };
        var rate = parseRate(store.getSetting('fx_zar_to_usd', DEFAULT_FX));
        var fx = rate.ok ? rate.normalized : DEFAULT_FX;
        store.listLedger().forEach(function (line) {
          if (line.status !== 'active' || line.monthKey !== previous) return;
          totals.zarCents += line.zarCents;
          var usd = zarCentsToUsdCents(line.zarCents, fx);
          totals.usdCents += usd.ok ? usd.cents : 0;
        });
        var config = settings();
        var groupEnabled = config.sendGroupSummary && /^-[1-9]\d{0,19}$/.test(config.summaryGroupChatId);
        var recipient = groupEnabled ? config.summaryGroupChatId : adminId;
        if (!recipient) return { ok: false, message: 'Admin Telegram ID is missing.' };
        var text = monthlySummaryText(previous, month, totals, fx);
        if (!groupEnabled) text = 'Preview — only sent to you. Group summaries are off or no group is set.\n\n' + text;
        return deliver('summary:' + previous, recipient, text, { kind: groupEnabled ? 'group_summary' : 'summary_preview', monthKey: previous });
      });
    }
  };
}

/** Never expose a raw UrlFetch error or Telegram response: the URL includes a secret. */
function sendTelegramText_(chatId, text) {
  var token = PropertiesService.getScriptProperties().getProperty('BOT_TOKEN');
  if (!token || !/^-?[1-9]\d{0,19}$/.test(String(chatId))) throw new Error('Notifications are not configured.');
  try {
    var response = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      payload: JSON.stringify({ chat_id: String(chatId), text: String(text), link_preview_options: { is_disabled: true } })
    });
    var data = JSON.parse(response.getContentText());
    if (response.getResponseCode() !== 200 || !data.ok) throw new Error('Not delivered');
    return { message_id: data.result.message_id };
  } catch (err) { throw new Error('Telegram notification failed. Check authorization and bot chat access.'); }
}

// No-argument setup is editor-only, never an unauthenticated google.script.run back door.
function requireFeatureEditor_() {
  var active = '';
  try { active = String(Session.getActiveUser().getEmail() || '').toLowerCase(); } catch (err) { active = ''; }
  if (active !== 'your_google_account_email') throw new Error('Run this function in the Apps Script editor as the owner.');
  spreadsheet_(); // Original-sheet guard stays in force.
  if (!PropertiesService.getScriptProperties().getProperty('ADMIN_TELEGRAM_ID')) throw new Error('Set ADMIN_TELEGRAM_ID first.');
}
function installFeatureTriggers_() {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var ss = spreadsheet_();
    ensureSheet_(ss, 'LateFlags', SHEET_TABLES_.LateFlags);
    ensureSheet_(ss, 'NotificationLog', SHEET_TABLES_.NotificationLog);
    var seen = {};
    ScriptApp.getProjectTriggers().forEach(function (trigger) {
      var name = trigger.getHandlerFunction();
      if (name !== 'dailyInstalmentReminders_' && name !== 'monthlyContributionSummary_' && name !== 'keepWarm_') return;
      if (seen[name]) ScriptApp.deleteTrigger(trigger);
      else seen[name] = true;
    });
    if (!seen.dailyInstalmentReminders_) ScriptApp.newTrigger('dailyInstalmentReminders_').timeBased()
      .everyDays(1).atHour(8).nearMinute(57).inTimezone('Africa/Johannesburg').create();
    if (!seen.monthlyContributionSummary_) ScriptApp.newTrigger('monthlyContributionSummary_').timeBased()
      .onMonthDay(1).atHour(8).nearMinute(57).inTimezone('Africa/Johannesburg').create();
    if (!seen.keepWarm_) ScriptApp.newTrigger('keepWarm_').timeBased().everyMinutes(5).create();
    createSheetStore().setSetting('feature_triggers_ready', 'yes');
    return { ok: true, message: 'Timers are ready, around 8:57 am SAST, plus a five-minute keep-warm. Member reminders and group summaries still follow your switches.' };
  } finally { lock.releaseLock(); }
}
function setupTriggers(initData) {
  if (initData) return gasDispatch_('apiSetupTriggers', [initData]);
  requireFeatureEditor_();
  return installFeatureTriggers_();
}
// Safe to expose: it only installs the same timers idempotently and sends nothing.
function authorizeOnce() {
  spreadsheet_();
  if (!PropertiesService.getScriptProperties().getProperty('ADMIN_TELEGRAM_ID')) throw new Error('Set ADMIN_TELEGRAM_ID first.');
  // Harmless request, no Telegram message and no bot token in logs.
  UrlFetchApp.fetch('https://api.telegram.org', { muteHttpExceptions: true });
  ScriptApp.getProjectTriggers();
  return installFeatureTriggers_();
}
function scheduledFeatureService_() {
  return createService(createSheetStore(), {
    adminTelegramId: PropertiesService.getScriptProperties().getProperty('ADMIN_TELEGRAM_ID') || '',
    nowMs: function () { return Date.now(); }, sendMessage: sendTelegramText_
  });
}
function dailyInstalmentReminders_() { return scheduledFeatureService_().runReminders(); }
function monthlyContributionSummary_() { return scheduledFeatureService_().runMonthlySummary(); }
function keepWarm_() {
  var out = { ok: false };
  try {
    var t0 = Date.now();
    var store = createSheetStore();
    if (store && store.isReady()) {
      store.listPeople();
      store.listMonths();
      store.listObligations();
      store.listPayments();
      store.listLinks();
      store.listLedger();
      store.listLateFlags();
      store.getSetting('fx_zar_to_usd', '');
      var service = createService(store, {
        adminTelegramId: PropertiesService.getScriptProperties().getProperty('ADMIN_TELEGRAM_ID') || '',
        nowMs: function () { return Date.now(); }
      });
      service.precomputeCaches();
    }
    var dataMs = Date.now() - t0;
    t0 = Date.now();
    HtmlService.createHtmlOutputFromFile('Index');
    out = { ok: true, dataMs: dataMs, htmlMs: Date.now() - t0 };
    try { console.log('keepWarm dataMs=' + out.dataMs + ' htmlMs=' + out.htmlMs); } catch (e) {}
  } catch (e) {}
  return out;
}
