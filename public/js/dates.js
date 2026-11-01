// Natural-language task entry: "Call mum fri !", "Pay rent by 1 dec", "Review PR tomorrow !low".

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const dayIndex = (word) => DAYS.findIndex((d) => d.startsWith(word.toLowerCase()) && word.length >= 3);
const monthIndex = (word) => MONTHS.indexOf(word.toLowerCase().slice(0, 3));
const monthFirst = () => /^en-US|^en-CA/.test(navigator.language || '');

// Each rule matches a phrase (optionally preceded by by/on/due) and returns a Date.
const RULES = [
  [/\b(?:today|tonight|tod)\b/i, (m, now) => now],
  [/\b(?:tomorrow|tmrw?|tmw)\b/i, (m, now) => addDays(now, 1)],
  [/\bnext week\b/i, (m, now) => addDays(now, ((8 - now.getDay()) % 7) || 7)],
  [/\bin (\d{1,3}) (day|days|week|weeks|month|months)\b/i, (m, now) => {
    const n = Number(m[1]);
    if (/^day/i.test(m[2])) return addDays(now, n);
    if (/^week/i.test(m[2])) return addDays(now, n * 7);
    const d = new Date(now);
    d.setMonth(d.getMonth() + n);
    return d;
  }],
  [/\b(next )?(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:day|nesday|sday|urday)?\b/i, (m, now) => {
    const target = dayIndex(m[2]);
    let diff = (target - now.getDay() + 7) % 7 || 7;
    if (m[1]) diff += diff < 7 ? 7 : 0;
    return addDays(now, diff);
  }],
  [/\b(\d{4})-(\d{2})-(\d{2})\b/, (m) => new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))],
  [/\b(\d{1,2})(?:st|nd|rd|th)? (jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b/i, (m, now) => nextDate(now, monthIndex(m[2]), Number(m[1]))],
  [/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]* (\d{1,2})(?:st|nd|rd|th)?\b/i, (m, now) => nextDate(now, monthIndex(m[1]), Number(m[2]))],
  // Bare numbers like 3/4 are only dates after by/on/due or at the very end ("pay rent 1/12").
  [/\b(\d{1,2})[/.](\d{1,2})\b/, (m, now) => {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return monthFirst() ? nextDate(now, a - 1, b) : nextDate(now, b - 1, a);
  }, { needsContext: true }],
];

function nextDate(now, month, day) {
  if (month < 0 || month > 11 || day < 1 || day > 31) return null;
  const d = new Date(now.getFullYear(), month, day);
  if (iso(d) < iso(now)) d.setFullYear(d.getFullYear() + 1);
  return d;
}

export function parseTaskInput(raw, now = new Date()) {
  let text = ` ${raw.trim()} `;
  let priority = 'normal';
  let due = null;

  const prio = text.match(/\s(!{1,3}|!high|!low|!normal)(?=\s)/i);
  if (prio) {
    priority = /low/i.test(prio[1]) ? 'low' : /normal/i.test(prio[1]) ? 'normal' : 'high';
    text = text.replace(prio[0], ' ');
  }

  for (const [re, toDate, opts = {}] of RULES) {
    const prep = opts.needsContext ? '(?:by|on|due|until|before)\\s+' : '(?:(?:by|on|due|until|before)\\s+)?';
    const withPrep = new RegExp(`\\s${prep}${re.source}(?=\\s|,|[.!?](?:\\s|$))`, re.flags);
    let m = text.match(withPrep);
    if (!m && opts.needsContext) m = text.match(new RegExp(`\\s${re.source}\\s*$`, re.flags));
    if (!m) continue;
    const inner = m[0].replace(/^\s(?:(?:by|on|due|until|before)\s+)?/i, '').match(re);
    const date = inner && toDate(inner, now);
    if (!date || Number.isNaN(date.getTime())) continue;
    due = iso(date);
    text = text.replace(m[0], ' ');
    break;
  }
  const clean = text.replace(/\s{2,}/g, ' ').replace(/\s+([,.!?])/g, '$1').replace(/^[\s,]+|[\s,]+$/g, '');
  return { text: clean || raw.trim(), due, priority };
}

export function describeDue(due, today = iso(new Date())) {
  if (!due) return '';
  if (due === today) return 'Today';
  const tomorrow = iso(addDays(new Date(`${today}T00:00:00`), 1));
  if (due === tomorrow) return 'Tomorrow';
  const d = new Date(`${due}T00:00:00`);
  const days = Math.round((d - new Date(`${today}T00:00:00`)) / 86400000);
  if (days > 0 && days < 7) return d.toLocaleDateString(undefined, { weekday: 'long' });
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
}
