const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g;

export function escapeHtml(str) {
    return String(str)
        .replace(CONTROL_CHARS_RE, "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

export function isBlockedPath(pathname) {
    if (typeof pathname !== "string") return true;

    const candidates = [pathname];
    try {
        const decoded = decodeURIComponent(pathname);
        if (decoded !== pathname) {
            candidates.push(decoded);
        }
    } catch {
        // Malformed URI encoding is handled safely during seed extraction; check raw path below.
    }

    for (const candidate of candidates) {
        const normalized = candidate.replace(/\\/g, "/");
        if (normalized.includes("..")) return true;
        if (/^\/\.(?!netlify(\/|$))/i.test(normalized)) return true;
        if (/^\/(netlify|node_modules|tests)(\/|$)/i.test(normalized)) return true;
        if (/^\/(package(-lock)?\.json|deno\.lock|netlify\.toml|filterCities\.js|worldcities\.json)$/i.test(normalized)) {
            return true;
        }
    }

    return false;
}

export default async (request, context) => {
    const url = new URL(request.url);

    if (isBlockedPath(url.pathname)) {
        return new Response("Not Found", {
            status: 404,
            headers: {
                "Content-Type": "text/plain; charset=utf-8",
                "X-Content-Type-Options": "nosniff"
            }
        });
    }

    let rawSeed = "";
    try {
        rawSeed = decodeURIComponent(url.pathname.replace(/^\/+/g, ""));
    } catch {
        rawSeed = "";
    }

    const seed = rawSeed
        .replace(/[\\/]/g, "")
        .replace(CONTROL_CHARS_RE, "")
        .substring(0, 10);

    const titleText = !seed || seed === "index.html" ? "Play temps!" : `${seed} 🎲`;
    const safeTitle = escapeHtml(titleText);

    const response = await context.next();
    const contentType = response.headers.get("content-type");

    if (contentType && contentType.includes("text/html")) {
        const html = (await response.text()).replace(/TEMPS_DYNAMIC_TITLE/g, safeTitle);
        const headers = new Headers(response.headers);
        headers.delete("content-length");
        return new Response(html, {
            status: response.status,
            statusText: response.statusText,
            headers
        });
    }

    return response;
};
