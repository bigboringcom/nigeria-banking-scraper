import { PlaywrightCrawler, log } from 'crawlee';
import { Actor } from 'apify';

await Actor.init();

const input = await Actor.getInput() || {};
const maxItems = input.maxItems || 500;
const maxRunTimeMinutes = input.maxRunTimeMinutes || 5;

const START_URLS = [
    'https://naijadirectory.org/listing-category/banking-and-finance/',
    'https://naijadirectory.org/region/lagos/',
    'https://naijadirectory.org/region/abuja/',
    'https://naijadirectory.org/region/rivers/',
    'https://naijadirectory.org/region/kano/',
];

const NOISE = ['login', 'register', 'contact', 'about', 'subscribe', 'newsletter', 'privacy', 'disclaimer', 'articles', 'blog', 'how it works', 'get listed', 'apply now', 'browse more', 'all articles', 'charity', 'read more'];
let totalItems = 0;

const proxyConfiguration = await Actor.createProxyConfiguration({ useApifyProxy: true });

const crawler = new PlaywrightCrawler({
    proxyConfiguration,
    maxRequestRetries: 2,
    maxConcurrency: 2,
    navigationTimeoutSecs: 45,
    requestHandlerTimeoutSecs: 60,
    headless: true,

    async requestHandler({ page, request }) {
        if (totalItems >= maxItems) return;

        await page.waitForLoadState('domcontentloaded', { timeout: 30000 }).catch(() => {});
        await page.waitForTimeout(4000);

        const isDetailPage = request.userData.type === 'detail' || request.url.match(/\/listing\/[a-z0-9-]+\/?$/);

        if (isDetailPage) {
            log.info(`Detail: ${request.url}`);

            const data = await page.evaluate((noise) => {
                let name = '';
                document.querySelectorAll('h1, h2, h3').forEach(el => {
                    const t = el.textContent.trim();
                    if (t.length >= 4 && t.length <= 120 && !noise.some(n => t.toLowerCase().includes(n))) {
                        if (!name) name = t;
                    }
                });
                if (!name) name = document.title.replace(/\s*[-|–].*$/, '').trim();

                let phone = '';
                document.querySelectorAll('a[href^="tel:"]').forEach(el => {
                    const p = el.getAttribute('href').replace('tel:', '').trim();
                    if (p.replace(/\D/g, '').length >= 8 && !phone) phone = p;
                });

                let email = '';
                document.querySelectorAll('a[href^="mailto:"]').forEach(el => {
                    if (!email) email = el.getAttribute('href').replace('mailto:', '').trim();
                });

                let website = '';
                document.querySelectorAll('a[href^="http"]').forEach(el => {
                    const href = el.getAttribute('href');
                    if (href && !href.includes('naijadirectory.org') && !href.includes('facebook') && !href.includes('google') && !href.includes('twitter') && !href.includes('instagram') && !href.includes('wa.me') && !href.includes('youtube') && !website) {
                        website = href;
                    }
                });

                let region = '';
                document.querySelectorAll('a[href*="/region/"]').forEach(el => { if (!region) region = el.textContent.trim(); });

                let category = '';
                document.querySelectorAll('a[href*="/listing-category/"]').forEach(el => {
                    const t = el.textContent.trim();
                    if (t.length > 2 && t.length < 50 && !category) category = t;
                });

                return { name, phone, email, website, region, category };
            }, NOISE);

            if (!data.name || data.name.length < 3) return;

            await Actor.pushData({
                name: data.name,
                phone: data.phone || 'Not Found',
                email: data.email || 'Not Found',
                website: data.website || 'Not Found',
                region: data.region || 'Not Found',
                category: data.category || 'Banking & Finance',
                sourceUrl: request.url,
            });
            totalItems++;
            log.info(`✅ ${data.name} | ${data.phone || 'no phone'} | ${data.region}`);
            return;
        }

        // LISTING PAGE — find and enqueue detail links
        log.info(`Listing: ${request.url}`);

        const detailLinks = await page.evaluate((noise) => {
            const links = [];
            document.querySelectorAll('a[href*="/listing/"]').forEach(a => {
                const href = a.getAttribute('href');
                const text = a.textContent.trim().replace(/\s+/g, ' ');
                if (!href.match(/\/listing\/[a-z0-9-]+\/?$/)) return;
                if (text.length < 4 || text.length > 120) return;
                if (noise.some(n => text.toLowerCase().includes(n))) return;
                links.push({ url: href.startsWith('http') ? href : `https://naijadirectory.org${href}`, name: text });
            });
            return [...new Map(links.map(l => [l.url, l])).values()].slice(0, 30);
        }, NOISE);

        for (const link of detailLinks) {
            if (totalItems >= maxItems) break;
            await crawler.addRequests([{ url: link.url, userData: { type: 'detail', name: link.name } }]);
        }

        log.info(`Enqueued ${detailLinks.length} detail pages from ${request.url}`);

        // Enqueue category/region pagination
        if (totalItems < maxItems) {
            const moreLinks = await page.evaluate(() => {
                const links = [];
                document.querySelectorAll('a[href*="/listing-category/"], a[href*="/region/"]').forEach(a => {
                    const href = a.getAttribute('href');
                    if (href && href.startsWith('http')) links.push(href);
                });
                return [...new Set(links)].slice(0, 10);
            });
            for (const url of moreLinks) await crawler.addRequests([{ url }]);
        }
    },
});

setTimeout(() => { log.warning(`Max run time ${maxRunTimeMinutes}m reached.`); crawler.teardown(); }, maxRunTimeMinutes * 60 * 1000);
log.info('Starting Nigeria Banking Scraper...');
await crawler.run(START_URLS);
log.info(`🎉 Done. Total: ${totalItems}`);
await Actor.exit();
