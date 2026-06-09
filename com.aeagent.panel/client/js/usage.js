// Fetches Claude subscription data (usage limits + account profile) using the
// OAuth access token on disk written by the Claude CLI, scoped to the logged-in
// user. Both endpoints are undocumented (the ones Claude Code itself calls) and
// can change without notice — no public API exists for subscription accounts.
(function (global) {
  'use strict';

  var fs     = cep_node.require('fs');
  var https  = cep_node.require('https');
  var Config = global.AEAgentConfig;

  function readToken() {
    try {
      var j = JSON.parse(fs.readFileSync(Config.CREDS_FILE, 'utf8'));
      var o = j && j.claudeAiOauth;
      return (o && o.accessToken) ? o.accessToken : null;
    } catch (e) { return null; }
  }

  // The endpoints rate-limit hard unless the User-Agent looks like claude-code.
  function cliVersion() {
    try {
      var v = global.AEAgentBootstrap && global.AEAgentBootstrap.getResolvedClaudeVersion();
      if (v) return v;
    } catch (e) {}
    return Config.TESTED_CLAUDE_VERSION || '2.0.0';
  }

  // GET against api.anthropic.com → parsed JSON, or rejection with a readable message.
  function request(path) {
    return new Promise(function (resolve, reject) {
      var token = readToken();
      if (!token) {
        reject(new Error(AEAgentL10n.t('usage.error_no_token')));
        return;
      }
      var req = https.request({
        method:   'GET',
        hostname: 'api.anthropic.com',
        path:     path,
        headers: {
          'Authorization':  'Bearer ' + token,
          'anthropic-beta': 'oauth-2025-04-20',
          'User-Agent':     'claude-code/' + cliVersion(),
          'Accept':         'application/json'
        }
      }, function (res) {
        var buf = '';
        res.setEncoding('utf8');
        res.on('data', function (d) { buf += d; });
        res.on('end', function () {
          var code = res.statusCode;
          if (code === 200) {
            try { resolve(JSON.parse(buf)); }
            catch (e) { reject(new Error(AEAgentL10n.t('usage.error_parse_response'))); }
          } else if (code === 401) {
            reject(new Error(AEAgentL10n.t('usage.error_token_expired')));
          } else if (code === 429) {
            reject(new Error(AEAgentL10n.t('usage.error_rate_limit')));
          } else {
            reject(new Error(AEAgentL10n.t('usage.error_server_code', { code: code })));
          }
        });
      });
      // destroy()-on-timeout fires 'error'; flag it so the handler rejects with
      // the dedicated timeout string instead of wrapping it in the network one.
      var timedOut = false;
      req.on('error', function (e) {
        reject(timedOut
          ? new Error(AEAgentL10n.t('usage.error_timeout'))
          : new Error(AEAgentL10n.t('usage.error_network', { error: (e && e.message || e) })));
      });
      req.setTimeout(10000, function () { timedOut = true; req.destroy(); });
      req.end();
    });
  }

  // Per-endpoint cache + in-flight coalescing. `force` bypasses the TTL but
  // still rides a pending request, so concurrent calls collapse to one fetch.
  function makeSlot(path, ttl) {
    var data = null, ts = 0, pending = null;
    return function (force) {
      if (pending) return pending;
      if (!force && data && (Date.now() - ts) < ttl) return Promise.resolve(data);
      pending = request(path).then(function (j) {
        data = j; ts = Date.now(); pending = null; return j;
      }, function (e) { pending = null; throw e; });
      return pending;
    };
  }

  // Usage changes constantly → short TTL (the 1-min poll forces a refresh
  // anyway). Plan tier basically never changes → long TTL.
  var fetchUsage   = makeSlot('/api/oauth/usage',   60000);
  var fetchProfile = makeSlot('/api/oauth/profile', 600000);

  // ── Reset-time formatting (shared by the chat /usage modal and sidebar card).
  // resets_at carries a UTC offset; Date renders it in the machine's local
  // timezone, so each user sees their own local reset time.
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function time12(d) {
    var h = d.getHours(), m = d.getMinutes();
    var ap = h >= 12 ? 'PM' : 'AM';
    var h12 = h % 12; if (h12 === 0) h12 = 12;
    return h12 + ':' + (m < 10 ? '0' + m : m) + ' ' + ap;
  }
  // Session: time remaining, to the minute — e.g. "Resets in 2h 14m".
  function fmtResetIn(iso) {
    var ms = new Date(iso).getTime() - Date.now();
    if (!isFinite(ms)) return '';
    if (ms <= 0) return 'Resets now';
    var totalMin = Math.floor(ms / 60000);
    var h = Math.floor(totalMin / 60);
    var m = totalMin % 60;
    var t = h > 0 ? (h + 'h' + (m > 0 ? ' ' + m + 'm' : '')) : (m + 'm');
    return 'Resets in ' + t;
  }
  // Weekly: day + time — e.g. "Resets Fri 6:00 PM".
  function fmtResetWeekly(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return 'Resets ' + DAYS[d.getDay()] + ' ' + time12(d);
  }

  global.AEAgentUsage = {
    fetch:   fetchUsage,    // → { five_hour, seven_day, seven_day_sonnet, ... }
    profile: fetchProfile,  // → { account:{has_claude_max,...}, organization:{rate_limit_tier} }
    fmtResetIn:     fmtResetIn,
    fmtResetWeekly: fmtResetWeekly
  };
})(window);
