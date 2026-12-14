import type { Env, ProductSummaryItem } from './types';

export interface NtfyResult {
  sent: boolean;
  status?: number;
  error?: string;
}

export function formatNtfySummary(
  items: ProductSummaryItem[],
  triggerSource: 'cron' | 'manual',
  status: 'completed' | 'failed',
  errorMessage?: string
): { title: string; body: string; priority: string; tags: string } {
  if (status === 'failed') {
    return {
      title: 'Ski Price Check Failed',
      body: `Trigger: ${triggerSource}\nError: ${errorMessage || 'Unknown scraper error'}`,
      priority: 'high',
      tags: 'warning,ski',
    };
  }

  let hasHitTargetOrDrop = false;
  const lines: string[] = [];

  for (const item of items) {
    if (item.bestTotalSek === null) {
      lines.push(`- ${item.brand} ${item.productName}: No in-stock match found`);
      continue;
    }

    const priceStr = `${Math.round(item.bestTotalSek)} SEK`;
    let deltaStr = '';
    if (item.previousBestSek !== null) {
      const diff = Math.round(item.bestTotalSek - item.previousBestSek);
      if (diff < 0) {
        deltaStr = ` (-${Math.abs(diff)} SEK!)`;
        hasHitTargetOrDrop = true;
      } else if (diff > 0) {
        deltaStr = ` (+${diff} SEK)`;
      }
    }

    let targetStr = '';
    if (item.targetPriceSek !== null && item.bestTotalSek <= item.targetPriceSek) {
      targetStr = ' [TARGET HIT]';
      hasHitTargetOrDrop = true;
    }

    lines.push(
      `- ${item.brand} ${item.productName} (${item.matchedSize}): ${priceStr}${deltaStr}${targetStr} @ ${item.bestStore}`
    );
  }

  const header =
    triggerSource === 'manual' ? 'Manual Ski Price Check' : '4h Ski Price Summary';

  // Keep HTTP Title header strictly ASCII/ISO-8859-1 safe for Workers fetch()
  return {
    title: hasHitTargetOrDrop ? `${header} - Deal Alert!` : header,
    body: lines.length > 0 ? lines.join('\n') : 'No active products in watchlist.',
    priority: hasHitTargetOrDrop ? 'high' : 'default',
    tags: hasHitTargetOrDrop ? 'ski,moneybag' : 'ski',
  };
}

function buildTopicUrl(serverRaw: string | undefined, topicRaw: string): string {
  const trimmed = topicRaw.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  const cleanTopic = trimmed.replace(/^\/+|\/+$/g, '');
  const server = (serverRaw || 'https://ntfy.sh').replace(/\/+$/, '');
  return `${server}/${encodeURIComponent(cleanTopic)}`;
}

export async function sendNtfyNotification(
  env: Env,
  items: ProductSummaryItem[],
  triggerSource: 'cron' | 'manual',
  status: 'completed' | 'failed',
  errorMessage?: string
): Promise<NtfyResult> {
  if (!env.NTFY_TOPIC || !env.NTFY_TOPIC.trim()) {
    console.warn('NTFY_TOPIC not configured; skipping push notification.');
    return { sent: false, error: 'NTFY_TOPIC not configured' };
  }

  const topicUrl = buildTopicUrl(env.NTFY_SERVER, env.NTFY_TOPIC);
  const msg = formatNtfySummary(items, triggerSource, status, errorMessage);

  const firstWithUrl = items.find((i) => i.bestUrl);
  // Strip any non-ASCII chars from Title header so Workers fetch() never throws ByteString error
  const safeTitle = msg.title.replace(/[^\x20-\x7E]/g, '-');
  const headers: Record<string, string> = {
    Title: safeTitle,
    Priority: msg.priority,
    Tags: msg.tags,
  };
  if (firstWithUrl?.bestUrl) {
    headers['Click'] = firstWithUrl.bestUrl;
  }

  try {
    const res = await fetch(topicUrl, {
      method: 'POST',
      headers,
      body: msg.body,
    });

    if (!res.ok) {
      const text = await res.text();
      console.error(`ntfy.sh error (${res.status}): ${text}`);
      return { sent: false, status: res.status, error: text };
    }
    return { sent: true, status: res.status };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`ntfy.sh fetch failed: ${message}`);
    return { sent: false, error: message };
  }
}
