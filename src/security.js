const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g;

/**
 * Safely decodes and truncates a custom seed from a URL path segment.
 * @param {string} rawPath
 * @returns {string}
 */
export function sanitizeSeed(rawPath) {
    if (typeof rawPath !== "string") return "";
    let decoded = rawPath;
    try {
        decoded = decodeURIComponent(rawPath);
    } catch {
        decoded = rawPath;
    }

    return decoded
        .replace(/[\\/]/g, "")
        .replace(CONTROL_CHARS_RE, "")
        .substring(0, 10);
}

/**
 * Validates that a URL uses HTTPS (and optionally matches an allowed host list).
 * Blocks javascript:, data:, http:, and malformed URLs.
 * @param {string} rawUrl
 * @param {string[]|null} allowedHosts
 * @returns {string}
 */
export function safeHttpsUrl(rawUrl, allowedHosts = null) {
    if (typeof rawUrl !== "string") return "";
    const trimmed = rawUrl.trim();
    if (!trimmed) return "";

    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "https:") return "";

        if (Array.isArray(allowedHosts) && allowedHosts.length > 0) {
            const host = parsed.hostname.toLowerCase();
            const allowed = allowedHosts.some((entry) => {
                const candidate = entry.toLowerCase();
                return host === candidate || host.endsWith(`.${candidate}`);
            });
            if (!allowed) return "";
        }

        return parsed.href;
    } catch {
        return "";
    }
}

/**
 * Validates and escapes a URL for safe use inside CSS url('...').
 * Allows HTTPS URLs or relative Images/ paths without traversal.
 * @param {string} rawUrl
 * @returns {string}
 */
export function escapeCssUrl(rawUrl) {
    if (typeof rawUrl !== "string") return "";
    const trimmed = rawUrl.trim();
    if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return "";

    let validated = "";
    if (/^\/?Images\/[A-Za-z0-9_./-]+$/.test(trimmed) && !trimmed.includes("..")) {
        validated = trimmed;
    } else if (trimmed.startsWith("/.netlify/functions/pexels?")) {
        try {
            const parsedProxy = new URL(trimmed, "https://temps.local");
            const keys = Array.from(parsedProxy.searchParams.keys());
            const target = parsedProxy.searchParams.get("image");
            if (
                parsedProxy.pathname === "/.netlify/functions/pexels" &&
                keys.length === 1 &&
                keys[0] === "image" &&
                !parsedProxy.hash &&
                target
            ) {
                const safeTarget = safeHttpsUrl(target, ["upload.wikimedia.org", "thumb.wikimedia.org"]);
                if (safeTarget) {
                    validated = `/.netlify/functions/pexels?image=${encodeURIComponent(safeTarget)}`;
                }
            }
        } catch {
            validated = "";
        }
    } else {
        validated = safeHttpsUrl(trimmed);
    }

    if (!validated) return "";
    return validated.replace(/[\\'"()]/g, "\\$&");
}
