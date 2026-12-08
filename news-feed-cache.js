const NEWS_CATEGORIES = Object.freeze({
    'global-markets': {
        endpoint: 'everything',
        query: '"global markets" OR "stock market" OR "equity markets" OR "bond markets" OR "foreign exchange" OR commodities'
    },
    economics: {
        endpoint: 'everything',
        query: 'economy OR inflation OR "interest rates" OR "central bank" OR unemployment OR GDP'
    },
    analysis: {
        endpoint: 'everything',
        query: '"market analysis" OR "economic analysis" OR "business analysis" OR editorial OR commentary'
    },
    business: { endpoint: 'top-headlines', category: 'business' },
    technology: { endpoint: 'top-headlines', category: 'technology' },
    science: { endpoint: 'top-headlines', category: 'science' },
    health: { endpoint: 'top-headlines', category: 'health' }
});

const SUCCESS_CACHE_TTL_MS = 30 * 60 * 1000;
const FAILURE_CACHE_TTL_MS = 60 * 60 * 1000;

function getArticleIdentityKeys(article) {
    const keys = [];
    const title = String(article?.title || '')
        .normalize('NFKD')
        .toLocaleLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
    if (title) keys.push(`title:${title}`);

    if (article?.url && article.url !== '#') {
        try {
            const url = new URL(article.url);
            url.hash = '';
            for (const key of [...url.searchParams.keys()]) {
                if (/^(utm_|fbclid$|gclid$|ref$)/i.test(key)) url.searchParams.delete(key);
            }
            keys.push(`url:${url.href}`);
        } catch (error) {
            // Keep title matching when a provider returns a malformed URL.
        }
    }
    return keys;
}

function buildNewsApiUrl(category, apiKey) {
    const config = NEWS_CATEGORIES[category];
    if (!config) throw new TypeError('Unsupported news category');

    const url = new URL(`https://newsapi.org/v2/${config.endpoint}`);
    url.searchParams.set('apiKey', apiKey);
    url.searchParams.set('pageSize', '50');

    if (config.endpoint === 'top-headlines') {
        url.searchParams.set('country', 'us');
        url.searchParams.set('category', config.category);
    } else {
        url.searchParams.set('q', config.query);
        url.searchParams.set('language', 'en');
        url.searchParams.set('searchIn', 'title,description');
        url.searchParams.set('sortBy', 'publishedAt');
    }
    return url;
}

function createNewsFeedLoader({ fetchImpl = globalThis.fetch, now = Date.now } = {}) {
    const cache = new Map();
    const inFlight = new Map();

    function removeCachedDuplicates(category, articles) {
        const knownStories = new Set();
        for (const [cachedCategory, entry] of cache) {
            if (cachedCategory === category || entry.expiresAt <= now() || entry.payload.feedStatus === 'fallback') continue;
            for (const article of entry.payload.articles) {
                for (const key of getArticleIdentityKeys(article)) knownStories.add(key);
            }
        }

        return articles.filter(article => {
            const keys = getArticleIdentityKeys(article);
            if (keys.some(key => knownStories.has(key))) return false;
            for (const key of keys) knownStories.add(key);
            return true;
        });
    }

    return async function loadNewsFeed(category, apiKey, fallbackArticles) {
        if (!NEWS_CATEGORIES[category]) throw new TypeError('Unsupported news category');

        const cached = cache.get(category);
        if (cached && cached.expiresAt > now()) return cached.payload;
        if (inFlight.has(category)) return inFlight.get(category);

        const fallback = { status: 'ok', feedStatus: 'fallback', articles: fallbackArticles };
        const request = (async () => {
            let payload = fallback;
            let ttl = FAILURE_CACHE_TTL_MS;
            try {
                if (apiKey) {
                    const response = await fetchImpl(buildNewsApiUrl(category, apiKey));
                    const data = await response.json();
                    if (response.ok && data.status === 'ok' && Array.isArray(data.articles) && data.articles.length > 0) {
                        const articles = removeCachedDuplicates(category, data.articles);
                        payload = articles.length > 0
                            ? { ...data, articles }
                            : { status: 'ok', feedStatus: 'no-unique-headlines', articles: [] };
                        ttl = SUCCESS_CACHE_TTL_MS;
                    }
                }
            } catch (error) {
                // Keep serving the existing sample feed and briefly cache failures
                // to avoid repeating exhausted-quota or transient requests.
            }
            cache.set(category, { payload, expiresAt: now() + ttl });
            inFlight.delete(category);
            return payload;
        })();
        inFlight.set(category, request);
        return request;
    };
}

module.exports = { NEWS_CATEGORIES, buildNewsApiUrl, createNewsFeedLoader };
