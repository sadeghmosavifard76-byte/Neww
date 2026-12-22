import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  LOADER_VIDEO_WEBM_SRC,
  LOADER_VIDEO_SRC,
  LOADER_POSTER_WEBP_SRC,
  LOADER_POSTER_SRC,
  renderVideoLoaderHtml,
} from '../web/src/ui/loader.js';

test('Transparent video loader assets exist in web/assets/ and reusable loader emits valid HTML', () => {
  assert.ok(fs.existsSync('web/assets/loading.webm'), 'web/assets/loading.webm must exist');
  assert.ok(fs.existsSync('web/assets/loading.mp4'), 'web/assets/loading.mp4 must exist');
  assert.ok(fs.existsSync('web/assets/loading-poster.webp'), 'web/assets/loading-poster.webp must exist');
  assert.ok(fs.existsSync('web/assets/loading-poster.jpg'), 'web/assets/loading-poster.jpg must exist');
  assert.equal(LOADER_VIDEO_WEBM_SRC, './assets/loading.webm');
  assert.equal(LOADER_VIDEO_SRC, './assets/loading.mp4');
  assert.equal(LOADER_POSTER_WEBP_SRC, './assets/loading-poster.webp');
  assert.equal(LOADER_POSTER_SRC, './assets/loading-poster.jpg');

  const html = renderVideoLoaderHtml({ size: 'md', label: 'در حال بارگذاری...' });
  assert.match(html, /emp-vloader is-md/);
  assert.match(html, /loading\.webm/);
  assert.match(html, /loading\.mp4/);
  assert.match(html, /loading-poster\.webp/);
  assert.match(html, /muted loop playsinline autoplay/);
  assert.match(html, /در حال بارگذاری\.\.\./);

  // Entry/boot splash in index.html uses the original golden spinner (not the video loader)
  const idx = fs.readFileSync('web/index.html', 'utf8');
  assert.match(idx, /brand-splash-spinner/);
  assert.doesNotMatch(idx, /loading\.mp4/);
  assert.doesNotMatch(idx, /loading\.webm/);
});
