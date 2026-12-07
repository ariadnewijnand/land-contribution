/**
 * What members and Ari are allowed to do. Talks to a store (the sheet, or memory in tests).
 * You do not need to edit this file.
 */

function createService(store, options) {
  options = options || {};
  var adminId = String(options.adminTelegramId || '').trim();

  function nowMs() {
    return typeof options.nowMs === 'function' ? options.nowMs() : Date.now();
  }

  function nowIso() {
    return new Date(nowMs()).toISOString();
  }

  function today() {
    return sastToday(nowMs());
  }

  function fail(error, message) {
    return { ok: false, error: error, message: message };
  }

  function notReady() {
    if (!store.isReady()) {
      return fail('not_setup', 'The new sheet is not set up yet. In the spreadsheet, choose the Meteornek menu and run Set up tabs.');
    }
    return null;
  }

  function isAdmin(session) {
    return !!(session && adminId && String(session.telegramUserId) === adminId);
  }

  function links() {
    return store.listLinks();
  }

  function linkWithStatus(telegramUserId, status) {
    var rows = links();
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].status === status && String(rows[i].telegramUserId) === String(telegramUserId)) return rows[i];
    }
    return null;
  }

  function approvedForPerson(personId) {
    var rows = links();
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].status === 'approved' && rows[i].personId === personId) return rows[i];
    }
    return null;
  }

  function pendingForPerson(personId) {
    var rows = links();
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].status === 'pending' && rows[i].personId === personId) return rows[i];
    }
    return null;
  }

  var features = createFeatureService(store, {
    adminTelegramId: adminId, nowMs: nowMs, buildOverview: buildOverview,
    sendMessage: options.sendMessage, setupTriggers: options.setupTriggers
  });

  function currentFx() {
    var raw = store.getSetting('fx_zar_to_usd', DEFAULT_FX);
    var parsed = parseRate(raw);
    return parsed.ok ? parsed.normalized : DEFAULT_FX;
  }

  function currentEurZar() {
    var raw = store.getSetting('eur_to_zar', DEFAULT_EUR_TO_ZAR);
    var parsed = parseZarPerEurRate(raw);
    return parsed.ok ? parsed.normalized : DEFAULT_EUR_TO_ZAR;
  }

  function receiptsDrive_() {
    return options.receipts || createReceiptsDrive();
  }

  function ensureReceiptsFolder_() {
    var existing = store.getSetting(RECEIPTS_FOLDER_SETTING, '');
    var folder = receiptsDrive_().ensureFolder(RECEIPTS_FOLDER_NAME, existing);
    if (!folder || !folder.id) throw new Error('Could not create the receipts folder in Google Drive.');
    if (folder.id !== existing) store.setSetting(RECEIPTS_FOLDER_SETTING, folder.id);
    return folder.id;
  }

  function audit(session, action, entity, entityId, detail) {
    store.appendAudit({
      id: store.nextId('aud'),
      at: nowIso(),
      actorTelegramId: String(session && session.telegramUserId ? session.telegramUserId : ''),
      action: action,
      entity: entity,
      entityId: String(entityId || ''),
      detail: cleanText(detail || '', 240)
    });
  }

  function personName(personId) {
    var person = store.getPerson(personId);
    return person ? person.name : '';
  }

  function claimChoices() {
    var people = store.listPeople();
    var choices = [];
    for (var i = 0; i < people.length; i++) {
      if (!people[i].active) continue;
      if (approvedForPerson(people[i].id) || pendingForPerson(people[i].id)) continue;
      choices.push({ id: people[i].id, name: people[i].name });
    }
    choices.sort(function (a, b) {
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
    return choices;
  }

  function myPayments(personId) {
    var rows = store.listPayments();
    var mine = [];
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].personId !== personId) continue;
      mine.push({
        id: rows[i].id,
        monthKey: rows[i].monthKey,
        amountUsdCents: rows[i].amountUsdCents,
        paidOn: rows[i].paidOn,
        note: rows[i].note || '',
        status: rows[i].status,
        submittedAt: rows[i].submittedAt || '',
        parentPaymentId: rows[i].parentPaymentId || '',
        source: rows[i].source || ''
      });
    }
    mine.sort(function (a, b) {
      if (a.paidOn !== b.paidOn) return a.paidOn < b.paidOn ? 1 : -1;
      return a.id < b.id ? 1 : -1;
    });
    return mine;
  }

  function buildOverview(monthKey) {
    ensureRequiredMonths_();
    var months = store.listMonths().sort(function (a, b) {
      return a.monthKey < b.monthKey ? -1 : 1;
    });
    var running = sumConfirmedSince(store.listPayments(), START_MONTH);
    if (!months.length) return { month: null, runningReceivedUsdCents: running, months: [] };
    // From the 28th (SAST) the next month is the default, if it exists.
    // Before the 28th, the latest month on or before the calendar month stays the default.
    var defaultKey = defaultMonthKey_(months);
    var selectedKey = monthKey && store.getMonth(monthKey) ? monthKey : defaultKey;
    var selected = store.getMonth(selectedKey);
    var people = store.listPeople().sort(function (a, b) {
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
    var obligations = store.listObligations(selected.monthKey);
    var payments = store.listPayments().filter(function (payment) {
      return payment.monthKey === selected.monthKey;
    });
    var lateFlags = features.activeLateFlags(selected.monthKey);
    var rows = [];
    for (var i = 0; i < people.length; i++) {
      var person = people[i];
      var obligation = null;
      for (var j = 0; j < obligations.length; j++) {
        if (obligations[j].personId === person.id) obligation = obligations[j];
      }
      var obligationCents = obligation ? obligation.amountUsdCents : 0;
      var mine = [];
      for (var p = 0; p < payments.length; p++) {
        if (payments[p].personId === person.id) mine.push(payments[p]);
      }
      if (obligationCents === 0 && !mine.length) continue;
      var figures = personMonthFigures(obligationCents, mine);
      var shown = [];
      for (var c = 0; c < figures.confirmed.length; c++) {
        shown.push({
          id: figures.confirmed[c].id,
          amountUsdCents: figures.confirmed[c].amountUsdCents,
          paidOn: figures.confirmed[c].paidOn,
          status: 'confirmed',
          label: figures.kind === 'transfer' ? 'One transfer' : 'Instalment ' + (c + 1),
          byAdmin: figures.confirmed[c].source === 'admin'
        });
      }
      for (var d = 0; d < figures.pending.length; d++) {
        shown.push({
          id: figures.pending[d].id,
          amountUsdCents: figures.pending[d].amountUsdCents,
          paidOn: figures.pending[d].paidOn,
          status: 'pending',
          label: 'Pending'
        });
      }
      rows.push({
        personId: person.id,
        name: person.name,
        active: person.active,
        obligationUsdCents: obligationCents,
        confirmedUsdCents: figures.confirmedUsdCents,
        pendingUsdCents: figures.pendingUsdCents,
        outstandingUsdCents: figures.outstandingUsdCents,
        extraUsdCents: figures.extraUsdCents,
        paidInFull: figures.paidInFull,
        kind: figures.kind,
        lateFlag: !figures.paidInFull ? features.publicLateFlag(lateFlags, person.id) : null,
        payments: shown
      });
    }
    var summary = summarizeMonth(rows, selected.targetUsdCents);
    var briefs = [];
    for (var m = 0; m < months.length; m++) {
      briefs.push({ monthKey: months[m].monthKey, label: months[m].label });
    }
    return {
      months: briefs,
      runningReceivedUsdCents: running,
      month: {
        monthKey: selected.monthKey,
        label: selected.label,
        targetUsdCents: summary.targetUsdCents,
        perPersonUsdCents: selected.perPersonUsdCents,
        instalments: selected.instalments || [],
        receivedUsdCents: summary.receivedUsdCents,
        outstandingUsdCents: summary.outstandingUsdCents,
        extraUsdCents: summary.extraUsdCents,
        obligationUsdCents: summary.obligationUsdCents,
        unassignedUsdCents: summary.unassignedUsdCents,
        stillToCollectUsdCents: summary.stillToCollectUsdCents,
        paidInFull: summary.paidInFull,
        peopleCount: summary.peopleCount,
        progressPercent: summary.progressPercent,
        people: rows
      }
    };
  }

  function defaultMonthKey_(months) {
    return defaultMonthKey(months, today());
  }

  function monthFromPrevious_(prev, monthKey) {
    return {
      monthKey: monthKey,
      label: labelForMonth(monthKey),
      targetUsdCents: prev.targetUsdCents,
      perPersonUsdCents: prev.perPersonUsdCents,
      instalments: instalmentsForMonth(prev.instalments, prev.monthKey, monthKey),
      createdAt: nowIso(),
      updatedAt: nowIso()
    };
  }

  function copyObligationsToMonth_(prev, month) {
    var prevObs = store.listObligations(prev.monthKey);
    for (var i = 0; i < prevObs.length; i++) {
      var src = prevObs[i];
      if (store.findObligation(src.personId, month.monthKey)) continue;
      store.insertObligation({
        id: 'ob_' + src.personId + '_' + month.monthKey,
        personId: src.personId,
        monthKey: month.monthKey,
        amountUsdCents: src.amountUsdCents,
        custom: src.custom,
        createdAt: nowIso(),
        updatedAt: nowIso()
      });
    }
    createDefaultObligations(month);
  }

  function ensureRequiredMonths_() {
    var through = requiredThroughMonthKey(today());
    if (!isTrackedMonth(through)) return [];
    var months = store.listMonths().slice().sort(function (a, b) {
      return a.monthKey < b.monthKey ? -1 : 1;
    });
    if (!months.length) return [];
    var have = {};
    var i;
    for (i = 0; i < months.length; i++) have[months[i].monthKey] = months[i];
    var last = months[months.length - 1];
    var created = [];
    var key = nextMonthKey(last.monthKey);
    while (key && key <= through) {
      if (!have[key]) {
        var prev = have[last.monthKey] || last;
        var month = monthFromPrevious_(prev, key);
        store.insertMonth(month);
        copyObligationsToMonth_(prev, month);
        have[key] = month;
        created.push(key);
        audit({ telegramUserId: 'lucas-for-ari' }, 'ensure_month', 'month', key, 'Opened from ' + prev.monthKey);
      }
      last = have[key] || last;
      key = nextMonthKey(key);
    }
    return created;
  }

  function overviewFromCacheOrBuild(monthKey) {
    var created = ensureRequiredMonths_();
    var todayDay = today();
    var meta = null;
    try { meta = getComputedCache_('meta'); } catch (e) { meta = null; }
    if (meta && meta.day !== todayDay) meta = null;
    if (created && created.length) meta = null;
    if (meta && meta.months) {
      var through = requiredThroughMonthKey(todayDay);
      var hasThrough = false;
      for (var mi = 0; mi < meta.months.length; mi++) {
        if (monthKeyOf(meta.months[mi]) === through) hasThrough = true;
      }
      if (!hasThrough) meta = null;
    }
    var selectedKey = monthKey || (meta && defaultMonthKey_(meta.months)) || (meta && meta.defaultKey) || '';
    if (selectedKey) {
      var cachedMonth = null;
      try { cachedMonth = getComputedCache_('ov', selectedKey); } catch (e) { cachedMonth = null; }
      if (cachedMonth && cachedMonth.month && meta && meta.months) {
        return {
          months: meta.months,
          runningReceivedUsdCents: meta.running,
          month: cachedMonth.month,
          cacheHit: true
        };
      }
    }
    var built = buildOverview(monthKey);
    try {
      putComputedCache_('meta', '', {
        day: todayDay,
        defaultKey: defaultMonthKey_(built.months),
        months: built.months,
        running: built.runningReceivedUsdCents
      });
      if (built.month) putComputedCache_('ov', built.month.monthKey, { month: built.month });
    } catch (e) {}
    built.cacheHit = false;
    return built;
  }

  function cachedAdmin(defer) {
    var cached = null;
    try { cached = getComputedCache_('admin'); } catch (e) { cached = null; }
    if (cached && cached.enabled) return cached;
    if (defer) return { enabled: true, deferred: true };
    var bundle = adminBundle();
    try { putComputedCache_('admin', '', bundle); } catch (e) {}
    return bundle;
  }

  function adminBundle() {
    var pendingPayments = [];
    var payments = store.listPayments();
    for (var i = 0; i < payments.length; i++) {
      if (payments[i].status !== 'pending') continue;
      pendingPayments.push({
        id: payments[i].id,
        personId: payments[i].personId,
        personName: personName(payments[i].personId),
        monthKey: payments[i].monthKey,
        amountUsdCents: payments[i].amountUsdCents,
        paidOn: payments[i].paidOn,
        note: payments[i].note || '',
        submittedAt: payments[i].submittedAt || ''
      });
    }
    pendingPayments.sort(function (a, b) {
      return a.submittedAt < b.submittedAt ? -1 : 1;
    });

    var pendingClaims = [];
    var allLinks = links();
    for (var c = 0; c < allLinks.length; c++) {
      if (allLinks[c].status !== 'pending') continue;
      pendingClaims.push({
        id: allLinks[c].id,
        personId: allLinks[c].personId,
        personName: personName(allLinks[c].personId),
        telegramUserId: String(allLinks[c].telegramUserId),
        username: allLinks[c].username || '',
        firstName: allLinks[c].firstName || '',
        requestedAt: allLinks[c].requestedAt || ''
      });
    }

    var people = store.listPeople().sort(function (a, b) {
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
    var roster = [];
    for (var n = 0; n < people.length; n++) {
      var link = null;
      for (var k = 0; k < allLinks.length; k++) {
        if (allLinks[k].personId === people[n].id && (allLinks[k].status === 'approved' || allLinks[k].status === 'pending')) {
          if (!link || allLinks[k].status === 'approved') link = allLinks[k];
        }
      }
      roster.push({
        id: people[n].id,
        name: people[n].name,
        active: people[n].active,
        joinedMonth: people[n].joinedMonth,
        linkStatus: link ? link.status : 'none',
        linkId: link ? link.id : '',
        telegramUserId: link ? String(link.telegramUserId) : ''
      });
    }

    var monthRows = store.listMonths().sort(function (a, b) {
      return a.monthKey < b.monthKey ? -1 : 1;
    });
    var monthAdmin = [];
    for (var m = 0; m < monthRows.length; m++) {
      var obs = store.listObligations(monthRows[m].monthKey);
      var amounts = [];
      for (var o = 0; o < obs.length; o++) {
        amounts.push({
          personId: obs[o].personId,
          name: personName(obs[o].personId),
          amountUsdCents: obs[o].amountUsdCents,
          custom: !!obs[o].custom
        });
      }
      amounts.sort(function (a, b) {
        return a.name < b.name ? -1 : 1;
      });
      monthAdmin.push({
        monthKey: monthRows[m].monthKey,
        label: monthRows[m].label,
        targetUsdCents: monthRows[m].targetUsdCents,
        perPersonUsdCents: monthRows[m].perPersonUsdCents,
        instalments: monthRows[m].instalments || [],
        amounts: amounts
      });
    }

    return {
      enabled: true,
      pendingPayments: pendingPayments,
      pendingClaims: pendingClaims,
      people: roster,
      months: monthAdmin,
      settings: features.settings(),
      lateFlags: features.adminLateFlags()
    };
  }

  function viewerFor(session, link) {
    return {
      telegramUserId: String(session.telegramUserId),
      firstName: session.firstName || '',
      isAdmin: isAdmin(session),
      personId: link ? link.personId : '',
      personName: link ? personName(link.personId) : ''
    };
  }

  function readyPayload(session, link, monthKey, opts) {
    opts = opts || {};
    var overview = overviewFromCacheOrBuild(monthKey);
    return {
      ok: true,
      state: 'ready',
      viewer: viewerFor(session, link),
      months: overview.months,
      month: overview.month,
      runningReceivedUsdCents: overview.runningReceivedUsdCents,
      myPayments: link ? myPayments(link.personId) : [],
      fx: currentFx(),
      paymentDetails: features.settings().paymentDetails,
      admin: isAdmin(session) ? cachedAdmin(!!opts.deferAdmin) : { enabled: false },
      cacheHit: !!overview.cacheHit
    };
  }

  function requireReader(session) {
    var setupError = notReady();
    if (setupError) return setupError;
    if (!session || !session.telegramUserId) return fail('not_linked', 'Open the app from the bot menu.');
    if (isAdmin(session) || linkWithStatus(session.telegramUserId, 'approved')) return null;
    return fail('not_linked', 'Ari still needs to confirm your name.');
  }

  function ensureObligationsForPerson(person, createdFlag) {
    var months = store.listMonths();
    for (var i = 0; i < months.length; i++) {
      if (months[i].monthKey < person.joinedMonth) continue;
      if (store.findObligation(person.id, months[i].monthKey)) continue;
      var obligation = {
        id: 'ob_' + person.id + '_' + months[i].monthKey,
        personId: person.id,
        monthKey: months[i].monthKey,
        amountUsdCents: months[i].perPersonUsdCents,
        custom: false,
        createdAt: nowIso(),
        updatedAt: nowIso()
      };
      store.insertObligation(obligation);
      if (createdFlag) createdFlag[obligation.id] = true;
    }
  }

  function createDefaultObligations(month, createdFlag) {
    var people = store.listPeople();
    for (var i = 0; i < people.length; i++) {
      if (!people[i].active) continue;
      if (people[i].joinedMonth > month.monthKey) continue;
      if (store.findObligation(people[i].id, month.monthKey)) continue;
      var obligation = {
        id: 'ob_' + people[i].id + '_' + month.monthKey,
        personId: people[i].id,
        monthKey: month.monthKey,
        amountUsdCents: month.perPersonUsdCents,
        custom: false,
        createdAt: nowIso(),
        updatedAt: nowIso()
      };
      store.insertObligation(obligation);
      if (createdFlag) createdFlag[obligation.id] = true;
    }
  }

  return {
    bootstrap: function (session, monthKey, opts) {
      var setupError = notReady();
      if (setupError) return setupError;
      features.seedPaymentDetails();
      var approved = linkWithStatus(session.telegramUserId, 'approved');
      if (!approved && !isAdmin(session)) {
        var pending = linkWithStatus(session.telegramUserId, 'pending');
        if (pending) {
          return {
            ok: true,
            state: 'waiting',
            telegramUserId: String(session.telegramUserId),
            personName: personName(pending.personId) || 'your name'
          };
        }
        return {
          ok: true,
          state: 'pick',
          telegramUserId: String(session.telegramUserId),
          people: claimChoices()
        };
      }
      return readyPayload(session, approved, monthKey, opts);
    },

    getMonth: function (session, monthKey) {
      var denied = requireReader(session);
      if (denied) return denied;
      if (!isTrackedMonth(monthKey) || !store.getMonth(monthKey)) {
        return fail('bad_month', 'That month is not on the list yet.');
      }
      var approved = linkWithStatus(session.telegramUserId, 'approved');
      var overview = overviewFromCacheOrBuild(monthKey);
      return {
        ok: true,
        month: overview.month,
        runningReceivedUsdCents: overview.runningReceivedUsdCents,
        myPayments: approved ? myPayments(approved.personId) : [],
        fx: currentFx(),
        cacheHit: !!overview.cacheHit
      };
    },

    getAdmin: function (session) {
      var denied = requireReader(session);
      if (denied) return denied;
      if (!isAdmin(session)) return fail('not_admin', 'Only Ari can open admin.');
      return { ok: true, admin: cachedAdmin(false) };
    },

    precomputeCaches: function () {
      var months = store.listMonths() || [];
      overviewFromCacheOrBuild('');
      for (var i = 0; i < months.length; i++) overviewFromCacheOrBuild(months[i].monthKey);
      cachedAdmin(false);
      return { ok: true, months: months.length };
    },

    claimIdentity: function (session, personId) {
      var setupError = notReady();
      if (setupError) return setupError;
      if (!session || !session.telegramUserId) return fail('not_linked', 'Open the app from the bot menu.');
      return store.withLock(function () {
        if (linkWithStatus(session.telegramUserId, 'approved')) {
          return fail('already_linked', 'Your name is already confirmed.');
        }
        if (linkWithStatus(session.telegramUserId, 'pending')) {
          return fail('already_waiting', 'Ari already has a request from you.');
        }
        var person = store.getPerson(personId);
        if (!person || !person.active) return fail('bad_person', 'Pick a name from the list.');
        if (approvedForPerson(person.id) || pendingForPerson(person.id)) {
          return fail('taken', 'That name is already taken or waiting. Pick another, or ask Ari.');
        }
        var link = {
          id: store.nextId('link'),
          personId: person.id,
          telegramUserId: String(session.telegramUserId),
          username: cleanText(session.username || '', 64),
          firstName: cleanText(session.firstName || '', 64),
          status: 'pending',
          requestedAt: nowIso(),
          decidedAt: '',
          decidedBy: ''
        };
        store.insertLink(link);
        audit(session, 'claim', 'link', link.id, person.id);
        features.notifyAdmin('claim', link.id, claimPingText(person.name, link));
        return { ok: true, state: 'waiting', personName: person.name };
      });
    },

    decideClaim: function (session, linkId, decision) {
      if (!isAdmin(session)) return fail('not_admin', 'Only Ari can confirm a name.');
      if (decision !== 'approve' && decision !== 'reject') return fail('bad_decision', 'Choose approve or reject.');
      return store.withLock(function () {
        var link = store.getLink(linkId);
        if (!link) return fail('not_found', 'That request was not found.');
        var next = decision === 'approve' ? 'approved' : 'rejected';
        if (link.status === next) return { ok: true, idempotent: true };
        if (link.status !== 'pending') return fail('already_decided', 'That request was already handled.');
        if (decision === 'approve') {
          var personLink = approvedForPerson(link.personId);
          if (personLink && personLink.id !== link.id) return fail('taken', 'That name is already linked.');
          var telegramLink = linkWithStatus(link.telegramUserId, 'approved');
          if (telegramLink && telegramLink.id !== link.id) return fail('taken', 'That Telegram account is already linked.');
        }
        link.status = next;
        link.decidedAt = nowIso();
        link.decidedBy = String(session.telegramUserId);
        store.updateLink(link);
        audit(session, decision + '_claim', 'link', link.id, link.personId);
        return { ok: true, idempotent: false };
      });
    },

    revokeLink: function (session, linkId) {
      if (!isAdmin(session)) return fail('not_admin', 'Only Ari can remove a link.');
      return store.withLock(function () {
        var link = store.getLink(linkId);
        if (!link || link.status !== 'approved') return fail('not_found', 'That link was not found.');
        link.status = 'revoked';
        link.decidedAt = nowIso();
        link.decidedBy = String(session.telegramUserId);
        store.updateLink(link);
        audit(session, 'revoke_link', 'link', link.id, link.personId);
        return { ok: true };
      });
    },

    premap: function (session, personId, telegramUserId) {
      if (!isAdmin(session)) return fail('not_admin', 'Only Ari can link a Telegram ID.');
      var telegramId = String(telegramUserId || '').trim();
      if (!/^[1-9]\d{0,19}$/.test(telegramId)) {
        return fail('bad_id', 'Enter the numeric Telegram ID, not a @username.');
      }
      return store.withLock(function () {
        var person = store.getPerson(personId);
        if (!person || !person.active) return fail('bad_person', 'Choose an active person.');
        var existingPerson = approvedForPerson(person.id);
        if (existingPerson && String(existingPerson.telegramUserId) === telegramId) {
          return { ok: true, idempotent: true };
        }
        if (existingPerson) return fail('taken', person.name + ' is already linked. Remove that link first.');
        var existingTelegram = linkWithStatus(telegramId, 'approved');
        if (existingTelegram) return fail('taken', 'That Telegram ID is already linked to someone else.');
        if (pendingForPerson(person.id)) return fail('taken', 'Someone is already waiting for that name. Approve or reject them first.');
        if (linkWithStatus(telegramId, 'pending')) {
          return fail('taken', 'That Telegram ID already has a request waiting. Approve or reject it first.');
        }
        var link = {
          id: store.nextId('link'),
          personId: person.id,
          telegramUserId: telegramId,
          username: '',
          firstName: '',
          status: 'approved',
          requestedAt: nowIso(),
          decidedAt: nowIso(),
          decidedBy: String(session.telegramUserId)
        };
        store.insertLink(link);
        audit(session, 'premap', 'link', link.id, person.id);
        return { ok: true, idempotent: false };
      });
    },

    submitPayment: function (session, input) {
      input = input || {};
      var setupError = notReady();
      if (setupError) return setupError;
      var link = linkWithStatus(session.telegramUserId, 'approved');
      if (!link) return fail('not_linked', 'Confirm your name before logging a payment.');
      var person = store.getPerson(link.personId);
      if (!person || !person.active) return fail('inactive', 'Your name is paused. Ask Ari.');
      var amount = parseUsdToCents(input.amountUsd, { maxCents: MAX_PAYMENT_CENTS });
      if (!amount.ok) return fail('bad_amount', 'Enter an amount in dollars, like 200 or 200.00.');
      if (!isValidDateOnly(String(input.paidOn || ''))) return fail('bad_date', 'Enter the date you sent the money.');
      if (input.paidOn > today()) return fail('bad_date', 'That date is still in the future.');
      if (input.paidOn < '2026-08-01') return fail('bad_date', 'Use a date on or after 1 Aug 2026.');
      if (!isTrackedMonth(input.monthKey) || !store.getMonth(input.monthKey)) {
        return fail('bad_month', 'Choose the contribution month this payment is for.');
      }
      var note = cleanText(input.note || '', 140);
      var key = String(input.idempotencyKey || '');
      if (!/^[A-Za-z0-9_-]{8,80}$/.test(key)) return fail('bad_key', 'Please try sending that again.');
      return store.withLock(function () {
        var existing = store.findPaymentByIdempotency(person.id, key);
        if (existing) return { ok: true, payment: myPayments(person.id).filter(function (row) { return row.id === existing.id; })[0], idempotent: true };
        var payment = {
          id: store.nextId('pay'),
          personId: person.id,
          monthKey: input.monthKey,
          amountUsdCents: amount.cents,
          paidOn: input.paidOn,
          note: note,
          status: 'pending',
          idempotencyKey: key,
          source: 'member',
          submittedAt: nowIso(),
          decidedAt: '',
          decidedBy: '',
          telegramUserId: String(session.telegramUserId)
        };
        store.insertPayment(payment);
        audit(session, 'submit_payment', 'payment', payment.id, payment.monthKey + ' ' + payment.amountUsdCents);
        features.notifyAdmin('payment', payment.id, paymentPingText(person.name, payment));
        return {
          ok: true,
          idempotent: false,
          payment: {
            id: payment.id,
            monthKey: payment.monthKey,
            amountUsdCents: payment.amountUsdCents,
            paidOn: payment.paidOn,
            note: payment.note,
            status: payment.status,
            submittedAt: payment.submittedAt
          }
        };
      });
    },

    adminLogPayment: function (session, input) {
      input = input || {};
      if (!isAdmin(session)) return fail('not_admin', 'Only Ari can log a payment for someone.');
      var setupError = notReady();
      if (setupError) return setupError;
      var person = store.getPerson(String(input.personId || ''));
      if (!person) return fail('bad_person', 'Choose who this payment is from.');
      if (!person.active) return fail('inactive', person.name + ' is paused. Activate them first.');
      var amount = parseUsdToCents(input.amountUsd, { maxCents: MAX_PAYMENT_CENTS });
      if (!amount.ok) return fail('bad_amount', 'Enter an amount in dollars, like 200 or 200.00.');
      if (!isValidDateOnly(String(input.paidOn || ''))) return fail('bad_date', 'Enter the date the money was sent.');
      if (input.paidOn > today()) return fail('bad_date', 'That date is still in the future.');
      if (input.paidOn < '2026-08-01') return fail('bad_date', 'Use a date on or after 1 Aug 2026.');
      if (!isTrackedMonth(input.monthKey) || !store.getMonth(input.monthKey)) {
        return fail('bad_month', 'Choose the contribution month this payment is for.');
      }
      var note = cleanText(input.note || '', 140);
      var key = String(input.idempotencyKey || '');
      if (!/^[A-Za-z0-9_-]{8,80}$/.test(key)) return fail('bad_key', 'Please try sending that again.');
      return store.withLock(function () {
        var existing = store.findPaymentByIdempotency(person.id, key);
        if (existing) return { ok: true, idempotent: true, paymentId: existing.id, status: existing.status };
        var stamp = nowIso();
        var payment = {
          id: store.nextId('pay'),
          personId: person.id,
          monthKey: input.monthKey,
          amountUsdCents: amount.cents,
          paidOn: input.paidOn,
          note: note,
          status: 'confirmed',
          idempotencyKey: key,
          source: 'admin',
          submittedAt: stamp,
          decidedAt: stamp,
          decidedBy: String(session.telegramUserId),
          telegramUserId: String(session.telegramUserId)
        };
        store.insertPayment(payment);
        features.clearPaidLateFlags(person.id, payment.monthKey);
        audit(session, 'admin_log_payment', 'payment', payment.id,
          payment.monthKey + ' ' + payment.amountUsdCents + ' logged by admin for ' + person.name);
        // No Telegram pings: the member may have no linked Telegram, and Ari logged it herself.
        return { ok: true, idempotent: false, paymentId: payment.id, status: payment.status, personName: person.name };
      });
    },

    decidePayment: function (session, paymentId, decision) {
      if (!isAdmin(session)) return fail('not_admin', 'Only Ari can confirm or reject a payment.');
      if (decision !== 'confirm' && decision !== 'reject') return fail('bad_decision', 'Choose confirm or reject.');
      return store.withLock(function () {
        var payment = store.getPayment(paymentId);
        if (!payment) return fail('not_found', 'That payment was not found.');
        var next = decision === 'confirm' ? 'confirmed' : 'rejected';
        if (payment.status === next) return { ok: true, idempotent: true, status: payment.status };
        if (payment.status !== 'pending') {
          return fail('already_decided', 'That payment was already ' + payment.status + '.');
        }
        payment.status = next;
        payment.decidedAt = nowIso();
        payment.decidedBy = String(session.telegramUserId);
        store.updatePayment(payment);
        if (next === 'confirmed') features.clearPaidLateFlags(payment.personId, payment.monthKey);
        audit(session, decision + '_payment', 'payment', payment.id, payment.monthKey + ' ' + payment.amountUsdCents);
        return { ok: true, idempotent: false, status: payment.status };
      });
    },

    splitPayment: function (session, paymentId, sharesInput) {
      if (!isAdmin(session)) return fail('not_admin', 'Only Ari can split a payment.');
      if (paymentId && typeof paymentId === 'object' && !normalizeShareList(paymentId).length) {
        sharesInput = paymentId.shares;
        paymentId = paymentId.paymentId;
      }
      return store.withLock(function () {
        if (store.ensureTableHeaders) store.ensureTableHeaders('Payments');
        var payment = store.getPayment(paymentId);
        if (!payment) return fail('not_found', 'That payment was not found.');
        if (payment.parentPaymentId) {
          return fail('bad_split', 'That payment is already part of a split.');
        }

        function childrenOf(parentId) {
          return store.listPayments().filter(function (row) {
            return row.parentPaymentId === parentId;
          });
        }
        function sameShares(existing, wanted) {
          if (existing.length !== wanted.length) return false;
          var byPerson = {};
          for (var c = 0; c < existing.length; c++) {
            byPerson[existing[c].personId] = existing[c].amountUsdCents;
          }
          for (var s = 0; s < wanted.length; s++) {
            if (byPerson[wanted[s].personId] !== wanted[s].amountUsdCents) return false;
          }
          return true;
        }

        var children = childrenOf(payment.id);
        var childTotal = 0;
        for (var t = 0; t < children.length; t++) childTotal += children[t].amountUsdCents;
        // After a completed split the parent holds only the remainder. Recover the original total
        // from remainder + children so a retry with the same shares stays idempotent.
        var totalCents = payment.amountUsdCents;
        if (payment.status === 'confirmed' && childTotal > 0) {
          totalCents = payment.amountUsdCents + childTotal;
        }
        var parsed = parseSplitShares(totalCents, sharesInput);
        if (!parsed.ok) return parsed;

        var namedShares = [];
        for (var i = 0; i < parsed.shares.length; i++) {
          var share = parsed.shares[i];
          if (share.personId === payment.personId) {
            return fail('bad_split', 'Choose someone other than the person who sent the payment.');
          }
          var other = store.getPerson(share.personId);
          if (!other) return fail('bad_split', 'That person was not found.');
          namedShares.push({
            personId: share.personId,
            name: other.name,
            amountUsdCents: share.amountUsdCents
          });
        }
        if (payment.status === 'confirmed' && sameShares(children, namedShares) && payment.amountUsdCents === parsed.remainderCents) {
          return { ok: true, idempotent: true, status: 'confirmed', remainderUsdCents: payment.amountUsdCents };
        }
        if (payment.status !== 'pending') {
          return fail('already_decided', 'That payment was already ' + payment.status + '.');
        }
        if (children.length && !sameShares(children, namedShares)) {
          return fail('already_decided', 'That payment was already split.');
        }

        var payerName = personName(payment.personId) || payment.personId;
        var stamp = nowIso();
        var adminId = String(session.telegramUserId);
        var created = [];
        for (var n = 0; n < namedShares.length; n++) {
          var item = namedShares[n];
          var key = ('split_' + payment.id + '_' + item.personId).slice(0, 80);
          var existing = store.findPaymentByIdempotency(item.personId, key);
          if (existing && existing.parentPaymentId === payment.id) {
            created.push(existing);
            continue;
          }
          if (existing) return fail('already_decided', 'A split row for that person already exists.');
          var child = {
            id: store.nextId('pay'),
            personId: item.personId,
            monthKey: payment.monthKey,
            amountUsdCents: item.amountUsdCents,
            paidOn: payment.paidOn,
            note: formatSplitChildNote(payerName, item.name),
            status: 'confirmed',
            idempotencyKey: key,
            source: 'split',
            submittedAt: payment.submittedAt || stamp,
            decidedAt: stamp,
            decidedBy: adminId,
            telegramUserId: '',
            parentPaymentId: payment.id
          };
          store.insertPayment(child);
          created.push(child);
        }

        payment.amountUsdCents = parsed.remainderCents;
        payment.note = composeSplitPayerNote(formatSplitPayerNote(namedShares), payment.note);
        payment.status = 'confirmed';
        payment.decidedAt = stamp;
        payment.decidedBy = adminId;
        store.updatePayment(payment);
        features.clearPaidLateFlags(payment.personId, payment.monthKey);
        for (var f = 0; f < namedShares.length; f++) {
          features.clearPaidLateFlags(namedShares[f].personId, payment.monthKey);
        }
        var detailParts = [];
        for (var d = 0; d < namedShares.length; d++) {
          detailParts.push(namedShares[d].personId + ' ' + namedShares[d].amountUsdCents);
        }
        audit(session, 'split_payment', 'payment', payment.id, payment.monthKey + ' remainder ' + parsed.remainderCents + ' ' + detailParts.join(', '));
        return {
          ok: true,
          idempotent: false,
          status: 'confirmed',
          remainderUsdCents: parsed.remainderCents,
          shares: namedShares
        };
      });
    },

    getLedger: function (session, monthKey) {
      var denied = requireReader(session);
      if (denied) return denied;
      var fx = currentFx();
      var rows = store.listLedger().filter(function (line) {
        return line.status === 'active';
      });
      function withUsd(line) {
        var usd = zarCentsToUsdCents(line.zarCents, fx);
        var typ = normalizeLedgerType(line.entryType, 'transfer');
        var feeZar = typ === 'transfer' && line.feeZarCents > 0 ? line.feeZarCents : 0;
        var feeUsd = feeZar ? zarCentsToUsdCents(feeZar, fx) : { ok: true, cents: 0 };
        return {
          id: line.id,
          date: line.date,
          description: line.description,
          zarCents: line.zarCents,
          usdCents: usd.ok ? usd.cents : 0,
          monthKey: line.monthKey,
          entryType: typ,
          hasReceipt: !!(line.receiptFileId && typ === 'direct'),
          feeEurCents: typ === 'transfer' && line.feeEurCents > 0 ? line.feeEurCents : 0,
          feeZarCents: feeZar,
          feeUsdCents: feeUsd.ok ? feeUsd.cents : 0
        };
      }
      var all = rows.map(withUsd);
      var cumulative = { zarCents: 0, usdCents: 0 };
      for (var i = 0; i < all.length; i++) {
        cumulative.zarCents += all[i].zarCents;
        cumulative.usdCents += all[i].usdCents;
      }
      var monthFilter = monthKey && monthKey !== 'all' ? monthKey : '';
      var lines = all.filter(function (line) {
        return !monthFilter || line.monthKey === monthFilter;
      });
      lines.sort(function (a, b) {
        if (a.date !== b.date) return a.date < b.date ? 1 : -1;
        return a.id < b.id ? 1 : -1;
      });
      var monthTotals = { zarCents: 0, usdCents: 0 };
      var transferTotals = { zarCents: 0, usdCents: 0 };
      var directTotals = { zarCents: 0, usdCents: 0 };
      var feeTotals = { zarCents: 0, usdCents: 0, eurCents: 0, count: 0 };
      for (var n = 0; n < lines.length; n++) {
        monthTotals.zarCents += lines[n].zarCents;
        monthTotals.usdCents += lines[n].usdCents;
        if (lines[n].entryType === 'direct') {
          directTotals.zarCents += lines[n].zarCents;
          directTotals.usdCents += lines[n].usdCents;
        } else {
          transferTotals.zarCents += lines[n].zarCents;
          transferTotals.usdCents += lines[n].usdCents;
          if (lines[n].feeZarCents > 0) {
            feeTotals.zarCents += lines[n].feeZarCents;
            feeTotals.usdCents += lines[n].feeUsdCents || 0;
            feeTotals.eurCents += lines[n].feeEurCents || 0;
            feeTotals.count += 1;
          }
        }
      }
      var receivedUsdCents = 0;
      var priorReceivedUsdCents = 0;
      var allReceivedUsdCents = 0;
      var payments = store.listPayments();
      for (var p = 0; p < payments.length; p++) {
        if (payments[p].status !== 'confirmed') continue;
        allReceivedUsdCents += payments[p].amountUsdCents;
        if (monthFilter && payments[p].monthKey < monthFilter) {
          priorReceivedUsdCents += payments[p].amountUsdCents;
        }
        if (monthFilter && payments[p].monthKey !== monthFilter) continue;
        receivedUsdCents += payments[p].amountUsdCents;
      }
      var priorOutZarCents = 0;
      var allFeeZarCents = 0;
      var allFeeUsdCents = 0;
      var allFeeEurCents = 0;
      var allFeeCount = 0;
      for (var r = 0; r < all.length; r++) {
        if (all[r].feeZarCents > 0) {
          allFeeZarCents += all[r].feeZarCents;
          allFeeUsdCents += all[r].feeUsdCents || 0;
          allFeeEurCents += all[r].feeEurCents || 0;
          allFeeCount += 1;
          if (monthFilter && all[r].monthKey < monthFilter) priorOutZarCents += all[r].feeZarCents;
        }
        if (monthFilter && all[r].monthKey < monthFilter) priorOutZarCents += all[r].zarCents;
      }
      var monthOutZarCents = monthTotals.zarCents + feeTotals.zarCents;
      var monthPos = companyPosition(receivedUsdCents, monthOutZarCents, fx);
      var receivedZarCents = monthPos.receivedZarCents;
      var stillZarCents = monthPos.stillZarCents;
      var hasEarlierMonths = !!(monthFilter && monthFilter > START_MONTH);
      var carryPos = companyPosition(priorReceivedUsdCents, priorOutZarCents, fx);
      var overallReceivedUsdCents = monthFilter ? (priorReceivedUsdCents + receivedUsdCents) : allReceivedUsdCents;
      var overallOutZarCents = monthFilter ? (priorOutZarCents + monthOutZarCents) : (cumulative.zarCents + allFeeZarCents);
      var overallPos = companyPosition(overallReceivedUsdCents, overallOutZarCents, fx);
      var allPos = companyPosition(allReceivedUsdCents, cumulative.zarCents + allFeeZarCents, fx);
      var suggestedFee = eurCentsToZarCents(DEFAULT_TRANSFER_FEE_EUR * 100, currentEurZar());
      return {
        ok: true,
        fx: fx,
        eurToZar: currentEurZar(),
        defaultFeeEur: DEFAULT_TRANSFER_FEE_EUR,
        suggestedFeeZarCents: suggestedFee.ok ? suggestedFee.cents : 0,
        lines: lines,
        monthKey: monthFilter || 'all',
        monthTotals: monthTotals,
        transferTotals: transferTotals,
        directTotals: directTotals,
        feeTotals: feeTotals,
        receivedUsdCents: receivedUsdCents,
        receivedZarCents: receivedZarCents,
        still: {
          zarCents: stillZarCents,
          usdCents: monthPos.stillUsdCents,
          ahead: monthPos.ahead
        },
        hasEarlierMonths: hasEarlierMonths,
        carryover: {
          present: hasEarlierMonths,
          zarCents: carryPos.stillZarCents,
          usdCents: carryPos.stillUsdCents,
          ahead: carryPos.ahead
        },
        overall: {
          zarCents: overallPos.stillZarCents,
          usdCents: overallPos.stillUsdCents,
          ahead: overallPos.ahead
        },
        all: {
          receivedUsdCents: allPos.receivedUsdCents,
          receivedZarCents: allPos.receivedZarCents,
          outflowZarCents: allPos.outflowZarCents,
          outflowUsdCents: allPos.outflowUsdCents,
          feeZarCents: allFeeZarCents,
          feeUsdCents: allFeeUsdCents,
          feeEurCents: allFeeEurCents,
          feeCount: allFeeCount,
          stillZarCents: allPos.stillZarCents,
          stillUsdCents: allPos.stillUsdCents,
          ahead: allPos.ahead
        },
        cumulative: cumulative
      };
    },

    saveLedger: function (session, input) {
      if (!isAdmin(session)) return fail('not_admin', 'Only Ari can change money to the company.');
      input = input || {};
      var description = cleanText(input.description || '', 160);
      if (description.length < 2) return fail('bad_description', 'Add a short description.');
      if (!isValidDateOnly(String(input.date || ''))) return fail('bad_date', 'Enter the date.');
      if (input.date > today()) return fail('bad_date', 'That date is still in the future.');
      if (input.date < '2026-08-01') return fail('bad_date', 'Use a date on or after 1 Aug 2026.');
      var zar = parseZarToCents(input.zar);
      if (!zar.ok) return fail('bad_amount', 'Enter the rand amount, like 1500.00.');
      var monthKey = input.monthKey ? String(input.monthKey) : String(input.date).slice(0, 7);
      if (!isTrackedMonth(monthKey)) return fail('bad_month', 'That month is before Aug 2026.');
      var rawType = input.entryType != null ? input.entryType : input.entry_type;
      var entryType;
      if (rawType == null || String(rawType).trim() === '') {
        entryType = 'transfer';
      } else {
        entryType = normalizeLedgerType(rawType);
        if (!entryType) return fail('bad_type', 'Choose Transfer to company account or Paid directly by Ari.');
      }
      return store.withLock(function () {
        if (typeof store.ensureTableHeaders === 'function') store.ensureTableHeaders('CompanyLedger');
        if (input.id) {
          var existing = store.getLedger(input.id);
          if (!existing || existing.status !== 'active') return fail('not_found', 'That line was not found.');
          var editedFee = resolveTransferFee(input, {
            entryType: entryType,
            isNew: false,
            existing: existing,
            eurToZar: currentEurZar()
          });
          if (!editedFee.ok) return fail(editedFee.error, editedFee.message);
          existing.date = input.date;
          existing.description = description;
          existing.zarCents = zar.cents;
          existing.monthKey = monthKey;
          existing.entryType = entryType;
          existing.feeEurCents = editedFee.feeEurCents;
          existing.feeZarCents = editedFee.feeZarCents;
          existing.updatedAt = nowIso();
          store.updateLedger(existing);
          audit(session, 'edit_ledger', 'ledger', existing.id, monthKey + ' ' + zar.cents);
          return { ok: true, id: existing.id };
        }
        var createdFee = resolveTransferFee(input, {
          entryType: entryType,
          isNew: true,
          eurToZar: currentEurZar()
        });
        if (!createdFee.ok) return fail(createdFee.error, createdFee.message);
        var line = {
          id: store.nextId('cmp'),
          date: input.date,
          description: description,
          zarCents: zar.cents,
          monthKey: monthKey,
          entryType: entryType,
          status: 'active',
          createdAt: nowIso(),
          createdBy: String(session.telegramUserId),
          updatedAt: nowIso(),
          feeEurCents: createdFee.feeEurCents,
          feeZarCents: createdFee.feeZarCents
        };
        store.insertLedger(line);
        audit(session, 'add_ledger', 'ledger', line.id, monthKey + ' ' + zar.cents);
        return { ok: true, id: line.id };
      });
    },

    voidLedger: function (session, id) {
      if (!isAdmin(session)) return fail('not_admin', 'Only Ari can remove a company line.');
      return store.withLock(function () {
        var line = store.getLedger(id);
        if (!line || line.status !== 'active') return fail('not_found', 'That line was not found.');
        line.status = 'void';
        line.updatedAt = nowIso();
        store.updateLedger(line);
        audit(session, 'void_ledger', 'ledger', line.id, line.monthKey);
        return { ok: true };
      });
    },

    saveReceipt: function (session, input) {
      if (!isAdmin(session)) return fail('not_admin', 'Only Ari can add a receipt.');
      input = input || {};
      var parsed = parseReceiptImage(input.image || input.imageBase64 || input.dataUrl || '');
      if (!parsed.ok) return fail(parsed.error, parsed.message);
      var id = String(input.id || '');
      if (!id) return fail('not_found', 'That line was not found.');
      return store.withLock(function () {
        if (typeof store.ensureTableHeaders === 'function') store.ensureTableHeaders('CompanyLedger');
        var line = store.getLedger(id);
        if (!line || line.status !== 'active') return fail('not_found', 'That line was not found.');
        if (normalizeLedgerType(line.entryType, 'transfer') !== 'direct') {
          return fail('bad_type', 'Receipts can be added to costs paid directly by Ari.');
        }
        var filename = receiptFileName(line.id, line.date);
        try {
          var folderId = ensureReceiptsFolder_();
          var savedFile = receiptsDrive_().saveJpeg(folderId, filename, parsed.base64);
          var previous = line.receiptFileId || '';
          line.receiptFileId = savedFile.id;
          line.updatedAt = nowIso();
          store.updateLedger(line);
          if (previous && previous !== savedFile.id) {
            try { receiptsDrive_().trash(previous); } catch (trashErr) {}
          }
          audit(session, previous ? 'replace_receipt' : 'add_receipt', 'ledger', line.id, filename);
          return { ok: true, id: line.id };
        } catch (err) {
          return fail('drive_error', publicErrorMessage(err));
        }
      });
    },

    getReceipt: function (session, id) {
      var denied = requireReader(session);
      if (denied) return denied;
      var line = store.getLedger(String(id || ''));
      if (!line || line.status !== 'active' || normalizeLedgerType(line.entryType, 'transfer') !== 'direct' || !line.receiptFileId) {
        return fail('not_found', 'That receipt was not found.');
      }
      try {
        var file = receiptsDrive_().getJpeg(line.receiptFileId);
        return {
          ok: true,
          mimeType: file.mimeType || 'image/jpeg',
          image: 'data:' + (file.mimeType || 'image/jpeg') + ';base64,' + file.base64,
          fileName: receiptFileName(line.id, line.date)
        };
      } catch (err) {
        return fail('drive_error', publicErrorMessage(err));
      }
    },

    removeReceipt: function (session, id) {
      if (!isAdmin(session)) return fail('not_admin', 'Only Ari can remove a receipt.');
      return store.withLock(function () {
        var line = store.getLedger(String(id || ''));
        if (!line || line.status !== 'active') return fail('not_found', 'That line was not found.');
        var previous = line.receiptFileId || '';
        if (!previous) return fail('not_found', 'That line does not have a receipt.');
        try {
          receiptsDrive_().trash(previous);
        } catch (err) {
          return fail('drive_error', publicErrorMessage(err));
        }
        line.receiptFileId = '';
        line.updatedAt = nowIso();
        store.updateLedger(line);
        audit(session, 'remove_receipt', 'ledger', line.id, receiptFileName(line.id, line.date));
        return { ok: true, id: line.id };
      });
    },

    savePerson: function (session, input) {
      if (!isAdmin(session)) return fail('not_admin', 'Only Ari can change the people list.');
      input = input || {};
      var name = cleanText(input.name, 60);
      if (name.length < 2 || /^[=+\-@]/.test(name)) return fail('bad_name', 'Start the name with a letter.');
      var joined = input.joinedMonth || START_MONTH;
      if (!isTrackedMonth(joined)) return fail('bad_month', 'Choose a first month from Aug 2026.');
      var active = !(input.active === false || input.active === 'no' || input.active === 'false');
      return store.withLock(function () {
        var people = store.listPeople();
        for (var i = 0; i < people.length; i++) {
          if (people[i].id !== input.id && people[i].name.toLowerCase() === name.toLowerCase()) {
            return fail('duplicate', 'That name is already on the list.');
          }
        }
        if (input.id) {
          var existing = store.getPerson(input.id);
          if (!existing) return fail('not_found', 'That person was not found.');
          existing.name = name;
          existing.active = active;
          existing.joinedMonth = joined;
          existing.updatedAt = nowIso();
          store.updatePerson(existing);
          if (active) ensureObligationsForPerson(existing);
          audit(session, 'save_person', 'person', existing.id, existing.name);
          return { ok: true, id: existing.id };
        }
        var person = {
          id: store.nextId('p'),
          name: name,
          active: active,
          joinedMonth: joined,
          createdAt: nowIso(),
          updatedAt: nowIso()
        };
        store.insertPerson(person);
        if (active) ensureObligationsForPerson(person);
        audit(session, 'save_person', 'person', person.id, person.name);
        return { ok: true, id: person.id };
      });
    },

    saveMonth: function (session, input) {
      if (!isAdmin(session)) return fail('not_admin', 'Only Ari can change months.');
      input = input || {};
      if (!isTrackedMonth(input.monthKey)) return fail('bad_month', 'Use a month from August 2026 onward.');
      var label = cleanText(input.label || '', 40) || labelForMonth(input.monthKey);
      var target = parseUsdToCents(input.targetUsd, { maxCents: MAX_TARGET_CENTS });
      var per = parseUsdToCents(input.perPersonUsd, { maxCents: MAX_PAYMENT_CENTS });
      if (!target.ok || !per.ok) return fail('bad_amount', 'Enter the month target and the usual amount per person.');
      var instalments = [];
      var list = input.instalments || [];
      if (list.length > 3) return fail('bad_instalments', 'Use up to three suggested instalments.');
      for (var i = 0; i < list.length; i++) {
        var item = list[i] || {};
        var hasAmount = String(item.amountUsd == null ? '' : item.amountUsd).trim() !== '';
        var hasDue = String(item.due == null ? '' : item.due).trim() !== '';
        if (!hasAmount && !hasDue) continue;
        var inst = parseUsdToCents(item.amountUsd, { maxCents: MAX_PAYMENT_CENTS });
        if (!inst.ok || !isValidDateOnly(String(item.due || ''))) {
          return fail('bad_instalments', 'Check instalment ' + (i + 1) + '.');
        }
        instalments.push({ amountUsdCents: inst.cents, due: item.due });
      }
      return store.withLock(function () {
        var existing = store.getMonth(input.monthKey);
        var month = existing || { monthKey: input.monthKey, createdAt: nowIso() };
        month.label = label;
        month.targetUsdCents = target.cents;
        month.perPersonUsdCents = per.cents;
        month.instalments = instalments;
        month.updatedAt = nowIso();
        if (existing) store.updateMonth(month);
        else store.insertMonth(month);
        if (!existing) createDefaultObligations(month);
        else if (input.applyDefault === true || input.applyDefault === 'yes') {
          var obligations = store.listObligations(month.monthKey);
          for (var n = 0; n < obligations.length; n++) {
            if (obligations[n].custom) continue;
            obligations[n].amountUsdCents = month.perPersonUsdCents;
            obligations[n].updatedAt = nowIso();
            store.updateObligation(obligations[n]);
          }
        }
        audit(session, 'save_month', 'month', month.monthKey, String(month.targetUsdCents));
        return { ok: true, monthKey: month.monthKey };
      });
    },

    saveObligation: function (session, input) {
      if (!isAdmin(session)) return fail('not_admin', 'Only Ari can change an individual amount.');
      input = input || {};
      if (!store.getPerson(input.personId) || !store.getMonth(input.monthKey)) {
        return fail('not_found', 'That person or month was not found.');
      }
      var amount = parseUsdToCents(input.amountUsd, { maxCents: MAX_PAYMENT_CENTS, allowZero: true });
      if (!amount.ok) return fail('bad_amount', 'Enter the amount for this person, or 0 if they were not in yet.');
      return store.withLock(function () {
        var existing = store.findObligation(input.personId, input.monthKey);
        if (!existing) {
          existing = {
            id: 'ob_' + input.personId + '_' + input.monthKey,
            personId: input.personId,
            monthKey: input.monthKey,
            amountUsdCents: amount.cents,
            custom: true,
            createdAt: nowIso(),
            updatedAt: nowIso()
          };
          store.insertObligation(existing);
        } else {
          existing.amountUsdCents = amount.cents;
          existing.custom = true;
          existing.updatedAt = nowIso();
          store.updateObligation(existing);
        }
        audit(session, 'save_obligation', 'obligation', existing.id, String(amount.cents));
        return { ok: true };
      });
    },

    setFx: function (session, rate) {
      if (!isAdmin(session)) return fail('not_admin', 'Only Ari can change the rand rate.');
      var parsed = parseRate(rate);
      if (!parsed.ok) return fail('bad_rate', 'Enter the rate like 0.0605. That means 1 rand = 0.0605 dollars.');
      store.setSetting('fx_zar_to_usd', parsed.normalized);
      audit(session, 'set_fx', 'settings', 'fx_zar_to_usd', parsed.normalized);
      return { ok: true, fx: parsed.normalized };
    },

    saveSettings: features.saveSettings,
    flagLate: features.flagLate,
    testReminder: features.testReminder,
    setupTriggers: features.setupTriggers,
    runReminders: features.runReminders,
    runMonthlySummary: features.runMonthlySummary,

    importData: function (session, text) {
      var setupError = notReady();
      if (setupError) return setupError;
      var allowed = session && session.setup === true;
      if (!allowed && !isAdmin(session)) return fail('not_admin', 'Only Ari can import.');
      var parsed = parseImportText(text);
      if (!parsed.ok) return parsed;
      var todayStr = today();
      return store.withLock(function () {
        var knownPeople = {};
        var existingPeople = store.listPeople();
        for (var ep = 0; ep < existingPeople.length; ep++) knownPeople[existingPeople[ep].id] = true;
        for (var p = 0; p < parsed.people.length; p++) knownPeople[parsed.people[p].id] = true;
        var knownMonths = {};
        var existingMonths = store.listMonths();
        for (var em = 0; em < existingMonths.length; em++) knownMonths[existingMonths[em].monthKey] = true;
        for (var m = 0; m < parsed.months.length; m++) knownMonths[parsed.months[m].monthKey] = true;

        var r;
        for (r = 0; r < parsed.obligations.length; r++) {
          if (!knownPeople[parsed.obligations[r].personId]) {
            return importFail_(parsed.obligations[r].line, 'Unknown person ' + parsed.obligations[r].personId + '.');
          }
          if (!knownMonths[parsed.obligations[r].monthKey]) {
            return importFail_(parsed.obligations[r].line, 'Unknown month ' + parsed.obligations[r].monthKey + '.');
          }
        }
        for (r = 0; r < parsed.payments.length; r++) {
          if (!knownPeople[parsed.payments[r].personId]) {
            return importFail_(parsed.payments[r].line, 'Unknown person ' + parsed.payments[r].personId + '.');
          }
          if (!knownMonths[parsed.payments[r].monthKey]) {
            return importFail_(parsed.payments[r].line, 'Unknown month ' + parsed.payments[r].monthKey + '.');
          }
          if (parsed.payments[r].paidOn && parsed.payments[r].paidOn > todayStr) {
            return importFail_(parsed.payments[r].line, 'That payment date is in the future.');
          }
        }
        for (r = 0; r < parsed.company.length; r++) {
          if (parsed.company[r].date && parsed.company[r].date > todayStr) return importFail_(parsed.company[r].line, 'That date is in the future.');
        }
        for (r = 0; r < parsed.links.length; r++) {
          if (!knownPeople[parsed.links[r].personId]) {
            return importFail_(parsed.links[r].line, 'Unknown person ' + parsed.links[r].personId + '.');
          }
        }
        var seenTelegram = {};
        var seenLinkPerson = {};
        for (r = 0; r < parsed.links.length; r++) {
          var tg = parsed.links[r].telegramUserId;
          if (seenTelegram[tg] && seenTelegram[tg] !== parsed.links[r].personId) {
            return importFail_(parsed.links[r].line, 'That Telegram ID is listed twice.');
          }
          if (seenLinkPerson[parsed.links[r].personId]) {
            return importFail_(parsed.links[r].line, 'That person is linked twice.');
          }
          seenTelegram[tg] = parsed.links[r].personId;
          seenLinkPerson[parsed.links[r].personId] = true;
          var already = linkWithStatus(tg, 'approved');
          if (already && already.personId !== parsed.links[r].personId) {
            return importFail_(parsed.links[r].line, 'That Telegram ID is already linked to someone else.');
          }
        }

        var counts = { people: 0, months: 0, obligations: 0, payments: 0, company: 0, links: 0, skipped: 0 };
        var createdNow = {};

        for (r = 0; r < parsed.people.length; r++) {
          if (store.getPerson(parsed.people[r].id)) {
            counts.skipped++;
            continue;
          }
          var stamp = nowIso();
          store.insertPerson({
            id: parsed.people[r].id,
            name: parsed.people[r].name,
            active: parsed.people[r].active,
            joinedMonth: parsed.people[r].joinedMonth,
            createdAt: stamp,
            updatedAt: stamp
          });
          counts.people++;
        }

        for (r = 0; r < parsed.months.length; r++) {
          if (store.getMonth(parsed.months[r].monthKey)) {
            counts.skipped++;
            continue;
          }
          var monthStamp = nowIso();
          var month = {
            monthKey: parsed.months[r].monthKey,
            label: parsed.months[r].label,
            targetUsdCents: parsed.months[r].targetUsdCents,
            perPersonUsdCents: parsed.months[r].perPersonUsdCents,
            instalments: parsed.months[r].instalments,
            createdAt: monthStamp,
            updatedAt: monthStamp
          };
          store.insertMonth(month);
          createDefaultObligations(month, createdNow);
          counts.months++;
        }

        for (r = 0; r < parsed.obligations.length; r++) {
          var found = store.findObligation(parsed.obligations[r].personId, parsed.obligations[r].monthKey);
          if (!found) {
            var made = {
              id: 'ob_' + parsed.obligations[r].personId + '_' + parsed.obligations[r].monthKey,
              personId: parsed.obligations[r].personId,
              monthKey: parsed.obligations[r].monthKey,
              amountUsdCents: parsed.obligations[r].amountUsdCents,
              custom: true,
              createdAt: nowIso(),
              updatedAt: nowIso()
            };
            store.insertObligation(made);
            counts.obligations++;
            continue;
          }
          if (createdNow[found.id]) {
            found.amountUsdCents = parsed.obligations[r].amountUsdCents;
            found.custom = found.amountUsdCents !== store.getMonth(found.monthKey).perPersonUsdCents;
            found.updatedAt = nowIso();
            store.updateObligation(found);
            counts.obligations++;
            continue;
          }
          counts.skipped++;
        }

        for (r = 0; r < parsed.payments.length; r++) {
          if (store.getPayment(parsed.payments[r].id)) {
            counts.skipped++;
            continue;
          }
          var when = nowIso();
          store.insertPayment({
            id: parsed.payments[r].id,
            personId: parsed.payments[r].personId,
            monthKey: parsed.payments[r].monthKey,
            amountUsdCents: parsed.payments[r].amountUsdCents,
            paidOn: parsed.payments[r].paidOn,
            note: parsed.payments[r].note,
            status: 'confirmed',
            idempotencyKey: '',
            source: 'import',
            submittedAt: when,
            decidedAt: when,
            decidedBy: 'import',
            telegramUserId: ''
          });
          counts.payments++;
        }

        for (r = 0; r < parsed.company.length; r++) {
          if (store.getLedger(parsed.company[r].id)) {
            counts.skipped++;
            continue;
          }
          var companyStamp = nowIso();
          store.insertLedger({
            id: parsed.company[r].id,
            date: parsed.company[r].date,
            description: parsed.company[r].description,
            zarCents: parsed.company[r].zarCents,
            monthKey: parsed.company[r].monthKey,
            entryType: parsed.company[r].entryType || 'transfer',
            status: 'active',
            createdAt: companyStamp,
            createdBy: 'import',
            updatedAt: companyStamp
          });
          counts.company++;
        }

        for (r = 0; r < parsed.links.length; r++) {
          var prior = approvedForPerson(parsed.links[r].personId);
          if (prior && String(prior.telegramUserId) === parsed.links[r].telegramUserId) {
            counts.skipped++;
            continue;
          }
          if (prior) {
            return importFail_(parsed.links[r].line, 'That person is already linked.');
          }
          var linkStamp = nowIso();
          store.insertLink({
            id: store.nextId('link'),
            personId: parsed.links[r].personId,
            telegramUserId: parsed.links[r].telegramUserId,
            username: '',
            firstName: '',
            status: 'approved',
            requestedAt: linkStamp,
            decidedAt: linkStamp,
            decidedBy: 'import'
          });
          counts.links++;
        }

        audit(session || { telegramUserId: 'setup' }, 'import', 'import', 'paste', 'people ' + counts.people + ' payments ' + counts.payments);
        return {
          ok: true,
          counts: counts,
          message: 'Imported ' + counts.people + ' people, ' + counts.months + ' months, ' + counts.payments + ' payments and ' + counts.company + ' company lines.'
        };
      });
    }
  };
}

function createReceiptsDrive() {
  function request_(method, url, options) {
    options = options || {};
    var token = ScriptApp.getOAuthToken();
    var params = {
      method: method,
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      muteHttpExceptions: true
    };
    if (options.contentType) params.contentType = options.contentType;
    if (options.payload != null) params.payload = options.payload;
    var resp = UrlFetchApp.fetch(url, params);
    var code = resp.getResponseCode();
    if (code < 200 || code >= 300) {
      if (options.allowError) return { ok: false, status: code };
      if (code === 401 || code === 403) {
        throw new Error('Google still needs permission to save receipt photos in Drive. Ari needs to allow Drive access for this app, then try again.');
      }
      throw new Error('Could not use Google Drive for the receipt photo. Please try again.');
    }
    if (options.raw) return resp;
    var text = resp.getContentText();
    return text ? JSON.parse(text) : {};
  }
  return {
    ensureFolder: function (name, existingId) {
      if (existingId) {
        var info = request_('get', 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(existingId) + '?fields=id,trashed,mimeType,name', { allowError: true });
        if (info && (info.status === 401 || info.status === 403)) {
          throw new Error('Google still needs permission to save receipt photos in Drive. Ari needs to allow Drive access for this app, then try again.');
        }
        if (info && info.id && !info.trashed && info.mimeType === 'application/vnd.google-apps.folder') {
          return { ok: true, id: info.id, created: false };
        }
      }
      var created = request_('post', 'https://www.googleapis.com/drive/v3/files?fields=id', {
        contentType: 'application/json',
        payload: JSON.stringify({ name: name, mimeType: 'application/vnd.google-apps.folder' })
      });
      if (!created || !created.id) throw new Error('Could not create the receipts folder in Google Drive.');
      return { ok: true, id: created.id, created: true };
    },
    saveJpeg: function (folderId, filename, base64) {
      var boundary = 'landreceipt' + String(Date.now());
      var metadata = { name: filename, parents: [folderId], mimeType: 'image/jpeg' };
      var body = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
        JSON.stringify(metadata) + '\r\n--' + boundary + '\r\nContent-Type: image/jpeg\r\nContent-Transfer-Encoding: base64\r\n\r\n' +
        base64 + '\r\n--' + boundary + '--';
      var created = request_('post', 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
        contentType: 'multipart/related; boundary=' + boundary,
        payload: body
      });
      if (!created || !created.id) throw new Error('Could not save the receipt photo in Google Drive.');
      return { ok: true, id: created.id };
    },
    getJpeg: function (fileId) {
      var info = request_('get', 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '?fields=id,trashed,mimeType,name');
      if (!info || !info.id || info.trashed) throw new Error('That receipt photo was not found.');
      var resp = request_('get', 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '?alt=media', { raw: true });
      var bytes = resp.getContent();
      return { ok: true, base64: Utilities.base64Encode(bytes), mimeType: info.mimeType || 'image/jpeg', name: info.name || '' };
    },
    trash: function (fileId) {
      request_('patch', 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId), {
        contentType: 'application/json',
        payload: JSON.stringify({ trashed: true })
      });
      return { ok: true };
    }
  };
}
