import {
  clearSessionCookie,
  createSessionCookie,
  timingSafeEqual,
  verifySessionCookie,
} from './auth';
import { sendNtfyNotification } from './ntfy';
import {
  buildProductSummaryItem,
  convertLegacyOfferToEvaluated,
  effectivePriceSek,
  LATEST_RESULTS_RUN,
  mergeWithPreviousVerifiedOffers,
  normalizeEvaluationRow,
  recentRetailerUrls,
  rowToEvaluatedOffer,
  VERIFIED_HISTORY,
} from './persistence';
import type {
  Env,
  EvaluatedOfferInput,
  OfferEvaluationRow,
  PipelineRunStatus,
  ProductRow,
  ProductSpecification,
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

function parseSpecJson(raw: unknown): ProductSpecification | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as ProductSpecification;
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  if (typeof raw === 'object') {
    return raw as ProductSpecification;
  }
  return null;
}

function normalizeRunStatus(raw: unknown): PipelineRunStatus {
  if (raw === 'failed') return 'failed';
  if (raw === 'partial_failure') return 'partial_failure';
  return 'completed';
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
          'SELECT id, name, brand, model_keywords, sizes_json, negative_keywords, target_price_sek, spec_json FROM products WHERE active = 1 ORDER BY id ASC'
        ).all<ProductRow>();

        const retailerUrls = await recentRetailerUrls(env.DB);
        const products = results.map((row) => ({
          id: row.id,
          name: row.name,
          brand: row.brand,
          modelKeywords: row.model_keywords,
          sizes: JSON.parse(row.sizes_json) as string[],
          negativeKeywords: row.negative_keywords,
          targetPriceSek: row.target_price_sek,
          spec: parseSpecJson(row.spec_json),
          retailerUrls: retailerUrls.get(row.id) || [],
        }));

        return json({ products });
      }

      if (method === 'POST' && path === '/api/scraper/results') {
        const payload = (await request.json()) as ScraperResultPayload;
        const triggerSource = payload.triggerSource === 'manual' ? 'manual' : 'cron';
        const runOutcome = normalizeRunStatus(payload.status);
        // Legacy `status` column stays within CHECK ('running', 'completed', 'failed')
        const legacyStatus = runOutcome === 'failed' ? 'failed' : 'completed';
        const nowIso = new Date().toISOString();

        let runId = payload.runId;
        if (!runId) {
          const insertRun = await env.DB.prepare(
            `INSERT INTO scrape_runs (trigger_source, status, run_outcome, started_at) VALUES (?, 'running', 'running', datetime('now'))`
          )
            .bind(triggerSource)
            .run();
          runId = Number(insertRun.meta.last_row_id);
        }

        const activeProductsRes = await env.DB.prepare(
          'SELECT id, name, brand, target_price_sek FROM products WHERE active = 1 ORDER BY id ASC'
        ).all<Pick<ProductRow, 'id' | 'name' | 'brand' | 'target_price_sek'>>();

        const incomingAll: EvaluatedOfferInput[] = Array.isArray(payload.evaluatedOffers)
          ? payload.evaluatedOffers
          : (payload.offers || []).map((o) => convertLegacyOfferToEvaluated(o, nowIso));

        const incomingByProduct = new Map<number, EvaluatedOfferInput[]>();
        for (const offer of incomingAll) {
          const list = incomingByProduct.get(offer.productId) || [];
          list.push(offer);
          incomingByProduct.set(offer.productId, list);
        }

        const summaryItems: ProductSummaryItem[] = [];
        const statements: D1PreparedStatement[] = [];

        for (const prod of activeProductsRes.results) {
          // Load previous verified/stale offers for staleness preservation
          const prevRowsRes = await env.DB.prepare(
            `SELECT *
             FROM offer_evaluations
             WHERE product_id = ?
               AND run_id = ${LATEST_RESULTS_RUN}
               AND verification_status IN ('verified_available', 'stale')`
          )
            .bind(prod.id)
            .all<OfferEvaluationRow>();

          const previousVerified = prevRowsRes.results.map(rowToEvaluatedOffer);
          const merged = mergeWithPreviousVerifiedOffers(
            incomingByProduct.get(prod.id) || [],
            previousVerified,
            runOutcome,
            nowIso
          );

          // Persist up to 30 evaluation records per product per run (verified first)
          for (const o of merged.slice(0, 30)) {
            statements.push(
              env.DB.prepare(
                `INSERT INTO offer_evaluations (
                  run_id, product_id, offer_key, verification_status,
                  store_name, store_country, source, product_title,
                  variant_label, variant_sku, matched_attributes_json, matched_size,
                  price_original, currency, price_sek,
                  shipping_status, shipping_sek, confirmed_total_sek,
                  delivery_eligible, availability, in_stock, preference_score,
                  url, canonical_url, provenance_json, extraction_mechanisms_json,
                  reasons_json, error_message, verified_at, stale_reason, checked_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              ).bind(
                runId,
                prod.id,
                o.offerKey,
                o.verificationStatus,
                o.storeName,
                o.storeCountry || 'SE',
                o.source || 'direct_store',
                o.productTitle,
                o.variantLabel || '',
                o.variantSku || null,
                o.matchedAttributes ? JSON.stringify(o.matchedAttributes) : null,
                o.matchedSize || '',
                o.priceOriginal ?? null,
                o.currency ?? null,
                o.priceSek ?? null,
                o.shippingStatus || 'unknown',
                o.shippingSek ?? null,
                o.confirmedTotalSek ?? null,
                o.deliveryEligible || 'unknown',
                o.availability || 'unknown',
                o.verificationStatus === 'verified_available' ? 1 : 0,
                o.preferenceScore || 0,
                o.url,
                o.canonicalUrl || o.url,
                o.provenance ? JSON.stringify(o.provenance) : null,
                o.extractionMechanisms ? JSON.stringify(o.extractionMechanisms) : null,
                o.reasons ? JSON.stringify(o.reasons) : null,
                o.errorMessage || null,
                o.verifiedAt || null,
                o.staleReason || null,
                o.checkedAt || nowIso
              )
            );
          }

          // Look up previous best price before inserting new verified price_history point
          const prevHist = await env.DB.prepare(
            `SELECT best_total_sek FROM price_history WHERE product_id = ? AND ${VERIFIED_HISTORY}
             ORDER BY recorded_at DESC, id DESC LIMIT 1`
          )
            .bind(prod.id)
            .first<{ best_total_sek: number }>();

          const summary = buildProductSummaryItem(
            prod,
            merged,
            prevHist ? prevHist.best_total_sek : null
          );
          summaryItems.push(summary);

          // Record price_history ONLY for verified_available offers
          const bestVerified = merged.find(
            (o) =>
              o.verificationStatus === 'verified_available' &&
              o.deliveryEligible !== 'no' &&
              (effectivePriceSek(o) ?? 0) > 0
          );
          if (bestVerified) {
            const bestEff = effectivePriceSek(bestVerified)!;
            statements.push(
              env.DB.prepare(
                `INSERT INTO price_history (
                  product_id, run_id, best_total_sek, best_price_sek,
                  shipping_status, confirmed_total_sek, best_store, best_url,
                  matched_size, variant_label
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              ).bind(
                prod.id,
                runId,
                bestEff,
                bestVerified.priceSek ?? bestEff,
                bestVerified.shippingStatus || 'unknown',
                bestVerified.confirmedTotalSek ?? null,
                bestVerified.storeName,
                bestVerified.url,
                bestVerified.matchedSize || bestVerified.variantLabel || '',
                bestVerified.variantLabel || null
              )
            );
          }
        }

        if (statements.length > 0) {
          await env.DB.batch(statements);
        }

        const summaryLines = summaryItems.map((item) => {
          if (item.bestTotalSek !== null) {
            const shipSuffix = item.shippingStatus === 'unknown' ? ' (+ship?)' : '';
            return `${item.brand} ${item.productName} (${item.variantLabel || item.matchedSize || 'verified'}): ${Math.round(item.bestTotalSek)} SEK${shipSuffix} @ ${item.bestStore}`;
          }
          if (item.staleCount > 0) {
            return `${item.brand} ${item.productName}: Stale (${item.staleCount})`;
          }
          if (item.unverifiedCount > 0) {
            return `${item.brand} ${item.productName}: Unverified (${item.unverifiedCount})`;
          }
          return `${item.brand} ${item.productName}: No verified offer`;
        });

        await env.DB.prepare(
          `UPDATE scrape_runs
           SET status = ?, run_outcome = ?, finished_at = datetime('now'),
               summary_text = ?, error_message = ?, diagnostics_json = ?
           WHERE id = ?`
        )
          .bind(
            legacyStatus,
            runOutcome,
            summaryLines.join(' | '),
            payload.errorMessage || null,
            payload.diagnostics ? JSON.stringify(payload.diagnostics) : null,
            runId
          )
          .run();

        const ntfy = await sendNtfyNotification(
          env,
          summaryItems,
          triggerSource,
          runOutcome,
          payload.errorMessage
        );

        return json({ ok: true, runId, status: runOutcome, recordedProducts: summaryItems.length, ntfy });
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

        const latestEvalRes = await env.DB.prepare(
          `SELECT * FROM offer_evaluations
           WHERE run_id = ${LATEST_RESULTS_RUN}
           ORDER BY id ASC`
        ).all<OfferEvaluationRow>();

        // Only fall back to legacy rows before the first full watchlist result.
        const legacyOffersRes = await env.DB.prepare(
          `SELECT o.*
           FROM offers o
           INNER JOIN (
             SELECT product_id, MAX(run_id) AS max_run_id
             FROM offers
             GROUP BY product_id
           ) latest ON o.product_id = latest.product_id AND o.run_id = latest.max_run_id
           WHERE ${LATEST_RESULTS_RUN} IS NULL
           ORDER BY o.total_sek ASC`
        ).all<Record<string, unknown>>();

        const historyRes = await env.DB.prepare(
          `SELECT product_id, best_total_sek, recorded_at
           FROM price_history
           WHERE ${VERIFIED_HISTORY}
           ORDER BY recorded_at DESC, id DESC
           LIMIT 200`
        ).all<{ product_id: number; best_total_sek: number; recorded_at: string }>();

        const runsRes = await env.DB.prepare(
          `SELECT id, trigger_source, COALESCE(run_outcome, status) AS status,
                  started_at, finished_at, summary_text, error_message
           FROM scrape_runs
           ORDER BY id DESC
           LIMIT 10`
        ).all();

        const evalsByProduct = new Map<number, OfferEvaluationRow[]>();
        for (const ev of latestEvalRes.results) {
          const arr = evalsByProduct.get(ev.product_id) || [];
          arr.push(normalizeEvaluationRow(ev));
          evalsByProduct.set(ev.product_id, arr);
        }

        const legacyByProduct = new Map<number, Record<string, unknown>[]>();
        for (const offer of legacyOffersRes.results) {
          const pid = Number(offer.product_id);
          const arr = legacyByProduct.get(pid) || [];
          arr.push(offer);
          legacyByProduct.set(pid, arr);
        }

        const historyByProduct = new Map<number, Array<{ best_total_sek: number; recorded_at: string }>>();
        for (const h of historyRes.results) {
          const arr = historyByProduct.get(h.product_id) || [];
          arr.push(h);
          historyByProduct.set(h.product_id, arr);
        }

        const items = productsRes.results.map((p) => {
          const evalRows = evalsByProduct.get(p.id) || [];
          const hist = historyByProduct.get(p.id) || [];

          if (evalRows.length > 0) {
            const verified = evalRows.filter((e) => e.verification_status === 'verified_available');
            const stale = evalRows.filter((e) => e.verification_status === 'stale');
            const unverified = evalRows.filter((e) => e.verification_status === 'unverified');
            const unavailable = evalRows.filter((e) => e.verification_status === 'verified_unavailable');
            const failed = evalRows.filter((e) => e.verification_status === 'verification_failed');

            const best = verified[0] || null;
            const bestStale = stale[0] || null;

            return {
              id: p.id,
              name: p.name,
              brand: p.brand,
              modelKeywords: p.model_keywords,
              sizes: JSON.parse(p.sizes_json) as string[],
              negativeKeywords: p.negative_keywords,
              targetPriceSek: p.target_price_sek,
              spec: parseSpecJson(p.spec_json),
              active: Boolean(p.active),
              bestOffer: best
                ? {
                    ...best,
                    total_sek: best.confirmed_total_sek ?? best.price_sek,
                  }
                : null,
              bestStaleOffer: bestStale
                ? {
                    ...bestStale,
                    total_sek: bestStale.confirmed_total_sek ?? bestStale.price_sek,
                  }
                : null,
              counts: {
                verified: verified.length,
                stale: stale.length,
                unverified: unverified.length,
                unavailable: unavailable.length,
                failed: failed.length,
              },
              offers: evalRows.slice(0, 10),
              previousBestSek: hist[1]?.best_total_sek ?? null,
              updatedAt: p.updated_at,
            };
          }

          // Fallback for pre-migration products
          const legacyOffers = legacyByProduct.get(p.id) || [];
          return {
            id: p.id,
            name: p.name,
            brand: p.brand,
            modelKeywords: p.model_keywords,
            sizes: JSON.parse(p.sizes_json) as string[],
            negativeKeywords: p.negative_keywords,
            targetPriceSek: p.target_price_sek,
            spec: parseSpecJson(p.spec_json),
            active: Boolean(p.active),
            bestOffer: legacyOffers[0] || null,
            bestStaleOffer: null,
            counts: {
              verified: legacyOffers.length,
              stale: 0,
              unverified: 0,
              unavailable: 0,
              failed: 0,
            },
            offers: legacyOffers.slice(0, 5),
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
        const spec = parseSpecJson(body.spec);
        const targetPriceSek =
          body.targetPriceSek !== null &&
          body.targetPriceSek !== undefined &&
          body.targetPriceSek !== ''
            ? Number(body.targetPriceSek)
            : null;

        if (!name || !brand || !modelKeywords || (sizes.length === 0 && !spec)) {
          return json(
            { error: 'Name, brand, model keywords, and at least one size (or structured spec) are required.' },
            400
          );
        }

        const res = await env.DB.prepare(
          `INSERT INTO products (name, brand, model_keywords, sizes_json, negative_keywords, target_price_sek, spec_json)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            name,
            brand,
            modelKeywords,
            JSON.stringify(sizes),
            negativeKeywords,
            targetPriceSek && Number.isFinite(targetPriceSek) ? targetPriceSek : null,
            spec ? JSON.stringify(spec) : null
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
          const spec = parseSpecJson(body.spec);
          const active = body.active === false ? 0 : 1;
          const targetPriceSek =
            body.targetPriceSek !== null &&
            body.targetPriceSek !== undefined &&
            body.targetPriceSek !== ''
              ? Number(body.targetPriceSek)
              : null;

          if (!name || !brand || !modelKeywords || (sizes.length === 0 && !spec)) {
            return json(
              { error: 'Name, brand, model keywords, and at least one size (or structured spec) are required.' },
              400
            );
          }

          await env.DB.prepare(
            `UPDATE products
             SET name = ?, brand = ?, model_keywords = ?, sizes_json = ?, negative_keywords = ?, target_price_sek = ?, spec_json = ?, active = ?, updated_at = datetime('now')
             WHERE id = ?`
          )
            .bind(
              name,
              brand,
              modelKeywords,
              JSON.stringify(sizes),
              negativeKeywords,
              targetPriceSek && Number.isFinite(targetPriceSek) ? targetPriceSek : null,
              spec ? JSON.stringify(spec) : null,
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
          `SELECT best_total_sek, best_price_sek, shipping_status, confirmed_total_sek,
                  best_store, best_url, matched_size, variant_label, recorded_at
           FROM price_history
           WHERE product_id = ? AND ${VERIFIED_HISTORY}
           ORDER BY recorded_at DESC, id DESC
           LIMIT 30`
        )
          .bind(id)
          .all();

        const evaluations = await env.DB.prepare(
          `SELECT *
           FROM offer_evaluations
           WHERE product_id = ? AND run_id = ${LATEST_RESULTS_RUN}
           ORDER BY id ASC`
        )
          .bind(id)
          .all<OfferEvaluationRow>();

        const evalRows = evaluations.results.map(normalizeEvaluationRow);
        let offers: unknown[] = evalRows;
        if (offers.length === 0) {
          const legacy = await env.DB.prepare(
            `SELECT store_name, store_country, source, product_title, matched_size, price_original, currency, shipping_sek, total_sek, url, checked_at
             FROM offers
             WHERE product_id = ? AND run_id = (SELECT MAX(run_id) FROM offers WHERE product_id = ?)
               AND ${LATEST_RESULTS_RUN} IS NULL
             ORDER BY total_sek ASC`
          )
            .bind(id, id)
            .all();
          offers = legacy.results;
        }

        return json({
          history: history.results,
          evaluations: evalRows,
          offers,
        });
      }

      if (method === 'POST' && path === '/api/test-notify') {
        const result = await sendNtfyNotification(
          env,
          [
            {
              productName: 'Test Notification',
              brand: 'Ski Tracker',
              bestPriceSek: 999,
              bestTotalSek: 999,
              shippingStatus: 'free',
              previousBestSek: null,
              targetPriceSek: null,
              bestStore: 'ntfy.sh',
              matchedSize: 'L',
              variantLabel: 'size: L',
              bestUrl: url.origin,
              unverifiedCount: 0,
              staleCount: 0,
              failedCount: 0,
              unavailableCount: 0,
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
          `INSERT INTO scrape_runs (trigger_source, status, run_outcome, started_at) VALUES ('manual', 'running', 'running', datetime('now'))`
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
            `UPDATE scrape_runs SET status = 'failed', run_outcome = 'failed', finished_at = datetime('now'), error_message = ? WHERE id = ?`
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
