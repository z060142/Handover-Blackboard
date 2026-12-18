'use strict';
// The agent guide and skill depend on the settings: trust-mode sections are only shown when
// trust mode is on, and {{max_pages}} is the page limit that applies to the reader.
//   <!-- trust -->...<!-- /trust -->   kept (without the markers) only in trust mode
//   <!-- notrust -->...<!-- /notrust --> kept only when trust mode is off
//   <!-- secrets -->...<!-- /secrets --> kept only where secret cards work (the local server, own boards)
//   {{max_pages}}                       the page limit
function renderGuide(text, { trust, maxPages, secrets = false }) {
  const section = (tag, keep) => (s) => s.replace(new RegExp(`<!-- ${tag} -->([\\s\\S]*?)<!-- /${tag} -->(\\r?\\n)?`, 'g'), (m, body, nl) => (keep ? body + (nl || '') : ''));
  return [section('trust', trust), section('notrust', !trust), section('secrets', secrets)]
    .reduce((s, f) => f(s), text)
    .replace(/\{\{max_pages\}\}/g, String(maxPages));
}

// The guide in parts, so an agent reads only what it needs (the skill's references/*.md and
// get_spec's topic). Each part is a few of the guide's "## " sections; the guide stays the one source.
const TOPICS = {
  blocks: { title: 'Blocks', sections: ['Common block fields', 'Block types', 'Board markdown', 'Keys and tokens'], about: 'Fields of every block type, the fields all blocks share, board markdown, and asking the user for a key.' },
  layout: { title: 'Layout and pages', sections: ['Document', 'Pages', 'Layout tips'], about: 'The document, the grid layout (areas, cols, rows), pages, and layout tips.' },
  monitor: { title: 'Monitor pages', sections: ['Monitor pages'], about: 'Monitor pages: components your scripts update live through a feed.' },
  shared: { title: 'Shared boards', sections: ['Shared boards'], about: 'Shared boards: joining one the user made, seeing who changed what, and changing it without undoing the others.' },
  trust: { title: 'Trust mode', sections: ['Trust mode'], about: 'Trust mode: html blocks and block popups.' },
};
// text: the guide already rendered for the reader. Empty when the topic has nothing for them (trust
// mode off).
function guideTopic(text, topic) {
  const t = TOPICS[topic];
  if (!t) return '';
  const parts = String(text).split(/\r?\n(?=## )/).filter((p) => {
    const m = p.match(/^## (.+)/);
    return m && t.sections.includes(m[1].trim());
  });
  return parts.length ? `# Handover Blackboard - ${t.title}\n\n${parts.join('\n\n').trim()}\n` : '';
}

module.exports = { renderGuide, guideTopic, TOPICS };
