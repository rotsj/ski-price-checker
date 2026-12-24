// Use the same criteria for search results, redirects and D1 refresh URLs.
// Block literal addresses, local names, comparison pages and ad networks.
const nonRetailer = /(?:^|\.)(?:prisjakt|pricerunner|google|googleadservices|googleusercontent|doubleclick|tradedoubler|awin1|adtraction|partner-ads|youtube|facebook|instagram|reddit)\./;

export function isRetailerUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const host = url.hostname;
    return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      /^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) &&
      !/\.(?:localhost|local|internal|lan|home|invalid|arpa)$/.test(host) &&
      !nonRetailer.test(host);
  } catch {
    return false;
  }
}
