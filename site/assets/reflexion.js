// Reflexion view: elements on a circle grouped by container, arrows colored by class
// (convergence, divergence, absence). Hover an element to isolate its arrows; click an arrow to open its evidence.
{
	const DATA = JSON.parse(document.getElementById('rx-data').textContent)
	const NS = 'http://www.w3.org/2000/svg'
	const el = (tag, attrs, parent) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); parent?.appendChild(e); return e }
	const group = (id) => id.split('.').slice(0, id.startsWith('system.') ? 2 : 1).join('.')
	const views = []
	for (const box of document.querySelectorAll('.rx-view')) {
		const { nodes, arrows } = DATA[box.dataset.level]
		const svg = box.querySelector('svg')
		const many = nodes.length > 12
		const W = 1000, H = many ? 860 : 460, R = many ? 255 : 120, cx = W / 2, cy = H / 2
		svg.setAttribute('viewBox', `0 0 ${W} ${H}`)
		const defs = el('defs', {}, svg)
		for (const c of ['convergence', 'divergence', 'absence']) {
			const m = el('marker', { id: `rx-head-${box.dataset.level}-${c}`, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 9, markerHeight: 9, markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse' }, defs)
			el('path', { d: 'M0,0 L10,5 L0,10 z', class: `rx-head ${c}` }, m)
		}
		const sorted = [...nodes].sort((a, b) => (a.id.startsWith('system.') ? 0 : 1) - (b.id.startsWith('system.') ? 0 : 1) || a.id.localeCompare(b.id))
		const groups = [...new Set(sorted.map((n) => group(n.id)))]
		// Leave a gap between groups so containers read as arcs.
		const slots = sorted.length + groups.length
		const pos = {}
		let slot = 0, last = null
		for (const n of sorted) {
			if (group(n.id) !== last) { slot++; last = group(n.id) }
			const a = (2 * Math.PI * slot) / slots - Math.PI / 2
			pos[n.id] = { x: cx + R * Math.cos(a), y: cy + R * Math.sin(a), a, n, g: groups.indexOf(group(n.id)) }
			slot++
		}
		const gArrows = el('g', {}, svg), gNodes = el('g', {}, svg)
		const max = Math.max(...arrows.map((a) => a.total), 1)
		const lines = arrows.map((a) => {
			const p = pos[a.from], q = pos[a.to]
			const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy) || 1
			const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2
			// Pull the curve toward the center, and offset it to its own right so A->B and B->A do not overlap.
			const k = 0.45, off = 10
			const qx = mx + (cx - mx) * k + (-dy / len) * off, qy = my + (cy - my) * k + (dx / len) * off
			const shrink = (x, y, tx, ty, d) => { const l = Math.hypot(tx - x, ty - y) || 1; return [x + ((tx - x) * d) / l, y + ((ty - y) * d) / l] }
			const [sx, sy] = shrink(p.x, p.y, qx, qy, 8), [ex, ey] = shrink(q.x, q.y, qx, qy, 9)
			const path = el('path', { d: `M${sx},${sy} Q${qx},${qy} ${ex},${ey}`, class: `rx-arrow ${a.cls}${a.weak ? ' weak' : ''}`, 'stroke-width': (1 + 3 * Math.sqrt(a.total / max)).toFixed(2), 'marker-end': `url(#rx-head-${box.dataset.level}-${a.cls})` }, gArrows)
			el('title', {}, path).textContent = `${a.cls}: ${a.from.replace(/^system\./, '')} → ${a.to.replace(/^system\./, '')}${a.total ? ` (${a.total})` : ''}`
			path.addEventListener('click', () => openRow(a.row))
			return { a, path }
		})
		for (const id in pos) {
			const p = pos[id]
			const g = el('g', { class: 'rx-node', tabindex: 0 }, gNodes)
			el('circle', { cx: p.x, cy: p.y, r: 6, style: `fill: var(--series-${(p.g % 10) + 1})` }, g)
			// Labels point away from the center, as in a chord diagram, so neighbors never overlap.
			const right = Math.cos(p.a) >= 0, deg = (p.a * 180) / Math.PI + (right ? 0 : 180)
			const t = el('text', { x: right ? 12 : -12, y: 4, transform: `translate(${p.x},${p.y}) rotate(${deg})`, 'text-anchor': right ? 'start' : 'end' }, g)
			t.textContent = p.n.label
			el('title', {}, g).textContent = p.n.title
			const focus = (on) => { svg.classList.toggle('focus', on); for (const l of lines) l.path.classList.toggle('on', on && (l.a.from === id || l.a.to === id)) }
			g.addEventListener('pointerenter', () => focus(true)); g.addEventListener('pointerleave', () => focus(false))
			g.addEventListener('focus', () => focus(true)); g.addEventListener('blur', () => focus(false))
		}
		views.push(lines)
	}
	const openRow = (id) => {
		const tr = document.getElementById(id); if (!tr) return
		document.querySelectorAll('.rx-table tr.sel').forEach((x) => x.classList.remove('sel'))
		tr.classList.add('sel'); tr.querySelector('details')?.setAttribute('open', '')
		tr.scrollIntoView({ behavior: 'smooth', block: 'center' })
	}
	// Filters apply to arrows and rows together.
	const boxes = [...document.querySelectorAll('.rx-controls [data-cls]')], weak = document.querySelector('.rx-controls [data-weak]'), search = document.querySelector('[data-rx-filter]')
	const apply = () => {
		const on = new Set(boxes.filter((b) => b.checked).map((b) => b.dataset.cls)), text = search.value.toLowerCase()
		const visible = new Set()
		document.querySelectorAll('.rx-table tbody tr').forEach((tr) => {
			const show = on.has(tr.dataset.class) && (weak.checked || tr.dataset.weak !== '1') && tr.textContent.toLowerCase().includes(text)
			tr.style.display = show ? '' : 'none'
			if (show) visible.add(tr.id)
		})
		for (const lines of views) for (const l of lines) l.path.style.display = visible.has(l.a.row) ? '' : 'none'
	}
	for (const b of [...boxes, weak]) b.addEventListener('change', apply)
	search.addEventListener('input', apply)
}
