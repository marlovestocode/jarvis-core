// robots.txt (RFC 9309), honoured although a user-asked page read is not a crawl (search plan, legal notes). Groups for "jarvis" win over "*";
// the longest matching rule decides, Allow wins a tie; "*" and "$" work as in the RFC. A missing file (4xx) allows everything.
// A server error (5xx) means "do not read" as the RFC says; a timeout or network failure is not held against the site.
function parseRobots(text, agent = 'jarvis') {
  const groups = [];
  let cur = null, lastWasAgent = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2].trim();
    if (key === 'user-agent') {
      if (!lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
    } else if ((key === 'allow' || key === 'disallow') && cur) {
      lastWasAgent = false;
      if (val || key === 'allow') cur.rules.push({ allow: key === 'allow', path: val });
    } else lastWasAgent = false;
  }
  const mine = groups.filter(g => g.agents.some(a => a !== '*' && agent.toLowerCase().startsWith(a)));
  const chosen = mine.length ? mine : groups.filter(g => g.agents.includes('*'));
  return chosen.flatMap(g => g.rules).filter(r => r.path);
}

const ruleRe = p => new RegExp('^' + p.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$').replace(/\$$/, '$'));
function allowedBy(rules, pathAndQuery) {
  let best = null;
  for (const r of rules) {
    if (!ruleRe(r.path).test(pathAndQuery)) continue;
    const len = r.path.replace(/[*$]/g, '').length;
    if (!best || len > best.len || (len === best.len && r.allow)) best = { len, allow: r.allow };
  }
  return best ? best.allow : true;
}

module.exports = { parseRobots, allowedBy };
