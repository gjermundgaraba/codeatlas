// Citation popovers (hover shows the cited lines, click pins), theme switch, iframe sizing, filters.
{
	const evEl = document.getElementById('ev')
	const EV = evEl ? JSON.parse(evEl.textContent) : {}
	window.atlasEV = EV // explore.js adds evidence for answers it computes in the page
	const pop = document.getElementById('pop')
	let pinned = null, timer = null
	const show = (a) => {
		const e = EV[a.dataset.k]; if (!e || !pop) return
		const rows = e.lines.map((t, i) => '<div' + (e.hl === e.start + i ? ' class="hl"' : '') + '><i>' + (e.start + i) + '</i>' + t + '</div>').join('')
		const more = e.cut ? '<div><i>…</i>' + e.cut + ' more lines</div>' : ''
		const used = (e.claims || []).slice(0, 3).map((c) => '<p>' + c + '</p>').join('')
		pop.innerHTML = '<header><b>' + e.path + (e.hl ? ':' + e.hl : '#L' + e.start + (e.end !== e.start ? '-L' + e.end : '')) + '</b><span>' + (e.sha ? 'sha ' + e.sha + ' · ' : '') + (e.gh && e.gh !== '#' ? '<a href="' + e.gh + '" target="_blank" rel="noopener">source</a>' : '') + '</span></header><pre class="src">' + rows + more + '</pre>' + (used ? '<footer>' + used + '</footer>' : '')
		const r = a.getBoundingClientRect()
		pop.style.display = 'block'
		const w = pop.offsetWidth, h = pop.offsetHeight
		pop.style.left = Math.max(12, Math.min(scrollX + r.left, scrollX + document.documentElement.clientWidth - w - 12)) + 'px'
		pop.style.top = (r.bottom + h + 8 > innerHeight && r.top > h + 8 ? scrollY + r.top - h - 6 : scrollY + r.bottom + 6) + 'px'
		document.querySelectorAll('a.cite.active').forEach((x) => x.classList.remove('active')); a.classList.add('active')
	}
	const hide = () => { if (pop) pop.style.display = 'none'; pinned = null; document.querySelectorAll('a.cite.active').forEach((x) => x.classList.remove('active')) }
	document.addEventListener('click', (ev) => {
		const a = ev.target.closest('a.cite')
		if (a && EV[a.dataset.k]) { ev.preventDefault(); if (pinned === a) return hide(); pinned = a; show(a); return }
		if (pop && !ev.target.closest('#pop')) hide()
	})
	document.addEventListener('pointerover', (ev) => {
		if (ev.pointerType && ev.pointerType !== 'mouse') return
		const a = ev.target.closest('a.cite'); if (!a || pinned) return
		clearTimeout(timer); timer = setTimeout(() => show(a), 150)
	})
	document.addEventListener('pointerout', (ev) => {
		const a = ev.target.closest('a.cite'); if (!a || pinned) return
		clearTimeout(timer); timer = setTimeout(() => { if (!pinned && pop && !pop.matches(':hover')) hide() }, 250)
	})
	pop?.addEventListener('mouseleave', () => { if (!pinned) hide() })
	document.addEventListener('keydown', (ev) => {
		if (ev.key === 'Escape') hide()
		if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches?.('a.cite')) { ev.preventDefault(); pinned = ev.target; show(ev.target) }
	})
	// Theme
	const KEY = 'atlas-theme'
	const apply = (t) => { if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme; document.querySelectorAll('.theme button').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.t || '') === (t || '')))) }
	const q = new URLSearchParams(location.search).get('theme')
	let saved = q || ''
	try { saved = q || localStorage.getItem(KEY) || '' } catch {}
	apply(saved)
	document.querySelectorAll('.theme button').forEach((b) => b.addEventListener('click', () => { apply(b.dataset.t); try { localStorage.setItem(KEY, b.dataset.t) } catch {}; document.querySelectorAll('iframe.view').forEach((f) => { try { f.contentDocument.documentElement.dataset.theme = b.dataset.t } catch {} }) }))
	document.querySelector('.menu-toggle')?.addEventListener('click', () => document.querySelector('nav.side').classList.toggle('open'))
	// Iframes report their height.
	addEventListener('message', (m) => { if (!m.data?.atlasHeight) return; document.querySelectorAll('iframe.view').forEach((f) => { if (f.contentWindow === m.source) f.style.height = m.data.atlasHeight + 'px' }) })
	// Badge toggle
	document.getElementById('toggle-badges')?.addEventListener('change', (e) => document.body.classList.toggle('badges-off', !e.target.checked))
	// Table filter
	document.querySelectorAll('[data-filter]').forEach((input) => {
		const table = document.getElementById(input.dataset.filter)
		input.addEventListener('input', () => { const v = input.value.toLowerCase(); table.querySelectorAll('tbody tr').forEach((tr) => { tr.style.display = tr.textContent.toLowerCase().includes(v) ? '' : 'none' }) })
	})
}
