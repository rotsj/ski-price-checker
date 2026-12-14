import {
  clearSessionCookie,
  createSessionCookie,
  timingSafeEqual,
  verifySessionCookie,
} from './auth';
import { sendNtfyNotification } from './ntfy';
import type {
  Env,
  OfferInput,
  ProductRow,
  ProductSummaryItem,
  ScraperResultPayload,
} from './types';
import { renderDashboardHtml, renderLoginHtml } from './ui';

function json(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function isHttpsRequest(request: Request): boolean {
  const url = new URL(request.url);
  return url.protocol === 'https:';
}

function verifyScraperAuth(request: Request, env: Env): boolean {
  if (!env.SCRAPER_API_SECRET) return false;
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return false;
  const token = auth.slice(7).trim();
  return timingSafeEqual(token, env.SCRAPER_API_SECRET);
}

function parseSizes(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((s) => String(s).trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();
    const isHttps = isHttpsRequest(request);

    // Health check
    if (method === 'GET' && path === '/api/health') {
      return json({ ok: true, timestamp: new Date().toISOString() });
    }

    // Scraper endpoints (Bearer token auth)
    if (path.startsWith('/api/scraper/')) {
      if (!verifyScraperAuth(request, env)) {
        return json({ error: 'Unauthorized scraper request' }, 401);
      }

      if (method === 'GET' && path === '/api/scraper/watchlist') {
        const { results } = await env.DB.prepare(
          'SELECT id, name, brand, model_keywords, sizes_json, negative_keywords, target_price_sek FROM products WHERE active = 1 ORDER BY id ASC'
        ).all<ProductRow>();

        const products = results.map((row) => ({
          id: row.id,
          name: row.name,
          brand: row.brand,
          modelKeywords: row.model_keywords,
          sizes: JSON.parse(row.sizes_json) as string[],
          negativeKeywords: row.negative_keywords,
          targetPriceSek: row.target_price_sek,
        }));

        return json({ products });
      }

      if (method === 'POST' && path === '/api/scraper/results') {
        const payload = (await request.json()) as ScraperResultPayload;
        const triggerSource = payload.triggerSource === 'manual' ? 'manual' : 'cron';
        const status = payload.status === 'failed' ? 'failed' : 'completed';

        let runId = payload.runId;
        if (!runId) {
          const insertRun = await env.DB.prepare(
            `INSERT INTO scrape_runs (trigger_source, status, started_at) VALUES (?, 'running', datetime('now'))`
          )
            .bind(triggerSource)
            .run();
          runId = Number(insertRun.meta.last_row_id);
        }

        const activeProductsRes = await env.DB.prepare(
          'SELECT id, name, brand, target_price_sek FROM products WHERE active = 1 ORDER BY id ASC'
        ).all<Pick<ProductRow, 'id' | 'name' | 'brand' | 'target_price_sek'>>();

        const offersByProduct = new Map<number, OfferInput[]>();
        for (const offer of payload.offers || []) {
          const list = offersByProduct.get(offer.productId) || [];
          list.push(offer);
          offersByProduct.set(offer.productId, list);
        }

        const summaryItems: ProductSummaryItem[] = [];

        if (status === 'completed') {
          const statements: D1PreparedStatement[] = [];

          for (const prod of activeProductsRes.results) {
            const prodOffers = (offersByProduct.get(prod.id) || []).filter(
              (o) => o.inStock && Number.isFinite(o.totalSek) && o.totalSek > 0
            );
            prodOffers.sort((a, b) => a.totalSek - b.totalSek);

            for (const o of prodOffers.slice(0, 15)) {
              statements.push(
                env.DB.prepare(
                  `INSERT INTO offers (run_id, product_id, store_name, store_country, source, product_title, matched_size, price_original, currency, shipping_sek, total_sek, in_stock, url)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
                ).bind(
                  runId,
                  prod.id,
                  o.storeName,
                  o.storeCountry || 'SE',
                  o.source || 'direct_store',
                  o.productTitle,
                  o.matchedSize,
                  o.priceOriginal,
                  o.currency || 'SEK',
                  o.shippingSek || 0,
                  o.totalSek,
                  o.url
                )
              );
            }

            // Look up previous best price before inserting the new one
            const prevRow = await env.DB.prepare(
              `SELECT best_total_sek FROM price_history WHERE product_id = ? ORDER BY recorded_at DESC, id DESC LIMIT 1`
            )
              .bind(prod.id)
              .first<{ best_total_sek: number }>();

            const best = prodOffers[0] || null;
            if (best) {
              statements.push(
                env.DB.prepare(
                  `INSERT INTO price_history (product_id, run_id, best_total_sek, best_store, best_url, matched_size)
                   VALUES (?, ?, ?, ?, ?, ?)`
                ).bind(prod.id, runId, best.totalSek, best.storeName, best.url, best.matchedSize)
              );
            }

            summaryItems.push({
              productName: prod.name,
              brand: prod.brand,
              bestTotalSek: best ? best.totalSek : null,
              previousBestSek: prevRow ? prevRow.best_total_sek : null,
              targetPriceSek: prod.target_price_sek,
              bestStore: best ? best.storeName : null,
              matchedSize: best ? best.matchedSize : null,
              bestUrl: best ? best.url : null,
            });
          }

          if (statements.length > 0) {
            await env.DB.batch(statements);
          }
        }

        const summaryLines = summaryItems.map((item) =>
          item.bestTotalSek !== null
            ? `${item.brand} ${item.productName} (${item.matchedSize}): ${Math.round(item.bestTotalSek)} SEK @ ${item.bestStore}`
            : `${item.brand} ${item.productName}: No match`
        );

        await env.DB.prepare(
          `UPDATE scrape_runs SET status = ?, finished_at = datetime('now'), summary_text = ?, error_message = ? WHERE id = ?`
        )
          .bind(
            status,
            summaryLines.join(' | '),
            payload.errorMessage || null,
            runId
          )
          .run();

        const ntfy = await sendNtfyNotification(
          env,
          summaryItems,
          triggerSource,
          status,
          payload.errorMessage
        );

        return json({ ok: true, runId, recordedProducts: summaryItems.length, ntfy });
      }

      return json({ error: 'Not found' }, 404);
    }

    // Auth endpoints
    if (method === 'POST' && path === '/api/login') {
      const body = (await request.json().catch(() => ({}))) as { passphrase?: string };
      if (!env.APP_PASSPHRASE || !env.SESSION_SECRET) {
        return json({ error: 'Server auth secrets are not configured' }, 500);
      }
      if (!body.passphrase || !timingSafeEqual(body.passphrase, env.APP_PASSPHRASE)) {
        return json({ error: 'Invalid passphrase' }, 401);
      }
      const cookie = await createSessionCookie(env.SESSION_SECRET, isHttps);
      return json({ ok: true }, 200, { 'Set-Cookie': cookie });
    }

    if (method === 'POST' && path === '/api/logout') {
      return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie(isHttps) });
    }

    const isAuthed = env.SESSION_SECRET
      ? await verifySessionCookie(request, env.SESSION_SECRET)
      : false;

    // Web UI
    if (method === 'GET' && path === '/') {
      const title = env.APP_TITLE || 'Ski Gear Price Tracker';
      return html(isAuthed ? renderDashboardHtml(title) : renderLoginHtml(title));
    }

    // Protected Dashboard API
    if (path.startsWith('/api/')) {
      if (!isAuthed) {
        return json({ error: 'Unauthorized' }, 401);
      }

      if (method === 'GET' && path === '/api/products') {
        const productsRes = await env.DB.prepare(
          `SELECT * FROM products ORDER BY active DESC, id DESC`
        ).all<ProductRow>();

        const latestOffersRes = await env.DB.prepare(
          `SELECT o.*
           FROM offers o
           INNER JOIN (
             SELECT product_id, MAX(run_id) AS max_run_id
             FROM offers
             GROUP BY product_id
           ) latest ON o.product_id = latest.product_id AND o.run_id = latest.max_run_id
           ORDER BY o.total_sek ASC`
        ).all();

        const historyRes = await env.DB.prepare(
          `SELECT product_id, best_total_sek, recorded_at
           FROM price_history
           ORDER BY recorded_at DESC, id DESC
           LIMIT 200`
        ).all<{ product_id: number; best_total_sek: number; recorded_at: string }>();

        const runsRes = await env.DB.prepare(
          `SELECT id, trigger_source, status, started_at, finished_at, summary_text, error_message
           FROM scrape_runs
           ORDER BY id DESC
           LIMIT 10`
        ).all();

        const offersByProduct = new Map<number, unknown[]>();
        for (const offer of latestOffersRes.results as Array<{ product_id: number }>) {
          const arr = offersByProduct.get(offer.product_id) || [];
          arr.push(offer);
          offersByProduct.set(offer.product_id, arr);
        }

        const historyByProduct = new Map<number, Array<{ best_total_sek: number; recorded_at: string }>>();
        for (const h of historyRes.results) {
          const arr = historyByProduct.get(h.product_id) || [];
          arr.push(h);
          historyByProduct.set(h.product_id, arr);
        }

        const items = productsRes.results.map((p) => {
          const offers = offersByProduct.get(p.id) || [];
          const hist = historyByProduct.get(p.id) || [];
          return {
            id: p.id,
            name: p.name,
            brand: p.brand,
            modelKeywords: p.model_keywords,
            sizes: JSON.parse(p.sizes_json) as string[],
            negativeKeywords: p.negative_keywords,
            targetPriceSek: p.target_price_sek,
            active: Boolean(p.active),
            bestOffer: offers[0] || null,
            offers: offers.slice(0, 5),
            previousBestSek: hist[1]?.best_total_sek ?? null,
            updatedAt: p.updated_at,
          };
        });

        return json({ products: items, runs: runsRes.results });
      }

      if (method === 'POST' && path === '/api/products') {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const name = String(body.name || '').trim();
        const brand = String(body.brand || '').trim();
        const modelKeywords = String(body.modelKeywords || '').trim();
        const sizes = parseSizes(body.sizes);
        const negativeKeywords = String(body.negativeKeywords || '').trim();
        const targetPriceSek =
          body.targetPriceSek !== null &&
          body.targetPriceSek !== undefined &&
          body.targetPriceSek !== ''
            ? Number(body.targetPriceSek)
            : null;

        if (!name || !brand || !modelKeywords || sizes.length === 0) {
          return json(
            { error: 'Name, brand, model keywords, and at least one size are required.' },
            400
          );
        }

        const res = await env.DB.prepare(
          `INSERT INTO products (name, brand, model_keywords, sizes_json, negative_keywords, target_price_sek)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
          .bind(
            name,
            brand,
            modelKeywords,
            JSON.stringify(sizes),
            negativeKeywords,
            targetPriceSek && Number.isFinite(targetPriceSek) ? targetPriceSek : null
          )
          .run();

        return json({ ok: true, id: res.meta.last_row_id }, 201);
      }

      const productIdMatch = path.match(/^\/api\/products\/(\d+)$/);
      if (productIdMatch) {
        const id = Number(productIdMatch[1]);

        if (method === 'PUT') {
          const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
          const name = String(body.name || '').trim();
          const brand = String(body.brand || '').trim();
          const modelKeywords = String(body.modelKeywords || '').trim();
          const sizes = parseSizes(body.sizes);
          const negativeKeywords = String(body.negativeKeywords || '').trim();
          const active = body.active === false ? 0 : 1;
          const targetPriceSek =
            body.targetPriceSek !== null &&
            body.targetPriceSek !== undefined &&
            body.targetPriceSek !== ''
              ? Number(body.targetPriceSek)
              : null;

          if (!name || !brand || !modelKeywords || sizes.length === 0) {
            return json(
              { error: 'Name, brand, model keywords, and at least one size are required.' },
              400
            );
          }

          await env.DB.prepare(
            `UPDATE products
             SET name = ?, brand = ?, model_keywords = ?, sizes_json = ?, negative_keywords = ?, target_price_sek = ?, active = ?, updated_at = datetime('now')
             WHERE id = ?`
          )
            .bind(
              name,
              brand,
              modelKeywords,
              JSON.stringify(sizes),
              negativeKeywords,
              targetPriceSek && Number.isFinite(targetPriceSek) ? targetPriceSek : null,
              active,
              id
            )
            .run();

          return json({ ok: true });
        }

        if (method === 'DELETE') {
          await env.DB.prepare('DELETE FROM products WHERE id = ?').bind(id).run();
          return json({ ok: true });
        }
      }

      const historyMatch = path.match(/^\/api\/products\/(\d+)\/history$/);
      if (method === 'GET' && historyMatch) {
        const id = Number(historyMatch[1]);
        const history = await env.DB.prepare(
          `SELECT best_total_sek, best_store, best_url, matched_size, recorded_at
           FROM price_history
           WHERE product_id = ?
           ORDER BY recorded_at DESC, id DESC
           LIMIT 30`
        )
          .bind(id)
          .all();

        const offers = await env.DB.prepare(
          `SELECT store_name, store_country, source, product_title, matched_size, price_original, currency, shipping_sek, total_sek, url, checked_at
           FROM offers
           WHERE product_id = ? AND run_id = (SELECT MAX(run_id) FROM offers WHERE product_id = ?)
           ORDER BY total_sek ASC`
        )
          .bind(id, id)
          .all();

        return json({ history: history.results, offers: offers.results });
      }

      if (method === 'POST' && path === '/api/test-notify') {
        const result = await sendNtfyNotification(
          env,
          [
            {
              productName: 'Test Notification',
              brand: 'Ski Tracker',
              bestTotalSek: 999,
              previousBestSek: null,
              targetPriceSek: null,
              bestStore: 'ntfy.sh',
              matchedSize: 'L',
              bestUrl: url.origin,
            },
          ],
          'manual',
          'completed'
        );
        if (!result.sent) {
          return json({ error: result.error || `ntfy failed (${result.status})` }, 502);
        }
        return json({ ok: true, status: result.status });
      }

      if (method === 'POST' && path === '/api/check-now') {
        if (!env.GITHUB_TOKEN || !env.GITHUB_REPO || env.GITHUB_REPO.includes('YOUR_GITHUB_USER')) {
          return json(
            { error: 'GitHub Actions dispatch is not configured (GITHUB_TOKEN / GITHUB_REPO).' },
            500
          );
        }

        const insertRun = await env.DB.prepare(
          `INSERT INTO scrape_runs (trigger_source, status, started_at) VALUES ('manual', 'running', datetime('now'))`
        ).run();
        const runId = Number(insertRun.meta.last_row_id);

        const dispatchUrl = `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${env.GITHUB_WORKFLOW_FILE}/dispatches`;
        const ghRes = await fetch(dispatchUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.GITHUB_TOKEN}`,
            Accept: 'application/vnd.github+json',
            'User-Agent': 'ski-price-tracker-worker',
            'X-GitHub-Api-Version': '2022-11-28',
          },
          body: JSON.stringify({
            ref: env.GITHUB_REF || 'main',
            inputs: {
              run_id: String(runId),
              trigger_source: 'manual',
            },
          }),
        });

        if (!ghRes.ok) {
          const errText = await ghRes.text();
          await env.DB.prepare(
            `UPDATE scrape_runs SET status = 'failed', finished_at = datetime('now'), error_message = ? WHERE id = ?`
          )
            .bind(`GitHub dispatch failed (${ghRes.status}): ${errText}`, runId)
            .run();
          return json({ error: `GitHub dispatch failed (${ghRes.status})` }, 502);
        }

        return json({ ok: true, runId });
      }
    }

    return json({ error: 'Not found' }, 404);
  },
};
