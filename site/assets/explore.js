// The Explore page: pick a thing, pick a question, read the answer. State lives in the URL
// (?q=uses&thing=…&to=…&types=1), so every answer is a link.
import { QUESTION, QUESTIONS, answerHtml, ask, catalog, cliLine, esc, resolveThing } from './query-core.mjs'
import { citer, fillEvidence, loadAtlas, params } from './explore-common.js'

const $ = (id) => document.getElementById(id)
const answerEl = $('qx-answer'), questionsEl = $('qx-questions'), cliEl = $('qx-cli'), startEl = $('qx-start')
const KIND_RANK = { service: 0, external: 1, layer: 2, module: 3, component: 3, class: 4, function: 5, file: 6, interface: 7, typealias: 8, variable: 5 }

let atlas, things, byQ, cite
const state = { q: 'uses', thing: '', to: '', focus: '', types: false, tests: false, depth: '' }

const labelOf = (q) => byQ.get(q)?.label ?? q.replace(/^(module|file|component|unit):/, '')
const urlOf = (s) => {
	const u = new URLSearchParams()
	u.set('q', s.q)
	for (const k of ['thing', 'to', 'focus', 'depth']) if (s[k]) u.set(k, s[k])
	for (const k of ['types', 'tests']) if (s[k]) u.set(k, '1')
	return '?' + u
}
const fromUrl = () => {
	const p = params()
	Object.assign(state, { q: QUESTION[p.q] ? p.q : 'uses', thing: p.thing || p.from || '', to: p.to || '', focus: p.focus || '', types: p.types === '1', tests: p.tests === '1', depth: p.depth || '' })
}

// --- Suggestions -----------------------------------------------------------------------------------------
function search(text, limit = 30) {
	const t = text.trim().toLowerCase()
	if (!t) return []
	const scored = []
	for (const x of things) {
		if (x.test && !state.tests) continue
		const l = x.label.toLowerCase()
		let s = l === t ? 0 : l.startsWith(t) ? 1 : l.includes(t) ? 2 : x.q.toLowerCase().includes(t) ? 3 : -1
		if (s < 0) continue
		scored.push([s, KIND_RANK[x.kind] ?? 9, -(x.uses ?? 0), x.label.length, x])
	}
	scored.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3])
	return scored.slice(0, limit).map((x) => x[4])
}

function combo(input, list, onPick) {
	let items = [], active = -1
	const close = () => { list.innerHTML = ''; list.classList.remove('open'); input.setAttribute('aria-expanded', 'false'); active = -1 }
	const paint = () => list.querySelectorAll('[role=option]').forEach((o, i) => { o.classList.toggle('active', i === active); o.setAttribute('aria-selected', String(i === active)); if (i === active) o.scrollIntoView({ block: 'nearest' }) })
	const open = () => {
		items = search(input.value)
		if (!items.length) return close()
		list.innerHTML = items.map((x, i) => `<div role="option" id="${list.id}-${i}" data-i="${i}"><b>${esc(x.label)}</b><span class="qa-kind">${esc(x.kind)}</span><span class="sub">${esc(x.sub ?? '')}</span></div>`).join('')
		list.classList.add('open'); input.setAttribute('aria-expanded', 'true'); active = 0; paint()
	}
	const pick = (x) => { close(); input.value = x ? x.label : input.value; onPick(x ? x.q : input.value.trim()) }
	input.addEventListener('input', open)
	input.addEventListener('focus', () => { if (input.value) open() })
	input.addEventListener('keydown', (e) => {
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (!items.length) open(); active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; paint(); e.preventDefault() }
		else if (e.key === 'Enter') { e.preventDefault(); pick(list.classList.contains('open') ? items[active] : null) }
		else if (e.key === 'Escape') close()
	})
	list.addEventListener('pointerdown', (e) => { const o = e.target.closest('[role=option]'); if (o) { e.preventDefault(); pick(items[+o.dataset.i]) } })
	input.addEventListener('blur', () => setTimeout(close, 120))
}

// --- Rendering --------------------------------------------------------------------------------------------
function isService(q) {
	const r = resolveThing(atlas.ix, q)
	return !!r.ids?.some((id) => atlas.ix.nodes.get(id)?.service || atlas.ix.nodes.get(id)?.kind === 'External')
}

function renderQuestions() {
	const name = state.thing ? `<b>${esc(labelOf(state.thing))}</b>` : '<span class="ph">…</span>'
	const service = state.thing && isService(state.thing)
	questionsEl.innerHTML = QUESTIONS.map((x) => {
		const text = esc(x.ask).replace('{thing}', name).replace('{to}', state.to ? `<b>${esc(labelOf(state.to))}</b>` : '<span class="ph">…</span>').replace('{focus}', state.focus ? `<b>“${esc(state.focus)}”</b>` : '<span class="ph">…</span>')
		const off = x.needs === 'service' && state.thing && !service
		return `<button type="button" role="radio" aria-checked="${x.q === state.q}" data-q="${x.q}"${off ? ' disabled title="Only for Effect services and externals"' : ''}><span class="t">${text}</span><span class="h">${esc(x.help)}</span></button>`
	}).join('')
	const spec = QUESTION[state.q]
	$('qx-to-row').hidden = !spec.args.includes('to')
	$('qx-focus-row').hidden = !spec.args.includes('focus')
	document.querySelector('.qx-pick:first-child').hidden = !spec.args.includes('thing')
	for (const l of document.querySelectorAll('#qx-opts [data-o]')) l.hidden = !spec.opts.includes(l.dataset.o)
}

function renderStart() {
	if (state.thing || !QUESTION[state.q].args.includes('thing')) { startEl.innerHTML = ''; return }
	const top = (pred, n) => things.filter((x) => !x.test && pred(x)).sort((a, b) => (b.uses ?? 0) - (a.uses ?? 0)).slice(0, n)
	const chips = (xs) => xs.map((x) => `<a class="qx-chip" href="${esc(urlOf({ ...state, thing: x.q }))}" data-thing="${esc(x.q)}" title="${esc(x.sub ?? x.q)}">${esc(x.label)}<span class="qa-kind">${esc(x.kind)}</span></a>`).join('')
	const services = top((x) => x.kind === 'service' || x.kind === 'external', 10)
	const decls = top((x) => !['module', 'file', 'component', 'service', 'external', 'layer'].includes(x.kind), 10)
	const mods = things.filter((x) => x.kind === 'module' && !x.test).sort((a, b) => parseInt(b.sub) - parseInt(a.sub)).slice(0, 8)
	startEl.innerHTML = `<h2>Start with</h2>${services.length ? `<p class="qx-h">Most used services</p><div class="qx-chips">${chips(services)}</div>` : ''}<p class="qx-h">Most used declarations</p><div class="qx-chips">${chips(decls)}</div><p class="qx-h">Largest modules</p><div class="qx-chips">${chips(mods)}</div>`
}

function render() {
	$('qx-thing').value = state.thing ? labelOf(state.thing) : ''
	$('qx-to').value = state.to ? labelOf(state.to) : ''
	$('qx-focus').value = state.focus
	$('qx-types').checked = state.types; $('qx-tests').checked = state.tests; $('qx-depth').value = state.depth
	renderQuestions()
	renderStart()
	const spec = QUESTION[state.q]
	const p = { thing: state.thing, to: state.to, focus: state.focus }
	const opts = { types: state.types, tests: state.tests, ...(state.depth ? { depth: state.depth } : {}) }
	const missing = spec.args.filter((k) => !p[k])
	if (missing.length) {
		answerEl.innerHTML = `<p class="ui-muted">${missing.includes('thing') ? 'Type a name above or pick one below.' : missing.includes('to') ? 'Name the target too.' : 'Type a few words.'}</p>`
		cliEl.innerHTML = ''
		return
	}
	const a = ask(atlas.ix, state.q, p, opts)
	const href = (thing) => urlOf({ ...state, q: spec.args.includes('thing') && !(spec.needs === 'service' && !isService(thing)) ? state.q : 'uses', thing })
	answerEl.innerHTML = `<h2 class="qa-title">${esc(a.title ?? spec.ask)}</h2>${answerHtml(atlas.ix, a, { cite, href })}`
	cliEl.innerHTML = `<code>${esc(cliLine(state.q, p, opts))}</code>`
	document.title = (a.title ?? 'Explore') + ' · ' + atlas.data.name + ' atlas'
	fillEvidence(answerEl, atlas)
}

const go = (patch, push = true) => {
	Object.assign(state, patch)
	if (push) history.pushState(null, '', urlOf(state)); else history.replaceState(null, '', urlOf(state))
	render()
}

// --- Wiring -----------------------------------------------------------------------------------------------
try {
	atlas = await loadAtlas()
	things = catalog(atlas.ix)
	byQ = new Map(things.map((x) => [x.q, x]))
	cite = citer(atlas)
	fromUrl()
	combo($('qx-thing'), $('qx-sugg'), (q) => go({ thing: q }))
	combo($('qx-to'), $('qx-sugg-to'), (q) => go({ to: q }))
	$('qx-focus').addEventListener('change', (e) => go({ focus: e.target.value.trim() }))
	$('qx-types').addEventListener('change', (e) => go({ types: e.target.checked }, false))
	$('qx-tests').addEventListener('change', (e) => go({ tests: e.target.checked }, false))
	$('qx-depth').addEventListener('change', (e) => go({ depth: e.target.value }, false))
	questionsEl.addEventListener('click', (e) => { const b = e.target.closest('button[data-q]'); if (b && !b.disabled) go({ q: b.dataset.q }) })
	// Links inside answers ask about another thing without reloading the page.
	document.querySelector('.qx').addEventListener('click', (e) => {
		const a = e.target.closest('a.qa-node, a.qa-thing, a.qx-chip, .qa-error a')
		if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return
		const u = new URL(a.href, location.href)
		if (u.pathname !== location.pathname) return
		e.preventDefault()
		const p = Object.fromEntries(u.searchParams)
		go({ q: p.q || state.q, thing: p.thing || '' })
		scrollTo({ top: 0 })
	})
	addEventListener('popstate', () => { fromUrl(); render() })
	render()
} catch (e) {
	answerEl.innerHTML = `<p class="marker">Could not load the facts: ${esc(e.message)}. Serve the site over HTTP (for example <code>python3 -m http.server -d build/site</code>).</p>`
}
