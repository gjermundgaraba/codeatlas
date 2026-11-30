{
	const t = (() => { try { return window.parent.document.documentElement.dataset.theme } catch { return '' } })()
	if (t) document.documentElement.dataset.theme = t
	const send = () => window.parent.postMessage({ atlasHeight: document.documentElement.scrollHeight, name: location.pathname }, '*')
	new ResizeObserver(send).observe(document.documentElement); addEventListener('load', send)
}
