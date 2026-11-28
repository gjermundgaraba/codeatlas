// Minimal window.ui for views: icons, format, bars, download. Loaded by every atlas page and view.
{
	const paths = {
		'chevron-left': '<path d="m15 18-6-6 6-6"/>', 'chevron-right': '<path d="m9 18 6-6-6-6"/>',
		'chevron-down': '<path d="m6 9 6 6 6-6"/>', 'arrow-right': '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
		'external-link': '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
		check: '<path d="M20 6 9 17l-5-5"/>', x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
		file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
		search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
	}
	const svg = (n) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[n] || ''}</svg>`
	const fill = (root) => root.querySelectorAll('i[data-icon]:not([data-done])').forEach((i) => { i.innerHTML = svg(i.dataset.icon); i.dataset.done = '1' })
	const format = (v, o = {}) => {
		let n = o.percent ? v * 100 : v
		let s = o.compact && Math.abs(n) >= 1000 ? (Math.abs(n) >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : (n / 1e3).toFixed(1) + 'k') : (o.digits != null ? n.toFixed(o.digits) : String(Math.round(n * 100) / 100))
		return (o.prefix || '') + s.replace('-', '−') + (o.percent ? '%' : '') + (o.unit ? ' ' + o.unit : '')
	}
	const bars = (el, opt) => {
		const items = opt.sort === false ? opt.items : [...opt.items].sort((a, b) => (b.value ?? 0) - (a.value ?? 0))
		const max = opt.max ?? Math.max(...items.map((i) => i.value ?? 0), 1)
		const any = items.some((i) => i.highlight)
		el.innerHTML = `<div style="display:grid;grid-template-columns:minmax(0,max-content) minmax(0,1fr) max-content;gap:4px 10px;align-items:center;font-size:12px">${items.map((i) => {
			const c = i.muted || (any && !i.highlight) ? 'var(--chart-context)' : 'var(--chart-1)'
			return `<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;${opt.mono ? 'font-family:var(--font-mono);font-size:11px' : ''}" title="${i.label}">${i.label}</span><span style="height:8px;background:${c};width:${(100 * (i.value ?? 0)) / max}%;min-width:1px"></span><span class="ui-num ui-muted">${(opt.format || format)(i.value)}</span>`
		}).join('')}</div>`
		return { update: (o) => bars(el, { ...opt, ...o }) }
	}
	const download = (name, content, type = 'text/plain') => {
		const a = document.createElement('a'); a.href = URL.createObjectURL(content instanceof Blob ? content : new Blob([content], { type })); a.download = name; a.click()
	}
	window.ui = { icon: (n, s) => `<i data-icon="${n}" class="${s || ''}">${svg(n)}</i>`, format, bars, download, tween: (el, v, o) => { el.textContent = format(v, o) } }
	const start = () => { fill(document); new MutationObserver(() => fill(document)).observe(document.body, { childList: true, subtree: true }) }
	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start()
	// Theme: ?theme=light|dark, else system. Views in iframes inherit it from the parent page.
	const t = new URLSearchParams(location.search).get('theme') || (window.parent !== window && (() => { try { return window.parent.document.documentElement.dataset.theme } catch { return '' } })())
	if (t) document.documentElement.dataset.theme = t
	// Report height to a parent page so iframes fit their content.
	if (window.parent !== window) {
		const send = () => window.parent.postMessage({ atlasHeight: document.documentElement.scrollHeight, name: location.pathname }, '*')
		new ResizeObserver(send).observe(document.documentElement); addEventListener('load', send)
	}
}
