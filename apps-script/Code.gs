/**
 * Web app entry points. The page is served here, and every button calls back through these functions.
 * Telegram identity is checked on the server. The page cannot tell the server who someone is.
 * You do not need to edit this file.
 *
 * initData is passed as an argument to google.script.run. It is never read from the URL.
 */

function assertAppSheetReady_() {
  try {
    if (typeof CacheService !== 'undefined' && CacheService.getScriptCache().get('lc_sheet_ok') === 'yes') return;
  } catch (e) {}
  spreadsheet_();
  try {
    if (typeof CacheService !== 'undefined') CacheService.getScriptCache().put('lc_sheet_ok', 'yes', 300);
  } catch (e) {}
}

function doGet() {
  try {
    assertAppSheetReady_();
  } catch (err) {
    return HtmlService.createHtmlOutput('<p style="font-family:sans-serif;padding:24px">' + String(err.message || 'This app is not ready.') + '</p>')
      .setTitle('Land Contribution')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('Land Contribution')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function dispatchApi_(name, args, env) {
  try {
    if (!env || !env.botToken) {
      return {
        ok: false,
        error: 'server_not_configured',
        message: 'Ari still needs to save the bot token in Script properties.'
      };
    }
    var initData = args && args.length ? args[0] : '';
    var nowMs = env.nowMs ? env.nowMs() : Date.now();
    var verified = verifyTelegramInitData(initData, env.botToken, {
      now: Math.floor(nowMs / 1000),
      maxAgeSeconds: env.maxAgeSeconds || DEFAULT_MAX_AUTH_AGE_SECONDS
    });
    if (!verified.ok) {
      try { console.warn('initData check failed: ' + verified.error + ' (length ' + String(initData || '').length + ')'); } catch (e) {}
      return {
        ok: false,
        error: verified.error,
        message: 'Telegram could not confirm who you are (' + verified.error + '). Close the app and open it again from the bot menu.'
      };
    }
    var session = {
      telegramUserId: String(verified.user.id),
      username: verified.user.username || '',
      firstName: verified.user.first_name || ''
    };
    return routeApi_(env.getService(), session, name, (args || []).slice(1));
  } catch (err) {
    var message = err && err.message ? String(err.message) : '';
    try { console.error((name || 'api') + ' failed: ' + (err && err.stack ? err.stack : message)); } catch (e) {}
    if (message.indexOf('original spreadsheet') !== -1 || message.indexOf('standalone script') !== -1) {
      return { ok: false, error: 'forbidden_sheet', message: message };
    }
    return { ok: false, error: 'server_error', message: publicErrorMessage(err) };
  }
}

function routeApi_(service, session, name, rest) {
  switch (name) {
    case 'apiBootstrap':
      return service.bootstrap(session, rest[0], { deferAdmin: true });
    case 'apiGetMonth':
      return service.getMonth(session, rest[0]);
    case 'apiGetAdmin':
      return service.getAdmin(session);
    case 'apiClaim':
      return service.claimIdentity(session, rest[0]);
    case 'apiDecideClaim':
      return service.decideClaim(session, rest[0], rest[1]);
    case 'apiRevokeLink':
      return service.revokeLink(session, rest[0]);
    case 'apiPremap':
      return service.premap(session, rest[0], rest[1]);
    case 'apiSubmitPayment':
      return service.submitPayment(session, rest[0]);
    case 'apiAdminLogPayment':
      return service.adminLogPayment(session, rest[0]);
    case 'apiDecidePayment':
      return service.decidePayment(session, rest[0], rest[1]);
    case 'apiSplitPayment':
      return service.splitPayment(session, rest[0], rest[1]);
    case 'apiGetLedger':
      return service.getLedger(session, rest[0]);
    case 'apiSaveLedger':
      return service.saveLedger(session, rest[0]);
    case 'apiVoidLedger':
      return service.voidLedger(session, rest[0]);
    case 'apiSaveReceipt':
      return service.saveReceipt(session, rest[0]);
    case 'apiGetReceipt':
      return service.getReceipt(session, rest[0]);
    case 'apiRemoveReceipt':
      return service.removeReceipt(session, rest[0]);
    case 'apiSavePerson':
      return service.savePerson(session, rest[0]);
    case 'apiSaveMonth':
      return service.saveMonth(session, rest[0]);
    case 'apiSaveObligation':
      return service.saveObligation(session, rest[0]);
    case 'apiSetFx':
      return service.setFx(session, rest[0]);
    case 'apiSaveSettings':
      return service.saveSettings(session, rest[0]);
    case 'apiFlagLate':
      return service.flagLate(session, rest[0]);
    case 'apiTestReminder':
      return service.testReminder(session);
    case 'apiSetupTriggers':
      return service.setupTriggers(session);
    case 'apiImport':
      return service.importData(session, rest[0]);
    default:
      return { ok: false, error: 'unknown', message: 'That action is not available.' };
  }
}

function gasDispatch_(name, args) {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('BOT_TOKEN') || '';
  var adminId = props.getProperty('ADMIN_TELEGRAM_ID') || '';
  return dispatchApi_(name, args, {
    botToken: token,
    nowMs: function () { return Date.now(); },
    getService: function () {
      return createService(createSheetStore(), {
        adminTelegramId: adminId,
        nowMs: function () { return Date.now(); },
        sendMessage: sendTelegramText_,
        setupTriggers: installFeatureTriggers_
      });
    }
  });
}

function apiBootstrap(initData, monthKey) {
  var t0 = Date.now();
  var result = gasDispatch_('apiBootstrap', [initData, monthKey]);
  try {
    if (result && typeof result === 'object') result.serverMs = Date.now() - t0;
    console.log('apiBootstrap ms=' + (Date.now() - t0) + (result && result.cacheHit ? ' cache=hit' : ' cache=miss'));
  } catch (e) {}
  return result;
}
function apiGetMonth(initData, monthKey) { return gasDispatch_('apiGetMonth', [initData, monthKey]); }
function apiGetAdmin(initData) { return gasDispatch_('apiGetAdmin', [initData]); }
function apiClaim(initData, personId) { return gasDispatch_('apiClaim', [initData, personId]); }
function apiDecideClaim(initData, linkId, decision) { return gasDispatch_('apiDecideClaim', [initData, linkId, decision]); }
function apiRevokeLink(initData, linkId) { return gasDispatch_('apiRevokeLink', [initData, linkId]); }
function apiPremap(initData, personId, telegramUserId) { return gasDispatch_('apiPremap', [initData, personId, telegramUserId]); }
function apiSubmitPayment(initData, payload) { return gasDispatch_('apiSubmitPayment', [initData, payload]); }
function apiAdminLogPayment(initData, payload) { return gasDispatch_('apiAdminLogPayment', [initData, payload]); }
function apiDecidePayment(initData, paymentId, decision) { return gasDispatch_('apiDecidePayment', [initData, paymentId, decision]); }
function apiSplitPayment(initData, payload, maybeShares) { return gasDispatch_('apiSplitPayment', [initData, payload, maybeShares]); }
function apiGetLedger(initData, monthKey) { return gasDispatch_('apiGetLedger', [initData, monthKey]); }
function apiSaveLedger(initData, payload) { return gasDispatch_('apiSaveLedger', [initData, payload]); }
function apiVoidLedger(initData, id) { return gasDispatch_('apiVoidLedger', [initData, id]); }
function apiSaveReceipt(initData, payload) { return gasDispatch_('apiSaveReceipt', [initData, payload]); }
function apiGetReceipt(initData, id) { return gasDispatch_('apiGetReceipt', [initData, id]); }
function apiRemoveReceipt(initData, id) { return gasDispatch_('apiRemoveReceipt', [initData, id]); }
function apiSavePerson(initData, payload) { return gasDispatch_('apiSavePerson', [initData, payload]); }
function apiSaveMonth(initData, payload) { return gasDispatch_('apiSaveMonth', [initData, payload]); }
function apiSaveObligation(initData, payload) { return gasDispatch_('apiSaveObligation', [initData, payload]); }
function apiSetFx(initData, rate) { return gasDispatch_('apiSetFx', [initData, rate]); }
function apiImport(initData, text) { return gasDispatch_('apiImport', [initData, text]); }

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Meteornek')
    .addItem('Set up tabs', 'setupSheets')
    .addItem('Import from ImportPaste tab', 'importFromPasteTab')
    .addItem('Check configuration', 'checkConfiguration')
    .addItem('Erase app data on this sheet', 'eraseAppData')
    .addToUi();
}

function apiSaveSettings(initData, payload) { return gasDispatch_('apiSaveSettings', [initData, payload]); }
function apiFlagLate(initData, payload) { return gasDispatch_('apiFlagLate', [initData, payload]); }
function apiTestReminder(initData) { return gasDispatch_('apiTestReminder', [initData]); }
function apiSetupTriggers(initData) { return gasDispatch_('apiSetupTriggers', [initData]); }

/**
 * Internal timing only. Returns counts and milliseconds, never amounts, names, or secrets.
 * Run from clasp; not exposed as a web app API.
 */
function measureLoad_() {
  var out = { at: new Date().toISOString(), passes: [] };
  function pass(label, extraWarm) {
    var p = { label: label };
    var t0 = Date.now();
    HtmlService.createHtmlOutputFromFile('Index');
    p.htmlMs = Date.now() - t0;
    t0 = Date.now();
    var store = createSheetStore();
    p.storeMs = Date.now() - t0;
    t0 = Date.now();
    var ready = store.isReady();
    p.isReadyMs = Date.now() - t0;
    p.ready = !!ready;
    t0 = Date.now();
    if (ready) {
      store.listPeople();
      store.listMonths();
      store.listObligations();
      store.listPayments();
      store.listLinks();
      store.listLedger();
      store.listLateFlags();
      store.getSetting('fx_zar_to_usd', '');
    }
    p.tableReadMs = Date.now() - t0;
    t0 = Date.now();
    var adminId = PropertiesService.getScriptProperties().getProperty('ADMIN_TELEGRAM_ID') || '';
    var service = createService(store, {
      adminTelegramId: adminId,
      nowMs: function () { return Date.now(); }
    });
    var boot = service.bootstrap({ telegramUserId: adminId || '0', firstName: 'Measure' }, '');
    p.bootstrapMs = Date.now() - t0;
    p.state = boot && boot.state ? String(boot.state) : '';
    p.hasMonth = !!(boot && boot.month);
    p.monthPeople = boot && boot.month && boot.month.people ? boot.month.people.length : 0;
    p.adminEnabled = !!(boot && boot.admin && boot.admin.enabled);
    if (extraWarm) {
      t0 = Date.now();
      var store2 = createSheetStore();
      var service2 = createService(store2, {
        adminTelegramId: adminId,
        nowMs: function () { return Date.now(); }
      });
      service2.bootstrap({ telegramUserId: adminId || '0', firstName: 'Measure' }, '');
      p.bootstrapAgainMs = Date.now() - t0;
    }
    out.passes.push(p);
  }
  pass('first', false);
  pass('second', true);
  return out;
}
