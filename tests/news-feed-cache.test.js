const test = require('node:test');
const assert = require('node:assert/strict');
const { NEWS_CATEGORIES, buildNewsApiUrl, createNewsFeedLoader } = require('../news-feed-cache');

const fallback = [{ title: 'Sample story' }];
const successResponse = {
    ok: true,
    json: async () => ({ status: 'ok', articles: [{ title: 'Live story' }] })
};

test('custom sections use the NewsAPI search endpoint with targeted queries', () => {
    for (const category of ['global-markets', 'economics', 'analysis']) {
        const url = buildNewsApiUrl(category, 'test-key');
        assert.equal(url.pathname, '/v2/everything');
        assert.equal(url.searchParams.get('pageSize'), '50');
        assert.equal(url.searchParams.get('language'), 'en');
        assert.ok(url.searchParams.get('q'));
    }
    assert.match(NEWS_CATEGORIES['global-markets'].query, /global markets/i);
    assert.match(NEWS_CATEGORIES['global-markets'].query, /stock market/i);
    assert.match(NEWS_CATEGORIES.economics.query, /inflation/i);
    assert.match(NEWS_CATEGORIES.analysis.query, /editorial/i);
});

test('existing Others categories continue using top headlines', () => {
    for (const category of ['business', 'technology', 'science', 'health']) {
        const url = buildNewsApiUrl(category, 'test-key');
        assert.equal(url.pathname, '/v2/top-headlines');
        assert.equal(url.searchParams.get('country'), 'us');
        assert.equal(url.searchParams.get('category'), category);
    }
});

test('successful news feeds are cached for 30 minutes', async () => {
    let clock = 1000;
    let calls = 0;
    const load = createNewsFeedLoader({
        now: () => clock,
        fetchImpl: async () => { calls += 1; return successResponse; }
    });

    const first = await load('economics', 'key', fallback);
    const cached = await load('economics', 'key', fallback);
    assert.deepEqual(first, cached);
    assert.equal(calls, 1);

    clock += 30 * 60 * 1000 + 1;
    await load('economics', 'key', fallback);
    assert.equal(calls, 2);
});

test('simultaneous requests for the same feed share one upstream request', async () => {
    let calls = 0;
    let resolveFetch;
    const load = createNewsFeedLoader({
        fetchImpl: () => {
            calls += 1;
            return new Promise(resolve => { resolveFetch = resolve; });
        }
    });

    const first = load('analysis', 'key', fallback);
    const second = load('analysis', 'key', fallback);
    assert.equal(calls, 1);
    resolveFetch(successResponse);
    assert.deepEqual(await first, await second);
});

test('failed and exhausted-quota responses use fallback data and back off for an hour', async () => {
    let clock = 1000;
    let calls = 0;
    const load = createNewsFeedLoader({
        now: () => clock,
        fetchImpl: async () => {
            calls += 1;
            return { ok: false, json: async () => ({ status: 'error', code: 'maximumResultsReached' }) };
        }
    });

    assert.deepEqual(await load('global-markets', 'key', fallback), {
        status: 'ok', feedStatus: 'fallback', articles: fallback
    });
    await load('global-markets', 'key', fallback);
    assert.equal(calls, 1);

    clock += 60 * 60 * 1000 + 1;
    await load('global-markets', 'key', fallback);
    assert.equal(calls, 2);
});

test('live headlines already cached in another section are removed', async () => {
    const load = createNewsFeedLoader({
        fetchImpl: async url => ({
            ok: true,
            json: async () => ({
                status: 'ok',
                articles: [
                    { title: 'Shared headline', url: 'https://news.example/story?utm_source=feed' },
                    { title: url.searchParams.get('q').includes('inflation') ? 'Economics headline' : 'Global business headline', url: `https://news.example/${url.searchParams.get('q').includes('inflation') ? 'economics' : 'business'}` }
                ]
            })
        })
    });

    const globalMarkets = await load('global-markets', 'key', fallback);
    const economics = await load('economics', 'key', fallback);
    assert.deepEqual(globalMarkets.articles.map(article => article.title), ['Shared headline', 'Global business headline']);
    assert.deepEqual(economics.articles.map(article => article.title), ['Economics headline']);
});

test('a section with only cached duplicates reports no unique headlines', async () => {
    const load = createNewsFeedLoader({
        fetchImpl: async () => ({ ok: true, json: async () => ({ status: 'ok', articles: [{ title: 'Same story', url: 'https://news.example/story' }] }) })
    });

    await load('business', 'key', fallback);
    const result = await load('global-markets', 'key', fallback);
    assert.equal(result.feedStatus, 'no-unique-headlines');
    assert.deepEqual(result.articles, []);
});

test('unsupported categories are rejected', async () => {
    assert.throws(() => buildNewsApiUrl('saved', 'key'), TypeError);
    const load = createNewsFeedLoader({ fetchImpl: async () => successResponse });
    await assert.rejects(() => load('saved', 'key', fallback), TypeError);
});
