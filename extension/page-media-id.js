(function (root) {
  const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";

  function yldPageMediaId(href) {
    let url;
    try { url = new URL(String(href || "")); } catch { return ""; }
    const host = url.hostname;
    if ((host === "youtube.com" || host === "www.youtube.com") && url.pathname === "/watch") {
      const id = url.searchParams.get("v") || "";
      if (/^[A-Za-z0-9_-]{11}$/.test(id)) return id;
    }
    const input = `${url.origin}${url.pathname}${url.search}`;
    if (!input || url.protocol === "about:") return "";
    let h1 = 0x811c9dc5;
    let h2 = 0x811c9dc5 ^ 0x9e3779b9;
    for (let i = 0; i < input.length; i += 1) {
      const code = input.charCodeAt(i);
      h1 = Math.imul(h1 ^ code, 0x01000193);
      h2 = Math.imul(h2 ^ (code + i), 0x01000193);
    }
    let out = "";
    let x = h1 >>> 0;
    let y = h2 >>> 0;
    for (let i = 0; i < 6; i += 1) {
      out += ALPHABET[x & 63];
      x >>>= 6;
    }
    for (let i = 0; i < 5; i += 1) {
      out += ALPHABET[y & 63];
      y >>>= 6;
    }
    return out;
  }

  root.yldPageMediaId = yldPageMediaId;
})(typeof globalThis !== "undefined" ? globalThis : this);
