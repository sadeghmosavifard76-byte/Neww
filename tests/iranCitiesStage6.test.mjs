import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  prepareIranCities,
  searchIranCities,
  isKnownIranCity,
  suggestClosestIranCities,
  suggestCityFromAddress,
} from '../web/src/core/iranCitiesHelper.js';

const datasetRaw = JSON.parse(fs.readFileSync('web/data/iran-cities.json', 'utf8'));
const cities = prepareIranCities(datasetRaw);

test('Stage 6: iran-cities.json has valid attribution metadata and full Iranian cities dataset', () => {
  assert.ok(datasetRaw.meta?.sourceUrl, 'sourceUrl metadata is required');
  assert.match(datasetRaw.meta?.license || '', /MIT/i);
  assert.ok(datasetRaw.meta?.downloadedAt, 'downloadedAt metadata is required');
  assert.ok(datasetRaw.meta?.provinceCount >= 30, 'expected >= 30 provinces');
  assert.ok(cities.length >= 1000, `expected full offline dataset (>=1000 cities), got ${cities.length}`);
});

test('Stage 6: Arabic/Persian letter tolerance, typos, unknown city, and non-overwriting address suggestion', () => {
  // Arabic yeh/kaf tolerance
  const kermMatches = searchIranCities('كرمان', cities, 10);
  assert.ok(kermMatches.some((c) => c.name === 'کرمان'));

  // Known city check
  assert.equal(isKnownIranCity('تهران', cities), true);
  assert.equal(isKnownIranCity('تهران ', cities), true);

  // Unknown city & typo suggestion ("تهرا" -> "تهران")
  assert.equal(isKnownIranCity('تهرا', cities), false);
  const suggestions = suggestClosestIranCities('تهرا', cities, 4);
  assert.ok(suggestions.some((c) => c.name === 'تهران'), `Expected تهران in suggestions, got ${JSON.stringify(suggestions)}`);

  // Unknown custom city does not throw
  assert.equal(isKnownIranCity('دهکده خیالی آزمایشی', cities), false);
  assert.ok(Array.isArray(suggestClosestIranCities('دهکده خیالی آزمایشی', cities, 4)));

  // Address suggestion only suggests
  const addrSugg = suggestCityFromAddress('استان فارس، شیراز، خیابان زند، پلاک ۱۲', cities);
  assert.equal(addrSugg?.name, 'شیراز');
  assert.equal(addrSugg?.province, 'فارس');

  // Verify order form saves plain city input without calling detectCityFromAddress on submit
  const ordersSrc = fs.readFileSync('web/src/modules/orders.js', 'utf8');
  assert.match(ordersSrc, /id="of-city-dd"/);
  assert.match(ordersSrc, /id="of-city-hint"/);
  assert.doesNotMatch(ordersSrc, /const city = detectCityFromAddress\(/);
});
