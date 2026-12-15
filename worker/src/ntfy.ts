import type { Env, PipelineRunStatus, ProductSummaryItem } from './types';

export interface NtfyResult {
  sent: boolean;
  status?: number;
  error?: string;
}

export function formatNtfySummary(
  items: ProductSummaryItem[],
  triggerSource: 'cron' | 'manual',
  status: PipelineRunStatus,
  errorMessage?: string
): { title: string; body: string; priority: string; tags: string } {
  if (status === 'failed') {
    const staleNote = items.some((i) => i.staleCount > 0)
      ? '\nPreviously verified offers were preserved as stale.'
      : '';
    return {
      title: 'Ski Price Check Failed',
      body: `Trigger: ${triggerSource}\nError: ${errorMessage || 'All discovery sources failed'}${staleNote}`,
      priority: 'high',
      tags: 'warning,ski',
    };
  }

  let hasHitTargetOrDrop = false;
  const lines: string[] = [];

  if (status === 'partial_failure' && errorMessage) {
    lines.push(`Warning (partial failure): ${errorMessage}`);
  }

  for (const item of items) {
    if (item.bestTotalSek === null) {
      const notes: string[] = [];
      if (item.staleCount > 0) notes.push(`${item.staleCount} stale`);
      if (item.unverifiedCount > 0) notes.push(`${item.unverifiedCount} unverified`);
      if (item.unavailableCount > 0) notes.push(`${item.unavailableCount} unavailable`);
      if (item.failedCount > 0) notes.push(`${item.failedCount} failed`);
      const suffix = notes.length > 0 ? ` (${notes.join(', ')})` : '';
      lines.push(`- ${item.brand} ${item.productName}: No verified in-stock offer${suffix}`);
      continue;
    }

    const priceLabel =
      item.shippingStatus === 'unknown'
        ? `${Math.round(item.bestTotalSek)} SEK + shipping unknown`
        : `${Math.round(item.bestTotalSek)} SEK`;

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

    const variantStr = item.variantLabel || item.matchedSize || 'verified';
    lines.push(
      `- ${item.brand} ${item.productName} (${variantStr}): ${priceLabel}${deltaStr}${targetStr} @ ${item.bestStore}`
    );
  }

  const baseHeader =
    triggerSource === 'manual' ? 'Manual Ski Price Check' : '4h Ski Price Summary';
  const header =
    status === 'partial_failure' ? `${baseHeader} (Partial)` : baseHeader;

  return {
    title: hasHitTargetOrDrop ? `${header} - Deal Alert!` : header,
    body: lines.length > 0 ? lines.join('\n') : 'No active products in watchlist.',
    priority: hasHitTargetOrDrop ? 'high' : status === 'partial_failure' ? 'default' : 'default',
    tags: hasHitTargetOrDrop
      ? 'ski,moneybag'
      : status === 'partial_failure'
        ? 'warning,ski'
        : 'ski',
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
  status: PipelineRunStatus,
  errorMessage?: string
): Promise<NtfyResult> {
  if (!env.NTFY_TOPIC || !env.NTFY_TOPIC.trim()) {
    console.warn('NTFY_TOPIC not configured; skipping push notification.');
    return { sent: false, error: 'NTFY_TOPIC not configured' };
  }

  const topicUrl = buildTopicUrl(env.NTFY_SERVER, env.NTFY_TOPIC);
  const msg = formatNtfySummary(items, triggerSource, status, errorMessage);

  const firstWithUrl = items.find((i) => i.bestUrl);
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
      signal: AbortSignal.timeout(10000),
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
