'use strict';
// The agent guide and skill depend on the settings: trust-mode sections are only shown when
// trust mode is on, and {{max_pages}} is the page limit that applies to the reader.
//   <!-- trust -->...<!-- /trust -->   kept (without the markers) only in trust mode
//   <!-- notrust -->...<!-- /notrust --> kept only when trust mode is off
//   {{max_pages}}                       the page limit
function renderGuide(text, { trust, maxPages }) {
  const section = (tag, keep) => (s) => s.replace(new RegExp(`<!-- ${tag} -->([\\s\\S]*?)<!-- /${tag} -->(\\r?\\n)?`, 'g'), (m, body, nl) => (keep ? body + (nl || '') : ''));
  return [section('trust', trust), section('notrust', !trust)]
    .reduce((s, f) => f(s), text)
    .replace(/\{\{max_pages\}\}/g, String(maxPages));
}

module.exports = { renderGuide };
