/**
 * Category-agnostic text normalization, tokenization (preserving meaningful
 * single-character tokens like S, M, L), attribute aliasing, and product-type
 * classification.
 */

export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/æ/g, 'ae')
    .replace(/ø/g, 'o')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9.+/-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Tokenizes text into normalized tokens while preserving single-character
 * alphanumeric tokens (e.g. "s", "m", "l", "1", "2").
 */
export function tokenize(text: string): string[] {
  const norm = normalizeText(text);
  if (!norm) return [];
  const raw = norm.split(/\s+/);
  const result: string[] = [];
  for (const part of raw) {
    const clean = part.replace(/^[-./+]+|[-./+]+$/g, '');
    if (!clean) continue;
    result.push(clean);
    // Also expose sub-tokens split on hyphens or slashes (e.g. "m/l" -> "m", "l")
    if (/[/-]/.test(clean)) {
      for (const sub of clean.split(/[/-]+/)) {
        if (sub && sub !== clean) {
          result.push(sub);
        }
      }
    }
  }
  return result;
}

export function tokenizeRawWords(text: string): string[] {
  const norm = normalizeText(text);
  if (!norm) return [];
  return norm
    .split(/[\s,/()|]+/)
    .map((t) => t.replace(/^[.-]+|[.-]+$/g, ''))
    .filter(Boolean);
}

/**
 * Checks whether a phrase appears as whole token(s) in text (never substring-inside-word).
 */
export function containsPhraseTokens(haystack: string, phrase: string): boolean {
  const hayWords = tokenizeRawWords(haystack);
  const needleWords = tokenizeRawWords(phrase);
  if (needleWords.length === 0 || hayWords.length === 0) return false;

  if (needleWords.length === 1) {
    const target = needleWords[0];
    if (hayWords.includes(target)) return true;
    // Also check hyphen-split parts for multi-char tokens (e.g. "flight-deck" contains "flight")
    if (target.length >= 2) {
      const expanded = tokenize(haystack);
      return expanded.includes(target);
    }
    return false;
  }

  for (let i = 0; i <= hayWords.length - needleWords.length; i++) {
    let allMatch = true;
    for (let j = 0; j < needleWords.length; j++) {
      if (hayWords[i + j] !== needleWords[j]) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) return true;
  }
  return false;
}

const ATTRIBUTE_KEY_ALIASES: Record<string, string> = {
  size: 'size',
  sizes: 'size',
  storlek: 'size',
  strl: 'size',
  str: 'size',
  fit: 'size',
  color: 'colour',
  colour: 'colour',
  farg: 'colour',
  farve: 'colour',
  strapcolor: 'strapColour',
  strapcolour: 'strapColour',
  strap_color: 'strapColour',
  strap_colour: 'strapColour',
  framecolor: 'frameColour',
  framecolour: 'frameColour',
  frame_color: 'frameColour',
  frame_colour: 'frameColour',
  lens: 'lens',
  lins: 'lens',
  lenscolor: 'lens',
  lenscolour: 'lens',
  lens_color: 'lens',
  lens_colour: 'lens',
  gender: 'gender',
  kon: 'gender',
  length: 'length',
  langd: 'length',
  width: 'width',
  bredd: 'width',
  flex: 'flex',
};

export function canonicalizeAttributeKey(key: string): string {
  const cleaned = normalizeText(key).replace(/[\s-]+/g, '_');
  const compact = cleaned.replace(/_/g, '');
  return ATTRIBUTE_KEY_ALIASES[cleaned] || ATTRIBUTE_KEY_ALIASES[compact] || key.trim();
}

const SIZE_CANONICAL_MAP: Record<string, string> = {
  xxs: 'xxs',
  '2xs': 'xxs',
  'extra extra small': 'xxs',
  xs: 'xs',
  'x-small': 'xs',
  'extra small': 'xs',
  s: 's',
  small: 's',
  liten: 's',
  m: 'm',
  medium: 'm',
  med: 'm',
  xm: 'm', // Oakley Flight Deck XM is the older designation for Flight Deck M
  l: 'l',
  large: 'l',
  stor: 'l',
  xl: 'xl',
  'x-large': 'xl',
  'extra large': 'xl',
  xxl: 'xxl',
  '2xl': 'xxl',
  'xx-large': 'xxl',
  xxxl: 'xxxl',
  '3xl': 'xxxl',
  's/m': 's/m',
  'm/l': 'm/l',
  'l/xl': 'l/xl',
  'one size': 'one size',
  onesize: 'one size',
  os: 'one size',
  osfa: 'one size',
};

const COLOUR_CANONICAL_MAP: Record<string, string> = {
  black: 'black',
  svart: 'black',
  sort: 'black',
  'matte black': 'black',
  'matt svart': 'black',
  navy: 'navy',
  marinbla: 'navy',
  'dark blue': 'navy',
  morkbla: 'navy',
  white: 'white',
  vit: 'white',
  hvid: 'white',
  hvit: 'white',
  red: 'red',
  rod: 'red',
  blue: 'blue',
  bla: 'blue',
  green: 'green',
  gron: 'green',
  gronn: 'green',
  grey: 'grey',
  gray: 'grey',
  gra: 'grey',
  olive: 'olive',
  oliv: 'olive',
  orange: 'orange',
  yellow: 'yellow',
  gul: 'yellow',
  pink: 'pink',
  rosa: 'pink',
  purple: 'purple',
  lila: 'purple',
  brown: 'brown',
  brun: 'brown',
};

export function normalizeSizeValue(raw: string): string {
  let cleaned = normalizeText(raw)
    .replace(/^(size|strl|storlek|str\.?|fit)\s*:?\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return '';
  if (SIZE_CANONICAL_MAP[cleaned]) return SIZE_CANONICAL_MAP[cleaned];

  // Handle e.g. "L (Large)", "M (EU 48-50)", "EU 42 / UK 8"
  const primary = cleaned.split(/[()|]+/)[0].trim();
  if (SIZE_CANONICAL_MAP[primary]) return SIZE_CANONICAL_MAP[primary];

  // Handle "eu 42" or "42"
  const euMatch = cleaned.match(/^eu\s*(\d+(?:\.\d+)?(?:-\d+)?)$/);
  if (euMatch) return `eu ${euMatch[1]}`;

  return cleaned;
}

export function normalizeColourValue(raw: string): string {
  const cleaned = normalizeText(raw);
  if (!cleaned) return '';
  if (COLOUR_CANONICAL_MAP[cleaned]) return COLOUR_CANONICAL_MAP[cleaned];
  for (const [alias, canonical] of Object.entries(COLOUR_CANONICAL_MAP)) {
    if (containsPhraseTokens(cleaned, alias)) {
      return canonical;
    }
  }
  return cleaned;
}

/**
 * Normalizes a general attribute value (such as lens, finish, flex, or style).
 * Strips optional filler words like "snow" / "iridium" only as a secondary alias
 * representation while keeping the primary distinctive terms intact.
 */
export function normalizeAttributeValue(key: string, raw: string): string {
  const canonKey = canonicalizeAttributeKey(key);
  if (canonKey === 'size') return normalizeSizeValue(raw);
  if (canonKey === 'colour' || canonKey === 'strapColour' || canonKey === 'frameColour') {
    return normalizeColourValue(raw);
  }
  return normalizeText(raw);
}

const OPTIONAL_DESCRIPTOR_WORDS = new Set(['snow', 'iridium', 'lens', 'lins', 'color', 'colour']);

/**
 * Checks whether an observed attribute value matches an expected attribute value,
 * handling canonical aliases while preventing false positives across distinct variants.
 */
export function attributeValuesMatch(key: string, observedRaw: string, expectedRaw: string): boolean {
  const canonKey = canonicalizeAttributeKey(key);
  const obs = normalizeAttributeValue(canonKey, observedRaw);
  const exp = normalizeAttributeValue(canonKey, expectedRaw);
  if (!obs || !exp) return false;
  if (obs === exp) return true;

  if (canonKey === 'size') {
    // Handle composite labels like "EU 42 / UK 8" or "L / 59-61 cm"
    const obsParts = normalizeText(observedRaw)
      .split(/[/()|,]+/)
      .map((p) => normalizeSizeValue(p))
      .filter(Boolean);
    const expParts = normalizeText(expectedRaw)
      .split(/[/()|,]+/)
      .map((p) => normalizeSizeValue(p))
      .filter(Boolean);
    // Avoid matching a range "m/l" to strictly "l" unless explicitly equal
    if (obs === 's/m' || obs === 'm/l' || obs === 'l/xl') {
      return obs === exp;
    }
    return obsParts.some((p) => expParts.includes(p));
  }

  if (canonKey === 'colour' || canonKey === 'strapColour' || canonKey === 'frameColour') {
    return obs === exp || containsPhraseTokens(observedRaw, exp);
  }

  // Multi-word descriptive attributes (e.g. "Prizm Snow Torch Iridium" vs "Prizm Torch")
  const obsTokens = tokenizeRawWords(obs);
  const expTokens = tokenizeRawWords(exp);
  if (obsTokens.length === 0 || expTokens.length === 0) return false;

  const obsCore = obsTokens.filter((t) => !OPTIONAL_DESCRIPTOR_WORDS.has(t));
  const expCore = expTokens.filter((t) => !OPTIONAL_DESCRIPTOR_WORDS.has(t));

  if (obsCore.length > 0 && expCore.length > 0) {
    // Exact match on core distinguishing tokens (e.g. ["prizm", "torch"] === ["prizm", "torch"])
    if (
      obsCore.length === expCore.length &&
      obsCore.every((t) => expCore.includes(t))
    ) {
      return true;
    }
    // Every expected core token appears in observed tokens, and observed doesn't introduce
    // a conflicting primary descriptor
    if (expCore.every((t) => obsTokens.includes(t)) && obsCore.every((t) => expTokens.includes(t))) {
      return true;
    }
  }

  // Exact phrase containment when expected is a multi-word phrase inside a longer observed string
  if (expTokens.length >= 2 && containsPhraseTokens(obs, exp)) {
    return true;
  }

  return false;
}

export interface ProductTypeRule {
  productType: string;
  isAccessoryOrPart: boolean;
  phrases: string[];
}

const PRODUCT_TYPE_RULES: ProductTypeRule[] = [
  {
    productType: 'replacement_lens',
    isAccessoryOrPart: true,
    phrases: [
      'replacement lens',
      'spare lens',
      'extra lens',
      'extralins',
      'reservlins',
      'utbyteslins',
      'utbytes lins',
      'ersattningslins',
      'ekstra linse',
      'erstatningslinse',
      'ersatzglas',
      'wechselglas',
      'goggle lens',
      'skidglasogon lins',
      'lins till',
      'lens only',
      'endast lins',
      'bara lins',
    ],
  },
  {
    productType: 'case',
    isAccessoryOrPart: true,
    phrases: [
      'goggle case',
      'protective case',
      'fodral',
      'glasogonfodral',
      'hard case',
      'storage bag',
      'goggle bag',
      'forvaringspase',
    ],
  },
  {
    productType: 'replacement_part',
    isAccessoryOrPart: true,
    phrases: [
      'replacement strap',
      'spare part',
      'reservdel',
      'ear pads',
      'earpads',
      'replacement liner',
      'helmet liner',
      'visor replacement',
      'utbytesvisir',
    ],
  },
  {
    productType: 'goggles',
    isAccessoryOrPart: false,
    phrases: [
      'goggles',
      'goggle',
      'skidglasogon',
      'slalomglasogon',
      'alpinglasogon',
      'snow goggles',
      'ski goggles',
      'skibriller',
      'skibrille',
    ],
  },
  {
    productType: 'helmet',
    isAccessoryOrPart: false,
    phrases: ['helmet', 'skidhjalm', 'hjalm', 'skjelm', 'skijelm', 'skihelm'],
  },
  {
    productType: 'jacket',
    isAccessoryOrPart: false,
    phrases: ['jacket', 'jacka', 'skidjacka', 'jakke', 'anorak', 'shell jacket', 'skaljacka'],
  },
  {
    productType: 'pants',
    isAccessoryOrPart: false,
    phrases: ['pants', 'trousers', 'byxor', 'skidbyxor', 'bukse', 'bib'],
  },
  {
    productType: 'base_layer',
    isAccessoryOrPart: false,
    phrases: ['base layer', 'baselayer', 'understall', 'merino', 'half zip', 'crew', 'long sleeve'],
  },
  {
    productType: 'gloves',
    isAccessoryOrPart: false,
    phrases: ['gloves', 'glove', 'handskar', 'handske', 'vantar', 'mittens', 'mitt', 'hansker'],
  },
  {
    productType: 'boots',
    isAccessoryOrPart: false,
    phrases: ['ski boots', 'pjaxor', 'stovler', 'boots'],
  },
];

export function normalizeProductType(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = normalizeText(raw).replace(/[\s-]+/g, '_');
  if (!cleaned) return undefined;
  if (cleaned === 'spare_lens' || cleaned === 'extra_lens' || cleaned === 'lens') {
    return 'replacement_lens';
  }
  if (cleaned === 'goggle' || cleaned === 'ski_goggles' || cleaned === 'snow_goggles') {
    return 'goggles';
  }
  return cleaned;
}

/**
 * Infers a canonical product type from title / breadcrumbs / explicit product type hint.
 * Replacement parts & accessories are checked before complete products so that
 * "Oakley Flight Deck Goggles Replacement Lens" classifies as `replacement_lens`,
 * not `goggles`.
 */
export function inferProductType(texts: Array<string | undefined>): {
  productType: string | undefined;
  isAccessoryOrPart: boolean;
} {
  const combined = texts.filter(Boolean).join(' | ');
  if (!combined.trim()) return { productType: undefined, isAccessoryOrPart: false };

  // Check explicit replacement / accessory rules first
  for (const rule of PRODUCT_TYPE_RULES) {
    if (!rule.isAccessoryOrPart) continue;
    for (const phrase of rule.phrases) {
      if (containsPhraseTokens(combined, phrase)) {
        return { productType: rule.productType, isAccessoryOrPart: true };
      }
    }
  }

  // Special case: title starts or ends with standalone "lins" / "lens" without "goggles"
  // e.g. "Oakley Flight Deck L Lins Prizm Torch" or "Oakley Flight Deck Lens"
  const hasLensWord =
    containsPhraseTokens(combined, 'lens') ||
    containsPhraseTokens(combined, 'lins') ||
    containsPhraseTokens(combined, 'linse');
  const hasGogglesWord =
    containsPhraseTokens(combined, 'goggles') ||
    containsPhraseTokens(combined, 'goggle') ||
    containsPhraseTokens(combined, 'skidglasogon') ||
    containsPhraseTokens(combined, 'skibriller');

  // Be careful: many goggles titles say "with Prizm lens" or "med Prizm-lins"
  const mentionsWithLens =
    /\b(with|med|incl|inkl|w\/)\b[^|]{0,40}\b(lens|lins|linse)\b/i.test(normalizeText(combined));
  if (hasLensWord && !hasGogglesWord && !mentionsWithLens) {
    // Check if "lens"/"lins" appears as a noun describing the product itself (not "prizm lens" with frame)
    const hasFrameOrStrap =
      containsPhraseTokens(combined, 'frame') ||
      containsPhraseTokens(combined, 'ram') ||
      containsPhraseTokens(combined, 'strap');
    if (!hasFrameOrStrap) {
      return { productType: 'replacement_lens', isAccessoryOrPart: true };
    }
  }

  for (const rule of PRODUCT_TYPE_RULES) {
    if (rule.isAccessoryOrPart) continue;
    for (const phrase of rule.phrases) {
      if (containsPhraseTokens(combined, phrase)) {
        return { productType: rule.productType, isAccessoryOrPart: false };
      }
    }
  }

  return { productType: undefined, isAccessoryOrPart: false };
}

/**
 * Extracts explicit size tokens from free-form text (e.g., product titles or variant labels),
 * avoiding false positives on arbitrary single-letter words unless contextually positioned.
 */
export function extractSizeCandidatesFromText(text: string): string[] {
  const found: string[] = [];
  const norm = normalizeText(text);
  if (!norm) return found;

  // Explicit labeled size: "Size L", "Storlek: M", "Strl XL", "Size: EU 42"
  const labeledRegex = /\b(?:size|storlek|strl|str\.?|fit)\s*[:=-]?\s*(xxs|xs|s|m|l|xl|xxl|2xl|3xl|s\/m|m\/l|l\/xl|one\s*size|small|medium|large|eu\s*\d{2}(?:-\d{2})?)\b/gi;
  let match: RegExpExecArray | null;
  while ((match = labeledRegex.exec(norm)) !== null) {
    found.push(normalizeSizeValue(match[1]));
  }

  // Compound or unambiguous size tokens anywhere as whole words
  const unambiguousRegex = /\b(xxs|xs|xl|xxl|2xl|3xl|s\/m|m\/l|l\/xl|small|medium|large|one\s*size|eu\s*\d{2}(?:-\d{2})?)\b/gi;
  while ((match = unambiguousRegex.exec(norm)) !== null) {
    found.push(normalizeSizeValue(match[1]));
  }

  // Single-character S / M / L tokens: capture when standalone token
  // Guard against known non-size abbreviations (e.g. "m" before "mm" or "l" in "2l"/"3l" jacket layers,
  // or "s" after apostrophe). Because normalizeText strips apostrophes into spaces, check original text too.
  const rawCleaned = text
    .replace(/['’]s\b/gi, '') // strip possessive "'s"
    .replace(/\b\d+\s*[lm]\b/gi, ''); // strip "3L" (3-layer) or "500ml"
  const rawWords = tokenizeRawWords(rawCleaned);
  for (let i = 0; i < rawWords.length; i++) {
    const w = rawWords[i];
    if (w === 's' || w === 'm' || w === 'l' || w === 'xm') {
      // Skip "m" when preceded by "icebreaker" style men's prefix ONLY if another size is explicit?
      // Actually "M" in "Oakley Flight Deck M" IS size M, whereas "M" in "Icebreaker M 260 Tech" means Men's.
      // We include it as a candidate; the matcher lets explicit variant attributes override title tokens.
      found.push(normalizeSizeValue(w));
    }
  }

  return Array.from(new Set(found.filter(Boolean)));
}
