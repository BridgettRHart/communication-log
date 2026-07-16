const API_BASE = 'https://communication-log-proxy.bridgettrhart.workers.dev/api/entries';
const PASSCODE_KEY = 'commlog_passcode';

const CHIP_GROUPS = {
  topictag: { field: 'Topic Tag', options: ['Money', 'Household/Chores', 'Communication', 'Family/In-laws', 'Parenting', 'Time/Priorities', 'Trust/Jealousy', 'Other'] },
  initiator: { field: 'Initiator', options: ['Me', 'Them'] },
  response: { field: 'Their Response', options: ['Defensive', 'Accusatory', 'Shut down', 'Engaged calmly', 'Other'] },
  exit: { field: 'Exit', options: ['I left', 'They left', 'Neither — continued', 'Neither — de-escalated'] },
  returntype: { field: 'Return Type', options: ['Acted like nothing happened', 'Brief acknowledgment', 'Direct re-engagement', 'N/A (no exit occurred)'] },
  resolution: { field: 'Resolution', options: ['None', 'Partial — resolved via text later', 'Full — sat down and talked', 'Full — with shared activity', 'Re-erupted'] },
};

let entriesCache = [];
let formState = {};
let editingId = null;
let expandedIds = new Set();
let confirmingDeleteId = null;
let currentRange = 'month';

function escapeHtml(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function todayISO() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function nowTimeLabel() {
  return new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

async function apiFetch(path, opts = {}) {
  const passcode = localStorage.getItem(PASSCODE_KEY);
  const res = await fetch(API_BASE + path, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      'X-Comm-Log-Passcode': passcode || '',
      ...(opts.headers || {}),
    },
  });
  if (res.status === 401) {
    localStorage.removeItem(PASSCODE_KEY);
    showGate(true);
    throw new Error('Unauthorized');
  }
  return res.json();
}

function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 1800);
}

function go(screenId) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById(screenId).classList.add('active');
  document.querySelectorAll('.navbtn').forEach(b => b.classList.toggle('active', b.dataset.screen === screenId));
  if (screenId === 's-log') renderLog();
  if (screenId === 's-summary') renderSummary();
}

// ---------- Gate ----------

function showGate(error) {
  document.getElementById('s-gate').classList.add('active');
  document.querySelectorAll('.screen').forEach(s => { if (s.id !== 's-gate') s.classList.remove('active'); });
  document.getElementById('navbar').style.display = 'none';
  document.getElementById('gate-error').style.display = error ? 'block' : 'none';
}

function enterApp() {
  document.getElementById('s-gate').classList.remove('active');
  document.getElementById('navbar').style.display = 'flex';
  resetForm();
  loadEntries().then(() => go('s-new'));
}

async function submitPasscode() {
  const val = document.getElementById('gate-input').value.trim();
  if (!val) return;
  localStorage.setItem(PASSCODE_KEY, val);
  const btn = document.getElementById('gate-btn');
  btn.disabled = true;
  try {
    const res = await fetch(API_BASE, { headers: { 'X-Comm-Log-Passcode': val } });
    if (res.status === 401) {
      localStorage.removeItem(PASSCODE_KEY);
      document.getElementById('gate-error').style.display = 'block';
      btn.disabled = false;
      return;
    }
    document.getElementById('gate-error').style.display = 'none';
    enterApp();
  } catch (e) {
    document.getElementById('gate-error').textContent = "Couldn't reach the server. Check your connection.";
    document.getElementById('gate-error').style.display = 'block';
  }
  btn.disabled = false;
}

// ---------- New Entry form ----------

function renderChipGroups() {
  Object.entries(CHIP_GROUPS).forEach(([key, group]) => {
    const el = document.getElementById('g-' + key);
    el.innerHTML = group.options.map(opt =>
      `<div class="chip" data-value="${escapeHtml(opt)}" onclick="toggleChip('${key}', this)">${escapeHtml(opt)}</div>`
    ).join('');
  });
}

function toggleChip(groupKey, el) {
  const container = el.parentElement;
  const value = el.dataset.value;
  if (formState[groupKey] === value) {
    formState[groupKey] = null;
    el.classList.remove('sel');
  } else {
    formState[groupKey] = value;
    [...container.children].forEach(c => c.classList.remove('sel'));
    el.classList.add('sel');
  }
}

function setChipSelection(groupKey, value) {
  formState[groupKey] = value || null;
  const container = document.getElementById('g-' + groupKey);
  [...container.children].forEach(c => c.classList.toggle('sel', c.dataset.value === value));
}

function resetForm() {
  editingId = null;
  formState = {};
  document.getElementById('f-date').value = todayISO();
  document.getElementById('f-time').value = nowTimeLabel();
  document.getElementById('f-topic').value = '';
  document.getElementById('f-returngap').value = '';
  document.getElementById('f-notes').value = '';
  Object.keys(CHIP_GROUPS).forEach(key => setChipSelection(key, null));
  document.getElementById('save-btn').textContent = 'Save entry';
  document.getElementById('cancel-edit-btn').style.display = 'none';
}

async function saveEntry() {
  const topic = document.getElementById('f-topic').value.trim();
  const date = document.getElementById('f-date').value;
  if (!date || !topic) {
    showToast('Add a date and topic before saving.');
    return;
  }
  const fields = {
    'Date': date,
    'Time': document.getElementById('f-time').value.trim(),
    'Topic': topic,
    'Return Gap': document.getElementById('f-returngap').value.trim(),
    'Notes': document.getElementById('f-notes').value.trim(),
  };
  Object.entries(CHIP_GROUPS).forEach(([key, group]) => {
    if (formState[key]) fields[group.field] = formState[key];
  });

  const btn = document.getElementById('save-btn');
  btn.disabled = true;
  try {
    if (editingId) {
      const result = await apiFetch('/' + editingId, { method: 'PATCH', body: JSON.stringify({ fields }) });
      const idx = entriesCache.findIndex(r => r.id === editingId);
      if (idx >= 0) entriesCache[idx] = result;
    } else {
      const result = await apiFetch('', { method: 'POST', body: JSON.stringify({ fields }) });
      entriesCache.push(result);
    }
    showToast('Saved.');
    resetForm();
  } catch (e) {
    showToast("Couldn't save — check your connection.");
  }
  btn.disabled = false;
}

// ---------- Log ----------

async function loadEntries() {
  try {
    const data = await apiFetch('');
    entriesCache = data.records || [];
  } catch (e) {
    entriesCache = [];
  }
}

function sortedEntries() {
  return [...entriesCache].sort((a, b) => {
    const da = a.fields['Date'] || '';
    const db = b.fields['Date'] || '';
    if (da !== db) return da < db ? 1 : -1;
    const ca = a.fields['Created At'] || '';
    const cb = b.fields['Created At'] || '';
    return ca < cb ? 1 : -1;
  });
}

function classifyResolution(res) {
  if (!res || res === 'None') return { cls: 'res-none', label: res || 'None' };
  if (res.startsWith('Partial')) return { cls: 'res-partial', label: 'Partial' };
  if (res.startsWith('Full')) return { cls: 'res-full', label: 'Full' };
  if (res === 'Re-erupted') return { cls: 'res-reerupted', label: 'Re-erupted' };
  return { cls: 'res-none', label: res };
}

function formatDateLabel(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

function renderLog() {
  const list = document.getElementById('log-list');
  const records = sortedEntries();
  if (!records.length) {
    list.innerHTML = '<div class="empty-state"><div class="eh">Nothing logged yet</div><div>Entries you save will show up here.</div></div>';
    return;
  }
  list.innerHTML = records.map(r => renderEntryCard(r)).join('');
}

function renderEntryCard(r) {
  const f = r.fields;
  const res = classifyResolution(f['Resolution']);
  const expanded = expandedIds.has(r.id);
  const confirming = confirmingDeleteId === r.id;

  let detail = '';
  if (expanded) {
    const rows = [
      ['Time', f['Time']],
      ['Topic tag', f['Topic Tag']],
      ['Who started it', f['Initiator']],
      ['Their response', f['Their Response']],
      ['Exit', f['Exit']],
      ['Return gap', f['Return Gap']],
      ['Return type', f['Return Type']],
      ['Resolution', f['Resolution']],
    ].filter(([, v]) => v);
    detail = `<div class="entry-detail">
      ${rows.map(([l, v]) => `<div class="detail-row"><span class="detail-label">${escapeHtml(l)}</span><span class="detail-value">${escapeHtml(v)}</span></div>`).join('')}
      ${f['Notes'] ? `<div class="detail-notes">${escapeHtml(f['Notes'])}</div>` : ''}
      ${confirming
        ? `<div class="confirm-row"><span>Delete this entry?</span><button class="smallbtn danger" onclick="event.stopPropagation(); confirmDelete('${r.id}')">Yes</button><button class="smallbtn" onclick="event.stopPropagation(); confirmingDeleteId=null; renderLog()">No</button></div>`
        : `<div class="detail-actions">
            <button class="smallbtn" onclick="event.stopPropagation(); startEdit('${r.id}')">Edit</button>
            <button class="smallbtn danger" onclick="event.stopPropagation(); confirmingDeleteId='${r.id}'; renderLog()">Delete</button>
          </div>`}
    </div>`;
  }

  return `<div class="entry-card" onclick="toggleExpand('${r.id}')">
    <div class="entry-head">
      <div class="entry-meta">
        <div class="entry-date">${escapeHtml(formatDateLabel(f['Date']))}</div>
        <div class="entry-topic">${escapeHtml(f['Topic'] || '(no topic)')}</div>
      </div>
      <div class="res-chip ${res.cls}">${escapeHtml(res.label)}</div>
    </div>
    ${detail}
  </div>`;
}

function toggleExpand(id) {
  if (expandedIds.has(id)) expandedIds.delete(id);
  else expandedIds.add(id);
  confirmingDeleteId = null;
  renderLog();
}

function startEdit(id) {
  const r = entriesCache.find(x => x.id === id);
  if (!r) return;
  const f = r.fields;
  editingId = id;
  document.getElementById('f-date').value = f['Date'] || todayISO();
  document.getElementById('f-time').value = f['Time'] || '';
  document.getElementById('f-topic').value = f['Topic'] || '';
  document.getElementById('f-returngap').value = f['Return Gap'] || '';
  document.getElementById('f-notes').value = f['Notes'] || '';
  setChipSelection('topictag', f['Topic Tag']);
  setChipSelection('initiator', f['Initiator']);
  setChipSelection('response', f['Their Response']);
  setChipSelection('exit', f['Exit']);
  setChipSelection('returntype', f['Return Type']);
  setChipSelection('resolution', f['Resolution']);
  document.getElementById('save-btn').textContent = 'Update entry';
  document.getElementById('cancel-edit-btn').style.display = 'block';
  go('s-new');
}

async function confirmDelete(id) {
  try {
    await apiFetch('/' + id, { method: 'DELETE' });
    entriesCache = entriesCache.filter(r => r.id !== id);
    confirmingDeleteId = null;
    showToast('Deleted.');
    renderLog();
  } catch (e) {
    showToast("Couldn't delete — check your connection.");
  }
}

// ---------- Summary ----------

function parseReturnGapMinutes(text) {
  if (!text) return null;
  const m = String(text).trim().match(/(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m)\b/i);
  if (!m) return null;
  const num = parseFloat(m[1]);
  const unit = m[2].toLowerCase();
  return unit.startsWith('h') ? num * 60 : num;
}

function rangeStartDate(range) {
  const d = new Date();
  if (range === 'month') d.setMonth(d.getMonth() - 1);
  else if (range === '3months') d.setMonth(d.getMonth() - 3);
  else return null;
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function renderRangeRow() {
  const ranges = [['month', 'Last month'], ['3months', 'Last 3 months'], ['all', 'All time']];
  document.getElementById('range-row').innerHTML = ranges.map(([key, label]) =>
    `<div class="chip ${currentRange === key ? 'sel' : ''}" onclick="setRange('${key}')">${label}</div>`
  ).join('');
}

function setRange(range) {
  currentRange = range;
  renderSummary();
}

function renderSummary() {
  renderRangeRow();
  const start = rangeStartDate(currentRange);
  const records = entriesCache.filter(r => !start || (r.fields['Date'] && r.fields['Date'] >= start));
  const container = document.getElementById('summary-content');

  if (!records.length) {
    container.innerHTML = '<div class="empty-state" style="padding-top:40px"><div class="eh">No entries in this range</div></div>';
    return;
  }

  const buckets = { 'res-none': 0, 'res-partial': 0, 'res-full': 0, 'res-reerupted': 0 };
  const bucketLabels = { 'res-none': 'None', 'res-partial': 'Partial', 'res-full': 'Full', 'res-reerupted': 'Re-erupted' };
  const bucketColors = { 'res-none': 'var(--soft)', 'res-partial': 'var(--gold)', 'res-full': 'var(--teal)', 'res-reerupted': 'var(--plum)' };
  const topicCounts = {};
  let gapSum = 0, gapCount = 0, gapExcluded = 0;

  records.forEach(r => {
    const f = r.fields;
    const res = classifyResolution(f['Resolution']);
    buckets[res.cls]++;
    if (f['Topic Tag']) topicCounts[f['Topic Tag']] = (topicCounts[f['Topic Tag']] || 0) + 1;
    if (f['Return Gap']) {
      const mins = parseReturnGapMinutes(f['Return Gap']);
      if (mins != null) { gapSum += mins; gapCount++; }
      else gapExcluded++;
    }
  });

  const total = records.length;
  const bucketRows = Object.keys(buckets).map(cls => {
    const pct = Math.round((buckets[cls] / total) * 100);
    return `<div class="bar-row">
      <div class="bar-top"><span>${bucketLabels[cls]}</span><span>${pct}% (${buckets[cls]})</span></div>
      <div class="bar-track"><div class="bar-fill" style="width:${pct}%;background:${bucketColors[cls]}"></div></div>
    </div>`;
  }).join('');

  const topTopics = Object.entries(topicCounts).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const topicRows = topTopics.length
    ? topTopics.map(([topic, count]) => `<div class="topic-row"><span>${escapeHtml(topic)}</span><span>${count}</span></div>`).join('')
    : '<div class="stat-note">No topic tags recorded yet.</div>';

  let gapText = 'Not enough data';
  if (gapCount) {
    const avg = gapSum / gapCount;
    gapText = avg >= 60 ? (avg / 60).toFixed(1) + ' hrs' : Math.round(avg) + ' min';
  }
  const gapNote = gapExcluded ? `<div class="stat-note">${gapExcluded} entr${gapExcluded === 1 ? 'y' : 'ies'} excluded — return gap text couldn't be parsed.</div>` : '';

  container.innerHTML = `
    <div class="stat-card" style="margin-bottom:14px">
      <div class="stat-num">${total}</div>
      <div class="stat-label">Incidents logged</div>
    </div>
    <div class="stat-card" style="margin-bottom:14px">
      <div class="flabel" style="margin-bottom:12px">Resolution breakdown</div>
      ${bucketRows}
    </div>
    <div class="stat-card" style="margin-bottom:14px">
      <div class="flabel" style="margin-bottom:10px">Most common topics</div>
      ${topicRows}
    </div>
    <div class="stat-card">
      <div class="stat-num" style="font-size:22px">${gapText}</div>
      <div class="stat-label">Average return gap</div>
      ${gapNote}
    </div>
  `;
}

// ---------- Export ----------

function csvEscape(val) {
  const s = String(val == null ? '' : val);
  if (/[",\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

async function exportCSV() {
  await loadEntries();
  const headers = ['Date', 'Time', 'Topic', 'Topic Tag', 'Initiator', 'Their Response', 'Exit', 'Return Gap', 'Return Type', 'Resolution', 'Notes', 'Created At'];
  const rows = sortedEntries().map(r => headers.map(h => csvEscape(r.fields[h])).join(','));
  const csv = [headers.join(','), ...rows].join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'communication-log-export.csv';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast('Exported.');
}

// ---------- Init ----------

document.getElementById('gate-input').addEventListener('keydown', e => {
  if (e.key === 'Enter') submitPasscode();
});

renderChipGroups();

const savedPasscode = localStorage.getItem(PASSCODE_KEY);
if (savedPasscode) {
  enterApp();
} else {
  showGate(false);
}
