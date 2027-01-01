/**
 * Sends the database spreadsheet to the dashboard by itself. Runs at script.google.com under an account that can
 * read the spreadsheet; nothing in the spreadsheet is changed. Without a request from the dashboard it sends it once an hour.
 *
 * Set up once:
 *   1. script.google.com, New project, paste this file. Project settings, tick "Show appsscript.json" and put in it:
 *      { "timeZone": "Etc/UTC", "runtimeVersion": "V8", "oauthScopes": [
 *        "https://www.googleapis.com/auth/drive.readonly", "https://www.googleapis.com/auth/script.external_request", "https://www.googleapis.com/auth/script.scriptapp" ] }
 *   2. Project settings, Script properties: SHEET_ID, SYNC_URL (…/functions/v1/sync) and SYNC_SECRET.
 *   3. Run "start" and allow it.
 */
function start() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('tick').timeBased().everyMinutes(1).create();
  tick();
}

function tick() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;   // the last one is still running
  try {
    var p = PropertiesService.getScriptProperties().getProperties();
    var ask = function (bytes) {
      var o = { method: 'post', headers: { 'x-sync-secret': p.SYNC_SECRET }, muteHttpExceptions: false };
      if (bytes) { o.payload = bytes; o.contentType = 'application/octet-stream'; }
      return JSON.parse(UrlFetchApp.fetch(p.SYNC_URL, o).getContentText());
    };
    if (!ask().due) return;
    var file = UrlFetchApp.fetch('https://docs.google.com/spreadsheets/d/' + p.SHEET_ID + '/export?format=xlsx', { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } });
    console.log(ask(file.getContent()));
  } finally { lock.releaseLock(); }
}
