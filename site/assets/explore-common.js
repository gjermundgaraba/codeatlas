// Shared by explore.js and matrix.js: loads the facts the build ships, and turns answer evidence into
// citation chips whose popovers (site.js) show the analysed source, fetched lazily per file.
import { buildIndex, esc, unpackFacts } from './query-core.mjs'

export async function loadAtlas() {
	const res = await fetch('data/explore.json')
	if (!res.ok) throw new Error('data/explore.json: HTTP ' + res.status)
	const data = await res.json()
	const ix = buildIndex(unpackFacts(data))
	const base = (data.repoUrl || '').replace(/\.git$/, '').replace(/\/$/, '')
	const gh = (p, a, b) => (base ? `${base}/blob/${data.head}/${p}${a ? `#L${a}${b && b !== a ? `-L${b}` : ''}` : ''}` : '#')
	return { data, ix, gh }
}

// A chip for one piece of evidence. A reference shows a few lines around its line; a declaration its head.
export const citer = (atlas) => (ev, label) => {
	const loc = atlas.ix.files[ev.file]?.loc ?? ev.line + 5
	const [s, t] = ev.decl ? [ev.line, Math.min(ev.end ?? ev.line, ev.line + 40, loc)] : [Math.max(1, ev.line - 3), Math.min(loc, ev.line + 5)]
	const k = `q:${ev.file}:${s}-${t}${ev.decl ? '' : ':' + ev.line}`
	const name = label ?? `${ev.file.slice(ev.file.lastIndexOf('/') + 1)}:${ev.line}`
	return `<a class="cite" tabindex="0" href="${esc(atlas.gh(ev.file, ev.line, ev.decl ? t : ev.line))}" data-k="${esc(k)}" data-f="${esc(ev.file)}" data-s="${s}" data-t="${t}"${ev.decl ? '' : ` data-h="${ev.line}"`}>${esc(name)}</a>`
}

const sources = new Map()
const source = (f) => {
	if (!sources.has(f)) sources.set(f, fetch('data/src/' + f.split('/').map(encodeURIComponent).join('/') + '.txt').then((r) => (r.ok ? r.text() : null)).catch(() => null))
	return sources.get(f)
}

// Fills site.js's evidence table for every chip under root, so hovering one shows the code.
export async function fillEvidence(root, atlas) {
	const EV = window.atlasEV || (window.atlasEV = {})
	await Promise.all([...root.querySelectorAll('a.cite[data-f]')].map(async (a) => {
		const k = a.dataset.k
		if (EV[k]) return
		const text = await source(a.dataset.f)
		if (text == null) return
		const s = +a.dataset.s, t = +a.dataset.t
		const lines = text.split('\n').slice(s - 1, t).map(esc)
		EV[k] = { path: a.dataset.f, start: s, end: s + lines.length - 1, lines, cut: 0, gh: a.href, claims: [], sha: '', hl: a.dataset.h ? +a.dataset.h : undefined }
	}))
}

export const params = () => Object.fromEntries(new URLSearchParams(location.search))
