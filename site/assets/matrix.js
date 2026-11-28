// The dependency structure matrix: rows and columns ordered by layer (query-core matrix()), cells
// coloured by value references with a corner for type-only ones, upward cells outlined, cycles as
// tinted squares. Clicking a cell asks `why` for that pair, the same answer `atlas query why` prints.
import { LEVELS, answerHtml, ask, esc, matrix } from './query-core.mjs'
import { citer, fillEvidence, loadAtlas, params } from './explore-common.js'

const $ = (id) => document.getElementById(id)
const host = $('dsm'), sheet = $('dsm-sheet'), detail = $('dsm-detail')
let atlas, cite, m, sel = null
const p0 = params()
const state = { level: p0.level || 'module', tests: p0.tests === '1' }

const fmt = (n) => (n >= 10000 ? Math.round(n / 1000) + 'k' : n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : String(n))

// Shortest unique tail of each path ("apps/api/src/billing" -> "billing", or "api/billing" when needed).
function shortLabels(rows) {
	if (state.level === 'unit') return rows.map((r) => r.label)
	const segs = rows.map((r) => r.label.split(/[/.]/).filter((s) => s !== 'src'))
	const tail = (s, k) => s.slice(-k).join('/')
	return segs.map((s, i) => {
		for (let k = 1; k <= s.length; k++) if (segs.every((o, j) => j === i || tail(o, k) !== tail(s, k))) return tail(s, k)
		return rows[i].label
	})
}
const groupOf = (r) => {
	if (state.level === 'component') return r.key.split('.')[0]
	if (state.level === 'unit') { const n = atlas.ix.nodes.get(r.key); return n?.kind === 'External' ? '(external)' : (atlas.ix.files[n?.file]?.module ?? '').split('/').slice(0, 2).join('/') }
	return r.key.split('/').slice(0, 2).join('/')
}

function render() {
	m = matrix(atlas.ix, { level: state.level, tests: state.tests })
	const n = m.rows.length
	const short = shortLabels(m.rows)
	const groups = [...new Set(m.rows.map(groupOf))]
	const at = new Map(m.cells.map((c) => [c.i * n + c.j, c]))
	const max = Math.max(1, ...m.cells.map((c) => c.value))
	// Fit the matrix to the page: 16 to 30 px cells, scrolling past that.
	const avail = host.parentElement.clientWidth - 230
	const cs = Math.max(16, Math.min(30, Math.floor(avail / Math.max(n, 1))))
	host.style.setProperty('--cs', cs + 'px')
	host.classList.toggle('tight', cs < 21)
	const head = `<tr><th class="corner" colspan="2"><span>uses →</span></th>${m.rows.map((r, j) => `<th class="col" data-j="${j}" title="${esc(r.label)}">${j + 1}</th>`).join('')}</tr>`
	const body = m.rows.map((r, i) => {
		const g = groups.indexOf(groupOf(r)) % 10 + 1
		let tds = ''
		for (let j = 0; j < n; j++) {
			const c = at.get(i * n + j)
			const block = r.cycle != null && m.rows[j].cycle === r.cycle
			const cls = [i === j ? 'diag' : '', block ? 'blk' : '', c ? 'on' : '', c?.up && !c.cycle ? 'up' : '', c?.up && c.cycle ? 'cup' : '', c && !c.value ? 'tonly' : '', c?.type ? 'hast' : ''].filter(Boolean).join(' ')
			if (!c) { tds += `<td${cls ? ` class="${cls}"` : ''} data-i="${i}" data-j="${j}"></td>`; continue }
			const a = c.value ? (0.18 + 0.82 * Math.log1p(c.value) / Math.log1p(max)).toFixed(2) : 0
			const tip = `${m.rows[i].label} → ${m.rows[j].label}: ${c.value} value, ${c.type} type-only references${c.up && !c.cycle ? ' (upward: breaks the layering)' : c.cycle ? ' (inside a cycle)' : ''}`
			tds += `<td class="${cls}" style="--a:${a}" data-i="${i}" data-j="${j}" tabindex="0" title="${esc(tip)}">${c.value ? fmt(c.value) : fmt(c.type)}</td>`
		}
		return `<tr><th class="lab" data-i="${i}" style="--g:var(--series-${g})"><a href="explore.html?q=uses&thing=${encodeURIComponent(r.thing)}" title="${esc(r.label)}${r.cycle != null ? ` (cycle ${r.cycle + 1})` : ''}">${esc(short[i])}</a></th><th class="num${r.cycle != null ? ' cyc' : ''}" data-i="${i}">${i + 1}</th>${tds}</tr>`
	}).join('')
	host.innerHTML = `<table class="dsm-t"><thead>${head}</thead><tbody>${body}</tbody></table>`
	const deps = m.cells.length, inCycles = m.cycles.reduce((s, c) => s + c.length, 0)
	const up = m.cells.filter((c) => c.up && !c.cycle).sort((a, b) => b.value - a.value || b.type - a.type)
	$('dsm-stats').innerHTML = `<span>${n} ${esc(LEVELS[state.level].label.toLowerCase())} · ${deps} dependencies · <b>${up.length}</b> upward · <b>${m.cycles.length}</b> cycle${m.cycles.length === 1 ? '' : 's'}${inCycles ? ` covering ${inCycles} rows` : ''}</span>` +
		(up.length ? `<span class="dsm-list">Upward: ${up.slice(0, 12).map((c) => `<button class="qx-chip" data-i="${c.i}" data-j="${c.j}">${esc(short[c.i])} → ${esc(short[c.j])} <span class="n">${c.value ? c.value : c.type + ' type'}</span></button>`).join('')}${up.length > 12 ? ` <span class="ui-muted">+${up.length - 12} more</span>` : ''}</span>` : '') +
		(m.cycles.length ? `<span class="dsm-list">Cycles: ${m.cycles.map((c, k) => `<span class="qx-chip static" title="${esc(c.map((i) => m.rows[i].label).join(' ⇄ '))}">${k + 1}: ${c.length} rows, ${esc(short[c[0]])} … ${esc(short[c[c.length - 1]])}</span>`).join('')}</span>` : '')
	$('dsm-levels').innerHTML = atlas.data.levels.map((l) => `<button type="button" role="radio" aria-checked="${l === state.level}" data-l="${l}" class="ui-btn outline sm">${esc(LEVELS[l].label)}</button>`).join('')
	$('dsm-tests').checked = state.tests
	if (sel) open(sel.i, sel.j, false)
}

function open(i, j, scroll = true) {
	const n = m.rows.length
	if (i >= n || j >= n || i === j) return close()
	sel = { i, j }
	const a = m.rows[i], b = m.rows[j]
	const c = m.cells.find((x) => x.i === i && x.j === j)
	const back = m.cells.find((x) => x.i === j && x.j === i)
	host.querySelectorAll('td.sel').forEach((t) => t.classList.remove('sel'))
	host.querySelector(`td[data-i="${i}"][data-j="${j}"]`)?.classList.add('sel')
	$('dsm-sheet-title').textContent = `${a.label} → ${b.label}`
	const note = !c ? 'No references.' : c.cycle ? `Inside cycle ${a.cycle + 1}: these rows reach each other through value references.` : c.up ? 'Upward: the row sits below the column in the layering, so this dependency breaks it.' : 'Downward: this follows the layering.'
	const ans = ask(atlas.ix, 'why', { thing: a.thing, to: b.thing }, { tests: state.tests })
	const href = (thing) => `explore.html?q=uses&thing=${encodeURIComponent(thing)}`
	detail.innerHTML = `<p class="dsm-note">${esc(note)}${back ? ` <button class="linkish" data-i="${j}" data-j="${i}">Reverse: ${back.value} value, ${back.type} type-only</button>` : ''} <a href="explore.html?q=why&thing=${encodeURIComponent(a.thing)}&to=${encodeURIComponent(b.thing)}${state.tests ? '&tests=1' : ''}">Open in Explore</a></p>${answerHtml(atlas.ix, ans, { cite, href })}`
	sheet.hidden = false
	document.body.classList.add('dsm-open')
	fillEvidence(detail, atlas)
	if (scroll) { detail.scrollTop = 0; host.querySelector('td.sel')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }
}
function close() { sel = null; sheet.hidden = true; document.body.classList.remove('dsm-open'); host.querySelectorAll('td.sel').forEach((t) => t.classList.remove('sel')) }

// Crosshair: highlight the hovered cell's row and column.
const hl = document.createElement('style')
document.head.append(hl)
host.addEventListener('pointerover', (e) => {
	const t = e.target.closest('td, th.lab, th.num, th.col')
	if (!t) return
	const i = t.dataset.i, j = t.dataset.j
	hl.textContent = (i != null ? `.dsm-t tr:has(> [data-i="${i}"]) > * { background-color: var(--muted); } .dsm-t th[data-i="${i}"] { color: var(--foreground); font-weight: 500; }` : '') + (j != null ? `.dsm-t [data-j="${j}"]:not(.on) { background-color: var(--muted); } .dsm-t th[data-j="${j}"] { color: var(--foreground); font-weight: 600; }` : '')
})
host.addEventListener('pointerleave', () => { hl.textContent = '' })
const activate = (e) => { const t = e.target.closest('td.on, button[data-i]'); if (t) open(+t.dataset.i, +t.dataset.j) }
host.addEventListener('click', activate)
$('dsm-stats').addEventListener('click', activate)
detail.addEventListener('click', (e) => { if (e.target.closest('button[data-i]')) activate(e) })
host.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(e) } })
$('dsm-close').addEventListener('click', close)
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !document.getElementById('pop')?.matches('[style*="block"]')) close() })
const sync = () => history.replaceState(null, '', `?level=${state.level}${state.tests ? '&tests=1' : ''}`)
$('dsm-levels').addEventListener('click', (e) => { const b = e.target.closest('button[data-l]'); if (b) { state.level = b.dataset.l; sel = null; close(); sync(); render() } })
$('dsm-tests').addEventListener('change', (e) => { state.tests = e.target.checked; sync(); render() })
let rt
addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(render, 150) })

try {
	atlas = await loadAtlas()
	cite = citer(atlas)
	if (!atlas.data.levels.includes(state.level)) state.level = 'module'
	render()
} catch (e) {
	host.innerHTML = `<p class="marker">Could not load the facts: ${esc(e.message)}. Serve the site over HTTP.</p>`
}
