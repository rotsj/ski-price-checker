import type { Page } from 'playwright';
import { parsePriceText } from '../currency.js';
import type {
  AvailabilityState,
  CurrencyCode,
  ExtractedVariant,
} from '../domain/models.js';
import { attributeValuesMatch, canonicalizeAttributeKey } from '../domain/normalize.js';
import { getConstraintValues, type ProductSpecification } from '../domain/spec.js';
import { detectTextAvailability } from './html-extractor.js';

/**
 * Probes interactive variant controls (buttons, radio pills, select dropdowns) via Playwright
 * for options matching the requested specification attributes.
 *
 * After clicking/selecting an option, waits briefly for price & stock DOM to update and
 * reads the ACTUAL variant-specific price and availability rather than assuming the
 * default variant's price or stock applies.
 */
export async function probeInteractiveVariants(
  page: Page,
  spec: ProductSpecification,
  defaultCurrency: CurrencyCode | null = 'SEK'
): Promise<ExtractedVariant[]> {
  const probed: ExtractedVariant[] = [];

  const requiredEntries = Object.entries(spec.required || {}).map(([k, constraint]) => ({
    key: canonicalizeAttributeKey(k),
    values: getConstraintValues(constraint),
  }));

  if (requiredEntries.length === 0) return probed;

  const readCurrentDisplayedState = async (): Promise<{
    priceOriginal: number | null;
    currency: CurrencyCode | null;
    availability: AvailabilityState;
    url: string;
  }> => {
    const state = await page.evaluate(() => {
      const priceSelectors = [
        '[data-testid*="price" i]',
        '[class*="current-price" i]',
        '[class*="product-price" i]',
        '[itemprop="price"]',
        '.price',
      ];
      let priceText = '';
      for (const sel of priceSelectors) {
        const el = document.querySelector(sel);
        const content = el?.getAttribute('content') || el?.textContent || '';
        if (content.trim() && /\d/.test(content)) {
          priceText = content.trim();
          break;
        }
      }

      const cta = Array.from(document.querySelectorAll('button')).find((b) =>
        /l[aä]gg\s+i\s+varukorg|add\s+to\s+cart|add\s+to\s+bag|k[oö]p/i.test(b.textContent || '')
      );
      const ctaDisabled = cta
        ? cta.hasAttribute('disabled') || cta.getAttribute('aria-disabled') === 'true'
        : null;

      const stockEl = document.querySelector(
        '[data-testid*="stock" i], [class*="stock" i], [class*="availability" i]'
      );
      const stockText = stockEl?.textContent?.trim() || '';

      return {
        priceText,
        ctaDisabled,
        ctaText: cta?.textContent?.trim() || '',
        stockText,
      };
    });

    const parsed = state.priceText ? parsePriceText(state.priceText, defaultCurrency) : null;
    let availability: AvailabilityState = 'unknown';
    const textState = detectTextAvailability(`${state.stockText} ${state.ctaText}`);
    if (state.ctaDisabled === true || textState === 'out_of_stock') {
      availability = 'out_of_stock';
    } else if (state.ctaDisabled === false || textState === 'in_stock') {
      availability = 'in_stock';
    }

    return {
      priceOriginal: parsed?.amount ?? null,
      currency: parsed?.currency ?? null,
      availability,
      url: page.url(),
    };
  };

  // Focus on primary selectable attribute (prefer `size`, else first required attribute)
  const targetAttr =
    requiredEntries.find((e) => e.key === 'size') || requiredEntries[0];

  // 1. Check <select> elements for matching options
  const selects = page.locator(
    'select[name*="size" i], select[id*="size" i], select[name*="variant" i], select[id*="variant" i]'
  );
  const selectCount = Math.min(await selects.count(), 3);
  for (let s = 0; s < selectCount; s++) {
    const selectEl = selects.nth(s);
    const options = await selectEl.evaluate((el) => {
      const sel = el as HTMLSelectElement;
      return Array.from(sel.options).map((o) => ({
        value: o.value,
        label: (o.textContent || '').trim(),
        disabled: o.disabled,
      }));
    });

    for (const opt of options) {
      if (!opt.label || /välj|choose|select/i.test(opt.label)) continue;
      const matchesTarget = targetAttr.values.some((exp) =>
        attributeValuesMatch(targetAttr.key, opt.label, exp)
      );
      if (!matchesTarget) continue;

      if (opt.disabled || detectTextAvailability(opt.label) === 'out_of_stock') {
        probed.push({
          label: opt.label,
          url: page.url(),
          attributes: { [targetAttr.key]: opt.label },
          priceOriginal: null,
          currency: null,
          availability: 'out_of_stock',
          availabilityEvidence: 'playwright_select:disabled_or_oos',
        });
        continue;
      }

      try {
        await selectEl.selectOption(opt.value, { timeout: 2500 });
        await page.waitForTimeout(500);
        const state = await readCurrentDisplayedState();
        probed.push({
          label: opt.label,
          url: state.url,
          attributes: { [targetAttr.key]: opt.label },
          priceOriginal: state.priceOriginal,
          currency: state.currency,
          availability: state.availability,
          availabilityEvidence: `playwright_select:${state.availability}`,
        });
      } catch {
        // ignore interaction failure on individual control
      }
    }
  }

  // 2. Check clickable buttons / radio controls
  const buttonSelector = [
    '[data-testid*="size" i] button',
    '[class*="size" i] button',
    '[class*="variant" i] button',
    '[role="radio"]',
    'button[data-size]',
  ].join(', ');

  const buttons = page.locator(buttonSelector);
  const btnCount = Math.min(await buttons.count(), 25);

  for (let i = 0; i < btnCount; i++) {
    const btn = buttons.nth(i);
    try {
      if (!(await btn.isVisible({ timeout: 300 }))) continue;
      const info = await btn.evaluate((el) => {
        const cls = (el.getAttribute('class') || '').toLowerCase();
        const disabled =
          el.hasAttribute('disabled') ||
          el.getAttribute('aria-disabled') === 'true' ||
          el.getAttribute('data-available') === 'false' ||
          /(out-of-stock|sold-out|unavailable|disabled)/.test(cls);
        const text = (el.getAttribute('data-size') || el.textContent || '').trim();
        return { text, disabled };
      });

      if (!info.text || info.text.length > 32) continue;
      const matchesTarget = targetAttr.values.some((exp) =>
        attributeValuesMatch(targetAttr.key, info.text, exp)
      );
      if (!matchesTarget) continue;

      if (info.disabled || detectTextAvailability(info.text) === 'out_of_stock') {
        probed.push({
          label: info.text,
          url: page.url(),
          attributes: { [targetAttr.key]: info.text },
          priceOriginal: null,
          currency: null,
          availability: 'out_of_stock',
          availabilityEvidence: 'playwright_button:disabled_or_oos',
        });
        continue;
      }

      await btn.click({ timeout: 2500 });
      await page.waitForTimeout(600);
      const state = await readCurrentDisplayedState();
      probed.push({
        label: info.text,
        url: state.url,
        attributes: { [targetAttr.key]: info.text },
        priceOriginal: state.priceOriginal,
        currency: state.currency,
        availability: state.availability,
        availabilityEvidence: `playwright_click:${state.availability}`,
      });
    } catch {
      // ignore individual button click error
    }
  }

  return probed;
}
