try { const t = localStorage.getItem("atlas-theme"); localStorage.setItem("mantine-color-scheme-value", t === "light" || t === "dark" ? t : "auto") } catch {}
