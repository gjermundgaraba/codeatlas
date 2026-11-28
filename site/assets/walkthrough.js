// Walkthrough runtime (from experiment 3): numbered path, dashed side branches, code panel, quiz.

{
const DATA = JSON.parse(document.getElementById('wt-data').textContent)
const state = { selected: DATA.default, answers: {} }
const order = []
const byId = {}
DATA.steps.forEach((s, i) => {
	s.index = i + 1
	order.push(s.id); byId[s.id] = s
	s.branches.forEach((b) => { b.parent = s.id; order.push(b.id); byId[b.id] = b })
})
const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const rows = document.getElementById('rows')
const flow = document.getElementById('flow')
const wires = document.getElementById('wires')

function nodeHtml(n, branch) {
	const open = state.selected === n.id
	const k = branch ? '' : `<span class="k">${n.index}</span>`
	const bk = n.boundary ? `<span class="bk" title="Static tracing stops here; the text explains how control gets across">${esc(BOUNDARY[n.boundary.kind] ?? n.boundary.kind)}</span>` : ''
	return `<button class="node${branch ? ' branch' : ''}${n.boundary ? ' bound' : ''}" data-id="${n.id}" aria-expanded="${open}" aria-controls="detail"><span class="n">${k}${esc(n.label)}</span><span class="s">${bk}${esc(n.sub)}</span></button>`
}
// A step where static tracing cannot follow the code (written by `atlas flow`): a queue between workers, a callback
// from a library, a call chosen at runtime, a hop the writer named.
const BOUNDARY = { queue: 'queue', callback: 'callback', dynamic: 'runtime dispatch', unresolved: 'unresolved', handoff: 'handoff' }
function codeHtml(code) {
	return code.map((l) => l === null
		? '<span class="row"><span class="ln"></span>…</span>'
		: `<span class="row"><span class="ln">${l[0]}</span>${esc(l[1]) || ' '}</span>`).join('')
}
function detailHtml(n) {
			return `<div class="detail ui-enter" id="detail" role="region" aria-label="${esc(n.label)}"><p>${n.text}</p>${n.boundary ? `<p class="bnote"><span class="ui-status" data-tone="warning">${esc(BOUNDARY[n.boundary.kind] ?? n.boundary.kind)}</span> ${n.boundary.note}</p>` : ''}<div class="ref">${n.gh && n.gh !== '#' ? `<a href="${n.gh}" target="_blank" rel="noopener">${esc(n.ref)}</a>` : esc(n.ref)}</div><pre class="code">${codeHtml(n.code)}</pre></div>`
}
function render() {
	const sel = byId[state.selected]
	const owner = sel.parent || sel.id
	rows.innerHTML = DATA.steps.map((s, i) => {
		const br = s.branches.map((b) => nodeHtml(b, true)).join('')
		const gap = i < DATA.steps.length - 1 ? `<div class="gap" title="${esc(s.out)}">${esc(s.out)}</div>` : ''
		return `<div class="step" data-step="${s.id}">${nodeHtml(s, false)}<div class="branches">${br}</div>${owner === s.id ? detailHtml(sel) : ''}</div>${gap}`
	}).join('')
	const i = order.indexOf(state.selected)
	document.getElementById('pos').textContent = sel.parent ? `Side branch of step ${byId[sel.parent].index}` : `Step ${sel.index} of ${DATA.steps.length}`
	wire()
}
function wire() {
	const box = flow.getBoundingClientRect()
	const r = (id) => { const e = rows.querySelector(`[data-id="${id}"]`).getBoundingClientRect(); return { l: e.left - box.left, r: e.right - box.left, t: e.top - box.top, b: e.bottom - box.top, m: (e.top + e.bottom) / 2 - box.top } }
	wires.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`)
	let s = '<defs>' + [['main', 'var(--chart-1)'], ['side', 'var(--muted-foreground)']].map(([k, c]) => `<marker id="a-${k}" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6" markerHeight="6" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0L6,3L0,6z" fill="${c}"/></marker>`).join('') + '</defs>'
	DATA.steps.forEach((st, i) => {
		const a = r(st.id)
		if (i < DATA.steps.length - 1) {
			const b = r(DATA.steps[i + 1].id)
			s += `<path d="M${a.l + 16},${a.b}V${b.t - 2}" fill="none" stroke="var(--chart-1)" stroke-width="1.5" marker-end="url(#a-main)"/>`
		}
		st.branches.forEach((br) => {
			const b = r(br.id)
			const mx = (a.r + b.l) / 2
			s += `<path d="M${a.r},${a.m}H${mx}V${b.m}H${b.l - 2}" fill="none" stroke="var(--muted-foreground)" stroke-dasharray="3 3" marker-end="url(#a-side)"/>`
		})
	})
	wires.innerHTML = s
}
function select(id, focus) {
	state.selected = id
	render()
	if (focus) rows.querySelector(`[data-id="${id}"]`).focus()
}
rows.addEventListener('click', (e) => { const n = e.target.closest('.node'); if (n) select(n.dataset.id, true) })
rows.addEventListener('keydown', (e) => {
	const n = e.target.closest('.node'); if (!n) return
	const i = order.indexOf(n.dataset.id)
	if (e.key === 'ArrowDown' || e.key === 'ArrowRight') select(order[Math.min(i + 1, order.length - 1)], true)
	else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') select(order[Math.max(i - 1, 0)], true)
	else if (e.key === 'Home') select(order[0], true)
	else if (e.key === 'End') select(order[order.length - 1], true)
	else return
	e.preventDefault()
})
const mainIds = DATA.steps.map((s) => s.id)
const stepBy = (d) => { const cur = byId[state.selected]; const i = mainIds.indexOf(cur.parent || cur.id); const j = cur.parent && d > 0 ? i + 1 : i + d; select(mainIds[Math.max(0, Math.min(mainIds.length - 1, j))], false) }
document.getElementById('prev').addEventListener('click', () => stepBy(-1))
document.getElementById('next').addEventListener('click', () => stepBy(1))
new ResizeObserver(wire).observe(flow)

const quiz = document.getElementById('quiz')
function renderQuiz() {
	quiz.innerHTML = DATA.quiz.map((q, qi) => {
		const a = state.answers[qi]
		const done = a !== undefined
		const opts = q.options.map((o, oi) => {
			const mark = !done ? '' : oi === q.answer ? 'right' : oi === a ? 'wrong' : ''
			return `<button class="ui-btn outline sm" data-q="${qi}" data-o="${oi}" ${mark ? `data-mark="${mark}"` : ''} ${done ? 'aria-disabled="true"' : ''}><span>${o}</span></button>`
		}).join('')
		const fb = !done ? '' : `<div class="fb ui-enter"><span class="ui-status" data-tone="${a === q.answer ? 'success' : 'danger'}">${a === q.answer ? 'Right' : 'Not quite'}</span><span class="ui-muted">${q.why}</span> <button class="linkbtn" data-show="${q.node}">Show in the path</button></div>`
		return `<div class="q"><p>${qi + 1}. ${q.q}</p><div class="opts">${opts}</div>${fb}</div>`
	}).join('')
	const n = Object.keys(state.answers).length
	const right = Object.entries(state.answers).filter(([qi, a]) => DATA.quiz[qi].answer === a).length
	document.getElementById('score').textContent = n ? `${right} of ${n} answered correctly${n < DATA.quiz.length ? `, ${DATA.quiz.length - n} to go` : ''}` : `${DATA.quiz.length} questions`
}
quiz.addEventListener('click', (e) => {
	const show = e.target.closest('[data-show]')
	if (show) { select(show.dataset.show, true); rows.querySelector(`[data-id="${show.dataset.show}"]`).scrollIntoView({ block: 'center' }); return }
	const b = e.target.closest('[data-q]'); if (!b) return
	const qi = +b.dataset.q
	if (state.answers[qi] !== undefined) return
	state.answers[qi] = +b.dataset.o
	renderQuiz()
})
document.getElementById('reset').addEventListener('click', () => { state.answers = {}; renderQuiz() })
render(); renderQuiz()
}
