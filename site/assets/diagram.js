// Draws the checked diagrams from content/views/<id>.json (see lib/content.mjs) as inline SVG.
// kind "flow": boxes in layers, left to right (top to bottom when narrow), arrows labeled.
// kind "sequence": one lane per node, numbered messages top to bottom.
// Every arrow and box with evidence is a citation link, so the site's popover shows its lines.
{
	const NS = 'http://www.w3.org/2000/svg'
	const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
	const cite = (k, inner) => (k ? `<a class="cite dg-cite" href="#" data-k="${esc(k)}">${inner}</a>` : inner)
	const marker = `<defs><marker id="dg-a" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6" markerHeight="6" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0L6,3L0,6z" fill="var(--muted-foreground)"/></marker><marker id="dg-h" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6" markerHeight="6" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0L6,3L0,6z" fill="var(--chart-1)"/></marker></defs>`
	const fit = (t, w, px) => { t = String(t ?? ''); const n = Math.floor((w - 20) / px); return t.length > n ? t.slice(0, Math.max(1, n - 1)) + '…' : t }
	const box = (x, y, w, h, n) => cite(n.k, `<title>${esc(n.label)}${n.sub ? ' · ' + esc(n.sub) : ''}</title><rect x="${x + 0.5}" y="${y + 0.5}" width="${w - 1}" height="${h - 1}" rx="6" fill="var(--background)" stroke="${n.highlight ? 'var(--chart-1)' : 'var(--border)'}" stroke-width="${n.highlight ? 1.5 : 1}"/><text x="${x + 10}" y="${y + (n.sub ? 18 : 25)}" class="dg-n">${esc(fit(n.label, w, 7))}</text>${n.sub ? `<text x="${x + 10}" y="${y + 34}" class="dg-s">${esc(fit(n.sub, w, 6.2))}</text>` : ''}`)

	function layers(d) {
		const ids = d.nodes.map((n) => n.id), layer = Object.fromEntries(ids.map((id) => [id, 0]))
		for (let i = 0; i < ids.length; i++) for (const e of d.edges) if (e.from !== e.to && layer[e.to] <= layer[e.from] && layer[e.from] < ids.length - 1) layer[e.to] = layer[e.from] + 1
		const cols = []
		for (const n of d.nodes) (cols[layer[n.id]] ??= []).push(n)
		return cols.filter(Boolean)
	}

	function flow(d, w) {
		const cols = layers(d), NH = 44, gapY = 28
		const GAP = 100, wide = w >= 120 * cols.length + GAP * (cols.length - 1)
		const pos = {}
		let height
		if (wide) {
			const NW = Math.min(170, (w - GAP * (cols.length - 1)) / cols.length), step = cols.length > 1 ? (w - NW) / (cols.length - 1) : 0
			const rows = Math.max(...cols.map((c) => c.length))
			cols.forEach((c, i) => c.forEach((n, j) => (pos[n.id] = { col: i, x: i * step, y: j * (NH + gapY) + ((rows - c.length) * (NH + gapY)) / 2, w: NW })))
			height = rows * (NH + gapY) - gapY
		} else {
			let y = 0
			cols.forEach((c) => { const NW = (w - 12 * (c.length - 1)) / c.length; c.forEach((n, j) => (pos[n.id] = { x: j * (NW + 12), y, w: NW })); y += NH + 48 })
			height = y - 48
		}
		let s = marker, labels = '', lanes = 0
		const bottom = height
		for (const e of d.edges) {
			const a = pos[e.from], b = pos[e.to]
			let path, lx, ly
			if (wide) {
				const ay = a.y + NH / 2, by = b.y + NH / 2, ax = a.x + a.w, bx = b.x - 2
				// An edge that skips a column, or runs backward, goes around below every box so it never crosses one.
				if (b.col !== a.col + 1) { const lane = lanes++, yy = bottom + 16 + 14 * lane, g1 = ax + 12 + 6 * lane, g2 = b.x - 12 - 6 * lane; path = `M${ax},${ay}H${g1}V${yy}H${g2}V${by}H${bx}`; lx = (g1 + g2) / 2; ly = yy - 4 }
				else if (b.x > a.x) { const mx = (ax + bx) / 2; path = `M${ax},${ay}H${mx}V${by}H${bx}`; lx = mx; ly = Math.min(ay, by) - 6 }
				else { const yy = Math.max(a.y, b.y) + NH + 14; path = `M${a.x + a.w / 2},${a.y + NH}V${yy}H${b.x + b.w / 2}V${b.y + NH + 2}`; lx = (a.x + b.x + b.w) / 2; ly = yy - 4 }
			} else {
				const ax = a.x + a.w / 2, bx = b.x + b.w / 2
				if (b.y > a.y) { const my = (a.y + NH + b.y) / 2; path = `M${ax},${a.y + NH}V${my}H${bx}V${b.y - 2}`; lx = Math.max(ax, bx) + 6; ly = my - 4 }
				else { path = `M${a.x + a.w},${a.y + NH / 2}H${w - 2}V${b.y + NH / 2}H${b.x + b.w + 2}`; lx = w - 4; ly = (a.y + b.y) / 2 + NH / 2 }
			}
			const hl = e.highlight
			s += `<path d="${path}" fill="none" stroke="${hl ? 'var(--chart-1)' : 'var(--muted-foreground)'}" stroke-width="${hl ? 1.5 : 1}"${e.dashed ? ' stroke-dasharray="3 3"' : ''} marker-end="url(#dg-${hl ? 'h' : 'a'})"/>`
			if (e.label) labels += cite(e.k, `<text x="${lx}" y="${ly}" class="dg-e" text-anchor="${wide ? 'middle' : !wide && b.y <= a.y ? 'end' : 'start'}">${esc(e.label)}</text>`)
		}
		for (const n of d.nodes) s += box(pos[n.id].x, pos[n.id].y, pos[n.id].w, NH, n)
		return { svg: s + labels, height: height + (wide ? 24 + 14 * lanes : 4) }
	}

	function sequence(d, w) {
		const L = d.nodes.length, colW = w / L, NW = Math.min(150, colW - 8), NH = 44, row = 36, top = NH + 24
		const cx = Object.fromEntries(d.nodes.map((n, i) => [n.id, i * colW + colW / 2]))
		let s = marker
		d.nodes.forEach((n, i) => { const x = cx[n.id] - NW / 2; s += box(x, 0, NW, NH, n) + `<line x1="${cx[n.id]}" x2="${cx[n.id]}" y1="${NH}" y2="${top + d.edges.length * row}" stroke="var(--border)"/>` })
		d.edges.forEach((e, i) => {
			const y = top + i * row + row / 2, a = cx[e.from], b = cx[e.to], hl = e.highlight
			const stroke = hl ? 'var(--chart-1)' : 'var(--muted-foreground)'
			s += a === b
				? `<path d="M${a},${y - 6}h24v12h-22" fill="none" stroke="${stroke}" marker-end="url(#dg-${hl ? 'h' : 'a'})"/>`
				: `<line x1="${a}" x2="${b + (b > a ? -2 : 2)}" y1="${y}" y2="${y}" stroke="${stroke}" stroke-width="${hl ? 1.5 : 1}"${e.dashed ? ' stroke-dasharray="3 3"' : ''} marker-end="url(#dg-${hl ? 'h' : 'a'})"/>`
			const lx = a === b ? a + 30 : (a + b) / 2
			s += cite(e.k, `<text x="${lx}" y="${y - 5}" class="dg-e" text-anchor="${a === b ? 'start' : 'middle'}">${i + 1}. ${esc(e.label ?? '')}</text>`)
		})
		return { svg: s, height: top + d.edges.length * row + 4 }
	}

	document.querySelectorAll('figure.diagram').forEach((fig) => {
		const d = JSON.parse(fig.querySelector('script[type="application/json"]').textContent)
		const svg = document.createElementNS(NS, 'svg')
		svg.setAttribute('width', '100%')
		svg.setAttribute('role', 'img')
		svg.setAttribute('aria-label', d.title ?? '')
		fig.insertBefore(svg, fig.querySelector('figcaption'))
		const draw = () => {
			const w = svg.getBoundingClientRect().width
			if (!w) return
			const r = (d.kind === 'sequence' ? sequence : flow)(d, w)
			svg.setAttribute('height', r.height)
			svg.setAttribute('viewBox', `0 0 ${w} ${r.height}`)
			svg.innerHTML = r.svg
		}
		new ResizeObserver(draw).observe(svg)
		draw()
	})
}
