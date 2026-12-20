const CACHE_TTL_MS = 30 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 8500;
const cache = new Map();

const REPLICA_WORDS = [
  "replica", "fake", "counterfeit", "copy", "rep ", "1:1", "ua ",
  "реплика", "подделка", "копия", "паль"
];

function isReplicaOrJunk(text = "") {
  const lower = String(text).toLowerCase();
  return REPLICA_WORDS.some((w) => lower.includes(w));
}

function parsePrice(raw) {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
  if (!raw) return null;
  const cleaned = String(raw).replace(/[^\d.,]/g, "").replace(",", ".");
  const num = Number(cleaned);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : null;
}

function normalizeCandidate(raw, index) {
  const title = String(raw?.title || raw?.name || "").trim();
  const url = String(raw?.url || raw?.link || "").trim();
  const image = String(raw?.image || raw?.thumbnail || raw?.img || "").trim();
  if (!title || !url || !image) return null;
  if (isReplicaOrJunk(`${title} ${raw?.snippet || ""}`)) return null;

  const brand = String(raw?.brand || raw?.source || "Catalog").trim();
  const price = parsePrice(raw?.price ?? raw?.priceText);
  const currency = String(raw?.currency || "RUB").toUpperCase();

  return {
    id: String(raw?.id || `item-${index}`),
    title,
    brand,
    price,
    currency,
    priceText: price ? `${price.toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ")} ₽` : "Цена по запросу",
    image,
    url,
    source: String(raw?.source || brand || "Marketplace").trim()
  };
}

function splitExactAndSimilar(items, query) {
  const tokens = query
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);

  const exact = [];
  const similar = [];

  for (const item of items) {
    const hay = `${item.brand} ${item.title}`.toLowerCase();
    const matchedCount = tokens.filter((t) => hay.includes(t)).length;
    if (tokens.length > 0 && matchedCount === tokens.length) {
      exact.push(item);
    } else if (matchedCount > 0 || tokens.length === 0) {
      similar.push(item);
    }
  }

  exact.sort((a, b) => (a.price ?? Number.MAX_SAFE_INTEGER) - (b.price ?? Number.MAX_SAFE_INTEGER));
  return { exact, similar };
}

export async function handler(event) {
  const q = (event.queryStringParameters?.q || "").trim().slice(0, 120);
  const scope = (event.queryStringParameters?.scope || "ALL").trim().slice(0, 40);

  if (!q) {
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=60" },
      body: JSON.stringify({
        ok: true,
        query: "",
        exact: [],
        similar: [],
        items: [],
        empty_reason: "empty_query",
        degraded: false
      })
    };
  }

  const cacheKey = `${scope.toLowerCase()}::${q.toLowerCase()}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" },
      body: JSON.stringify(cached.payload)
    };
  }

  const apiUrl = process.env.SEARCH_API_URL;
  const apiKey = process.env.SEARCH_API_KEY;

  if (!apiUrl || !apiKey) {
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      body: JSON.stringify({
        ok: false,
        query: q,
        exact: [],
        similar: [],
        items: [],
        empty_reason: "missing_search_api_config",
        degraded: true
      })
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  try {
    const endpoint = new URL(apiUrl);
    endpoint.searchParams.set("q", q);
    endpoint.searchParams.set("scope", scope);

    const resp = await fetch(endpoint.toString(), {
      method: "GET",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "X-API-Key": apiKey,
        Accept: "application/json"
      }
    });

    if (!resp.ok) {
      throw new Error(`Upstream HTTP ${resp.status}`);
    }

    const rawData = await resp.json();
    const rawList = Array.isArray(rawData?.items)
      ? rawData.items
      : Array.isArray(rawData?.results)
        ? rawData.results
        : [];

    const normalized = rawList.map(normalizeCandidate).filter(Boolean);
    const { exact, similar } = splitExactAndSimilar(normalized, q);

    const payload = {
      ok: true,
      query: q,
      exact,
      similar,
      items: exact.length ? exact : similar,
      empty_reason: exact.length || similar.length ? null : "no_clean_matches",
      degraded: false
    };

    cache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, payload });

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" },
      body: JSON.stringify(payload)
    };
  } catch (err) {
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      body: JSON.stringify({
        ok: false,
        query: q,
        exact: [],
        similar: [],
        items: [],
        empty_reason: err?.name === "AbortError" ? "upstream_timeout" : "upstream_error",
        degraded: true
      })
    };
  } finally {
    clearTimeout(timer);
  }
}
