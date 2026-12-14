function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const SHARED_CSS = `
  :root {
    color-scheme: light dark;
    --bg: #f4f7fb;
    --surface: #ffffff;
    --surface-alt: #eef3f9;
    --text: #0f172a;
    --muted: #475569;
    --border: #cbd5e1;
    --accent: #0369a1;
    --accent-hover: #075985;
    --accent-text: #ffffff;
    --good: #15803d;
    --good-bg: #dcfce7;
    --warn: #b45309;
    --warn-bg: #fef3c7;
    --danger: #b91c1c;
    --danger-bg: #fee2e2;
    --radius: 12px;
  }

  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0b1220;
      --surface: #131c2e;
      --surface-alt: #1a263d;
      --text: #f1f5f9;
      --muted: #94a3b8;
      --border: #2b3b55;
      --accent: #38bdf8;
      --accent-hover: #0ea5e9;
      --accent-text: #082f49;
      --good: #4ade80;
      --good-bg: #14532d;
      --warn: #fbbf24;
      --warn-bg: #451a03;
      --danger: #f87171;
      --danger-bg: #450a0a;
    }
  }

  *, *::before, *::after {
    box-sizing: border-box;
  }

  body {
    margin: 0;
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    line-height: 1.5;
    background: var(--bg);
    color: var(--text);
    padding: env(safe-area-inset-top) 1rem env(safe-area-inset-bottom);
  }

  .container {
    max-width: 1040px;
    margin-inline: auto;
    padding-block: 1.25rem 3rem;
  }

  header.topbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    margin-block-end: 1.25rem;
  }

  header.topbar h1 {
    font-size: 1.4rem;
    margin: 0;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  button, .btn {
    font: inherit;
    font-size: max(1rem, 1em);
    min-height: 48px;
    padding: 0.6rem 1rem;
    border-radius: 10px;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.4rem;
    text-decoration: none;
    transition: background 0.15s ease, border-color 0.15s ease;
  }

  button.primary, .btn.primary {
    background: var(--accent);
    color: var(--accent-text);
    border-color: var(--accent);
    font-weight: 600;
  }

  button.primary:hover, .btn.primary:hover {
    background: var(--accent-hover);
  }

  button.danger {
    color: var(--danger);
    border-color: var(--danger);
  }

  button:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  button:focus-visible, input:focus-visible, a:focus-visible, .table-wrapper:focus-visible {
    outline: 3px solid var(--accent);
    outline-offset: 2px;
  }

  .card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 1rem;
    margin-block-end: 1.25rem;
  }

  .status-banner {
    min-height: 1.5rem;
    margin-block-end: 1rem;
    padding: 0.65rem 0.9rem;
    border-radius: 10px;
    background: var(--surface-alt);
    border: 1px solid var(--border);
    font-size: 0.95rem;
  }

  .status-banner[hidden] {
    display: none;
  }

  .table-wrapper {
    overflow: auto;
    max-inline-size: 100%;
    container-type: inline-size;
    border-radius: var(--radius);
    border: 1px solid var(--border);
    background: var(--surface);
  }

  table {
    width: 100%;
    border-collapse: separate;
    border-spacing: 0;
    --label-2: "Sizes";
    --label-3: "Best Price";
    --label-4: "Store";
    --label-5: "Target";
    --label-6: "Actions";
  }

  th, td {
    padding: 0.75rem 0.85rem;
    text-align: left;
    border-bottom: 1px solid var(--border);
    vertical-align: middle;
  }

  thead th {
    position: sticky;
    inset-block-start: 0;
    z-index: 1;
    background: var(--surface-alt);
    font-weight: 600;
    font-size: 0.9rem;
    color: var(--muted);
  }

  tbody th {
    font-weight: 600;
    background: var(--surface);
  }

  .badge {
    display: inline-block;
    padding: 0.2rem 0.5rem;
    border-radius: 999px;
    font-size: 0.8rem;
    font-weight: 600;
    background: var(--surface-alt);
  }

  .badge.good {
    background: var(--good-bg);
    color: var(--good);
  }

  .badge.warn {
    background: var(--warn-bg);
    color: var(--warn);
  }

  .muted {
    color: var(--muted);
    font-size: 0.88rem;
  }

  .row-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }

  .row-actions button {
    min-height: 40px;
    padding: 0.35rem 0.65rem;
    font-size: 0.9rem;
  }

  @container (width < 640px) {
    table, thead, tbody, tr, th, td {
      display: block;
    }

    thead {
      display: none;
    }

    tbody tr {
      margin-block-end: 0.85rem;
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: hidden;
      background: var(--surface);
    }

    tbody th {
      position: sticky;
      inset-block-start: 0;
      z-index: 2;
      background: var(--surface-alt);
      border-bottom: 1px solid var(--border);
    }

    td {
      border-bottom: 1px solid var(--border);
    }

    td:last-child {
      border-bottom: 0;
    }

    td:nth-child(2)::before { content: var(--label-2) ": "; font-weight: 600; color: var(--muted); }
    td:nth-child(3)::before { content: var(--label-3) ": "; font-weight: 600; color: var(--muted); }
    td:nth-child(4)::before { content: var(--label-4) ": "; font-weight: 600; color: var(--muted); }
    td:nth-child(5)::before { content: var(--label-5) ": "; font-weight: 600; color: var(--muted); }
    td:nth-child(6)::before { content: var(--label-6) ": "; font-weight: 600; color: var(--muted); display: block; margin-bottom: 0.35rem; }
  }

  dialog {
    width: min(520px, calc(100vw - 2rem));
    max-height: 90dvh;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
    color: var(--text);
    padding: 1.25rem;
  }

  dialog:modal {
    overscroll-behavior: contain;
  }

  dialog::backdrop {
    background: rgba(15, 23, 42, 0.6);
    backdrop-filter: blur(2px);
    overflow: hidden;
    overscroll-behavior: contain;
  }

  .dialog-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    margin-block-end: 1rem;
  }

  .dialog-header h1, .dialog-header h2 {
    margin: 0;
    font-size: 1.2rem;
  }

  .form-field {
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
    margin-block-end: 1rem;
  }

  .form-field label {
    font-weight: 600;
    font-size: 0.95rem;
  }

  input[type="text"], input[type="password"], input[type="number"] {
    font: inherit;
    font-size: max(1rem, 1em);
    min-height: 48px;
    padding: 0.65rem 0.75rem;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--text);
    width: 100%;
  }

  input:user-invalid {
    border-color: var(--danger);
  }

  .dialog-footer {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
    margin-block-start: 1.25rem;
  }

  .runs-list {
    list-style: none;
    padding: 0;
    margin: 0;
    display: grid;
    gap: 0.5rem;
  }

  .runs-list li {
    padding: 0.6rem 0.8rem;
    border-radius: 8px;
    background: var(--surface-alt);
    font-size: 0.9rem;
  }
`;

export function renderLoginHtml(title: string): string {
  const safeTitle = escapeHtml(title);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sign in — ${safeTitle}</title>
  <style>${SHARED_CSS}</style>
</head>
<body>
  <main class="container" style="max-width: 440px; padding-block-start: 4rem;">
    <section class="card">
      <h1 style="margin-top: 0;">${safeTitle}</h1>
      <p class="muted">Enter your passphrase to view your ski gear watchlist and trigger price checks.</p>
      <div id="login-status" class="status-banner" role="status" aria-live="polite" hidden></div>
      <form id="login-form" method="POST" action="/api/login">
        <div class="form-field">
          <label for="passphrase">Passphrase</label>
          <div style="display: flex; gap: 0.4rem;">
            <input
              id="passphrase"
              name="passphrase"
              type="password"
              autocomplete="current-password"
              required
              autofocus
            >
            <button type="button" id="toggle-pw" aria-pressed="false" aria-label="Show passphrase">Show</button>
          </div>
        </div>
        <button type="submit" class="primary" style="width: 100%;">Sign in</button>
      </form>
    </section>
  </main>
  <script>
    const form = document.getElementById('login-form');
    const pw = document.getElementById('passphrase');
    const toggle = document.getElementById('toggle-pw');
    const statusBox = document.getElementById('login-status');

    toggle.addEventListener('click', () => {
      const showing = pw.type === 'text';
      pw.type = showing ? 'password' : 'text';
      toggle.setAttribute('aria-pressed', String(!showing));
      toggle.textContent = showing ? 'Show' : 'Hide';
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      statusBox.hidden = true;
      const btn = form.querySelector('button[type="submit"]');
      btn.disabled = true;
      try {
        const res = await fetch('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passphrase: pw.value })
        });
        if (res.ok) {
          window.location.href = '/';
          return;
        }
        const data = await res.json().catch(() => ({}));
        statusBox.textContent = data.error || 'Invalid passphrase.';
        statusBox.hidden = false;
        pw.focus();
      } catch {
        statusBox.textContent = 'Network error while signing in.';
        statusBox.hidden = false;
      } finally {
        btn.disabled = false;
      }
    });
  </script>
</body>
</html>`;
}

export function renderDashboardHtml(title: string): string {
  const safeTitle = escapeHtml(title);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${safeTitle}</title>
  <style>${SHARED_CSS}</style>
</head>
<body>
  <div class="container">
    <header class="topbar">
      <div>
        <h1>${safeTitle}</h1>
        <p class="muted" style="margin: 0.15rem 0 0;">Swedish &amp; Nordic stores • Exact size in stock • SEK</p>
      </div>
      <div class="actions">
        <button type="button" id="add-btn" class="primary">+ Add Product</button>
        <button type="button" id="check-now-btn">Check Now</button>
        <button type="button" id="test-notify-btn">Test Push</button>
        <button type="button" id="logout-btn">Sign out</button>
      </div>
    </header>

    <div id="status-banner" class="status-banner" role="status" aria-live="polite" hidden></div>

    <main>
      <section aria-labelledby="watchlist-heading" style="margin-block-end: 1.5rem;">
        <h2 id="watchlist-heading" style="font-size: 1.1rem; margin-block: 0 0.65rem;">Watchlist &amp; Best Prices</h2>
        <div tabindex="0" role="region" aria-labelledby="watchlist-heading" class="table-wrapper">
          <table>
            <thead>
              <tr>
                <th>Product</th>
                <th>Sizes</th>
                <th>Best Price (SEK)</th>
                <th>Store</th>
                <th>Target</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody id="products-tbody">
              <tr><td colspan="6" class="muted">Loading watchlist…</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <section class="card" aria-labelledby="runs-heading">
        <h2 id="runs-heading" style="font-size: 1.05rem; margin-block: 0 0.65rem;">Recent Price Checks (4h Cron &amp; Manual)</h2>
        <ul id="runs-list" class="runs-list">
          <li class="muted">Loading runs…</li>
        </ul>
      </section>
    </main>
  </div>

  <!-- Add/Edit Product Modal -->
  <dialog id="product-dialog" closedby="any" aria-labelledby="product-dialog-title">
    <div class="dialog-header">
      <h1 id="product-dialog-title">Add Product</h1>
      <button type="button" id="product-dialog-close" aria-label="Close dialog">✕</button>
    </div>
    <form id="product-form">
      <input type="hidden" id="prod-id" name="id">
      <div class="form-field">
        <label for="prod-brand">Brand *</label>
        <input id="prod-brand" name="brand" type="text" required placeholder="e.g. Icebreaker" autofocus>
      </div>
      <div class="form-field">
        <label for="prod-name">Display Name *</label>
        <input id="prod-name" name="name" type="text" required placeholder="e.g. 260 Tech Merino Base Layer">
      </div>
      <div class="form-field">
        <label for="prod-keywords">Model / Search Keywords *</label>
        <input id="prod-keywords" name="modelKeywords" type="text" required placeholder="e.g. 260 tech ls half zip merino">
      </div>
      <div class="form-field">
        <label for="prod-sizes">Desired Sizes (comma-separated) *</label>
        <input id="prod-sizes" name="sizes" type="text" required placeholder="e.g. M, L">
      </div>
      <div class="form-field">
        <label for="prod-neg">Negative Keywords (optional)</label>
        <input id="prod-neg" name="negativeKeywords" type="text" placeholder="e.g. kids junior women">
      </div>
      <div class="form-field">
        <label for="prod-target">Target Price SEK (optional)</label>
        <input id="prod-target" name="targetPriceSek" type="number" min="1" step="1" inputmode="numeric" placeholder="e.g. 900">
      </div>
      <div class="dialog-footer">
        <button type="button" id="product-cancel-btn">Cancel</button>
        <button type="submit" class="primary">Save Product</button>
      </div>
    </form>
  </dialog>

  <!-- Offers & History Modal -->
  <dialog id="history-dialog" closedby="any" aria-labelledby="history-dialog-title">
    <div class="dialog-header">
      <h1 id="history-dialog-title">Offers &amp; Price History</h1>
      <button type="button" id="history-dialog-close" aria-label="Close dialog" autofocus>✕</button>
    </div>
    <div id="history-dialog-body">Loading…</div>
  </dialog>

  <!-- Delete Confirmation Modal -->
  <dialog id="delete-dialog" closedby="any" aria-labelledby="delete-dialog-title">
    <h1 id="delete-dialog-title" style="margin-top: 0; font-size: 1.15rem;">Delete this product?</h1>
    <p id="delete-dialog-desc" class="muted"></p>
    <form method="dialog" class="dialog-footer">
      <button value="cancel" autofocus>Cancel</button>
      <button value="delete" class="danger">Delete</button>
    </form>
  </dialog>

  <script>
    const tbody = document.getElementById('products-tbody');
    const runsList = document.getElementById('runs-list');
    const statusBanner = document.getElementById('status-banner');
    const productDialog = document.getElementById('product-dialog');
    const productForm = document.getElementById('product-form');
    const historyDialog = document.getElementById('history-dialog');
    const deleteDialog = document.getElementById('delete-dialog');

    let cachedProducts = [];
    let pendingDeleteId = null;

    function showStatus(msg) {
      statusBanner.textContent = msg;
      statusBanner.hidden = false;
    }

    // Light-dismiss fallback for browsers without closedby="any" (e.g. Safari)
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const isOutside = (e, dlg) => {
        const r = dlg.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      for (const dlg of document.querySelectorAll('dialog[closedby="any"]')) {
        let pressedOutside = false;
        dlg.addEventListener('pointerdown', (e) => { pressedOutside = isOutside(e, dlg); });
        dlg.addEventListener('pointerup', (e) => {
          if (pressedOutside && isOutside(e, dlg)) dlg.close();
        });
      }
    }

    function esc(str) {
      const div = document.createElement('div');
      div.textContent = String(str ?? '');
      return div.innerHTML;
    }

    async function loadDashboard() {
      try {
        const res = await fetch('/api/products');
        if (res.status === 401) {
          window.location.href = '/';
          return;
        }
        const data = await res.json();
        cachedProducts = data.products || [];
        renderProducts(cachedProducts);
        renderRuns(data.runs || []);
      } catch {
        showStatus('Failed to load dashboard data.');
      }
    }

    function renderProducts(products) {
      if (products.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="muted">No products yet. Click "+ Add Product" to start tracking ski gear.</td></tr>';
        return;
      }

      tbody.innerHTML = products.map((p) => {
        const best = p.bestOffer;
        let priceHtml = '<span class="muted">Pending check</span>';
        let storeHtml = '<span class="muted">—</span>';

        if (best) {
          const total = Math.round(best.total_sek);
          const isTargetHit = p.targetPriceSek && total <= p.targetPriceSek;
          const badgeClass = isTargetHit ? 'badge good' : 'badge';
          let delta = '';
          if (p.previousBestSek) {
            const diff = Math.round(total - p.previousBestSek);
            if (diff < 0) delta = ' <span class="badge good">↓' + Math.abs(diff) + '</span>';
            else if (diff > 0) delta = ' <span class="badge warn">↑' + diff + '</span>';
          }
          priceHtml = '<span class="' + badgeClass + '">' + total + ' SEK</span>' + delta +
            '<div class="muted">Size ' + esc(best.matched_size) + '</div>';
          storeHtml = '<a href="' + esc(best.url) + '" target="_blank" rel="noopener noreferrer">' +
            esc(best.store_name) + ' (' + esc(best.store_country) + ')</a>';
        }

        const targetHtml = p.targetPriceSek ? Math.round(p.targetPriceSek) + ' SEK' : '<span class="muted">—</span>';

        return '<tr>' +
          '<th><div>' + esc(p.brand) + ' ' + esc(p.name) + '</div><div class="muted">' + esc(p.modelKeywords) + '</div></th>' +
          '<td>' + esc(p.sizes.join(', ')) + '</td>' +
          '<td>' + priceHtml + '</td>' +
          '<td>' + storeHtml + '</td>' +
          '<td>' + targetHtml + '</td>' +
          '<td><div class="row-actions">' +
            '<button type="button" data-action="history" data-id="' + p.id + '">Offers</button>' +
            '<button type="button" data-action="edit" data-id="' + p.id + '">Edit</button>' +
            '<button type="button" class="danger" data-action="delete" data-id="' + p.id + '">Delete</button>' +
          '</div></td>' +
        '</tr>';
      }).join('');
    }

    function renderRuns(runs) {
      if (runs.length === 0) {
        runsList.innerHTML = '<li class="muted">No price checks recorded yet.</li>';
        return;
      }
      runsList.innerHTML = runs.map((r) => {
        const badge = r.status === 'completed' ? 'good' : (r.status === 'failed' ? 'warn' : '');
        return '<li><strong>#' + r.id + '</strong> (' + esc(r.trigger_source) + ') ' +
          '<span class="badge ' + badge + '">' + esc(r.status) + '</span> ' +
          '<span class="muted">' + esc(r.started_at) + '</span>' +
          (r.summary_text ? '<div class="muted" style="margin-top:0.25rem;">' + esc(r.summary_text) + '</div>' : '') +
          (r.error_message ? '<div style="color:var(--danger);margin-top:0.25rem;">' + esc(r.error_message) + '</div>' : '') +
        '</li>';
      }).join('');
    }

    document.getElementById('add-btn').addEventListener('click', () => {
      document.getElementById('product-dialog-title').textContent = 'Add Product';
      productForm.reset();
      document.getElementById('prod-id').value = '';
      productDialog.showModal();
    });

    document.getElementById('product-dialog-close').addEventListener('click', () => productDialog.close());
    document.getElementById('product-cancel-btn').addEventListener('click', () => productDialog.close());
    document.getElementById('history-dialog-close').addEventListener('click', () => historyDialog.close());

    productForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = document.getElementById('prod-id').value;
      const payload = {
        brand: document.getElementById('prod-brand').value,
        name: document.getElementById('prod-name').value,
        modelKeywords: document.getElementById('prod-keywords').value,
        sizes: document.getElementById('prod-sizes').value,
        negativeKeywords: document.getElementById('prod-neg').value,
        targetPriceSek: document.getElementById('prod-target').value || null,
      };
      const url = id ? '/api/products/' + id : '/api/products';
      const method = id ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        productDialog.close();
        showStatus(id ? 'Product updated.' : 'Product added to watchlist.');
        await loadDashboard();
      } else {
        const err = await res.json().catch(() => ({}));
        showStatus(err.error || 'Failed to save product.');
      }
    });

    tbody.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const id = Number(btn.dataset.id);
      const action = btn.dataset.action;
      const prod = cachedProducts.find((p) => p.id === id);
      if (!prod) return;

      if (action === 'edit') {
        document.getElementById('product-dialog-title').textContent = 'Edit Product';
        document.getElementById('prod-id').value = String(prod.id);
        document.getElementById('prod-brand').value = prod.brand;
        document.getElementById('prod-name').value = prod.name;
        document.getElementById('prod-keywords').value = prod.modelKeywords;
        document.getElementById('prod-sizes').value = prod.sizes.join(', ');
        document.getElementById('prod-neg').value = prod.negativeKeywords || '';
        document.getElementById('prod-target').value = prod.targetPriceSek ?? '';
        productDialog.showModal();
      } else if (action === 'delete') {
        pendingDeleteId = id;
        document.getElementById('delete-dialog-desc').textContent = prod.brand + ' ' + prod.name;
        deleteDialog.showModal();
      } else if (action === 'history') {
        document.getElementById('history-dialog-title').textContent = prod.brand + ' ' + prod.name;
        const body = document.getElementById('history-dialog-body');
        body.innerHTML = 'Loading…';
        historyDialog.showModal();
        const res = await fetch('/api/products/' + id + '/history');
        const data = await res.json();
        const offersHtml = (data.offers || []).length
          ? '<ul>' + data.offers.map((o) =>
              '<li><a href="' + esc(o.url) + '" target="_blank" rel="noopener noreferrer">' +
              esc(o.store_name) + ' (' + esc(o.store_country) + ')</a> — <strong>' +
              Math.round(o.total_sek) + ' SEK</strong> (Size ' + esc(o.matched_size) + ')</li>'
            ).join('') + '</ul>'
          : '<p class="muted">No in-stock offers captured yet.</p>';
        const histHtml = (data.history || []).length
          ? '<ul>' + data.history.map((h) =>
              '<li>' + esc(h.recorded_at) + ': <strong>' + Math.round(h.best_total_sek) +
              ' SEK</strong> @ ' + esc(h.best_store) + ' (' + esc(h.matched_size) + ')</li>'
            ).join('') + '</ul>'
          : '<p class="muted">No history yet.</p>';
        body.innerHTML = '<h3>Latest In-Stock Offers</h3>' + offersHtml + '<h3>Price History</h3>' + histHtml;
      }
    });

    deleteDialog.addEventListener('close', async () => {
      const choice = deleteDialog.returnValue;
      deleteDialog.returnValue = '';
      if (choice === 'delete' && pendingDeleteId !== null) {
        const res = await fetch('/api/products/' + pendingDeleteId, { method: 'DELETE' });
        if (res.ok) {
          showStatus('Product deleted.');
          await loadDashboard();
        }
      }
      pendingDeleteId = null;
    });

    document.getElementById('check-now-btn').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      showStatus('Dispatching GitHub Actions Playwright scraper…');
      try {
        const res = await fetch('/api/check-now', { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          showStatus('Price check #' + data.runId + ' started! You will receive an ntfy push notification when it finishes.');
          await loadDashboard();
        } else {
          showStatus(data.error || 'Failed to trigger price check.');
        }
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('test-notify-btn').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      showStatus('Sending test push to ntfy.sh…');
      try {
        const res = await fetch('/api/test-notify', { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          showStatus('Test notification sent! Check your iPhone ntfy app.');
        } else {
          showStatus('Push failed: ' + (data.error || res.status));
        }
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('logout-btn').addEventListener('click', async () => {
      await fetch('/api/logout', { method: 'POST' });
      window.location.href = '/';
    });

    loadDashboard();
  </script>
</body>
</html>`;
}
