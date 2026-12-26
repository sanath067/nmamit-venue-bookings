// Runs the backend with a simulated Google Sheet. Run with: node --test tests/sheet.test.js
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const code = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.js'), 'utf8');

function createGoogle(properties) {
  const sheets = {};
  const createSheet = (name) => {
    const rows = [];
    sheets[name] = {
      rows,
      getLastRow: () => rows.length,
      appendRow: (cells) => rows.push([...cells]),
      setFrozenRows() {},
      getDataRange: () => ({ getDisplayValues: () => rows.map((cells) => cells.map((cell) => String(cell).replace(/^'/, ''))) }),
      getRange: (row, column, height, width) => ({
        setFontWeight() {},
        setValues: ([cells]) => { assert.strictEqual(cells.length, width); rows[row - 1] = [...cells]; },
      }),
    };
    return sheets[name];
  };
  const cache = {};
  const services = {
    SpreadsheetApp: { getActive: () => ({ getSheetByName: (name) => sheets[name] || null, insertSheet: createSheet }), flush() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key) => properties[key] || null, setProperty: (key, value) => { properties[key] = value; } }) },
    CacheService: { getScriptCache: () => ({ get: (key) => cache[key] || null, put: (key, value) => { cache[key] = value; }, remove: (key) => { delete cache[key]; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Utilities: {
      Charset: { UTF_8: 'utf8' },
      getUuid: () => crypto.randomUUID(),
      formatDate: (date) => new Date(date.getTime() + 5.5 * 3600000).toISOString().slice(0, 19).replace('T', ' '),
      computeHmacSha256Signature: (text, key) => crypto.createHmac('sha256', key).update(text).digest(),
      base64EncodeWebSafe: (bytes) => bytes.toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    },
    UrlFetchApp: {
      fetch: (url) => {
        const [email, aud] = decodeURIComponent(url.split('id_token=')[1]).split('|');
        return { getResponseCode: () => (aud ? 200 : 400), getContentText: () => JSON.stringify({ email, aud, email_verified: 'true', name: 'Āsha' }) };
      },
    },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (text) => ({ text, setMimeType() { return this; } }) },
    console: { log() {}, error(error) { throw error; } },
  };
  const api = new Function(...Object.keys(services), `${code}; return { doPost, setup };`)(...Object.values(services));
  const call = (action, data, token) => JSON.parse(api.doPost({ postData: { contents: JSON.stringify({ action, data, token }) } }).text);
  return { ...api, call, sheets };
}

test('the backend works with the sheet', () => {
  const google = createGoogle({ GOOGLE_CLIENT_ID: 'client', ADMIN1_USERNAME: 'admin', ADMIN1_PASSWORD: 'pass' });
  google.setup();
  google.setup(); // running it again changes nothing
  assert.strictEqual(google.sheets.Venues.rows.length, 9);

  assert.strictEqual(google.call('signIn', { credential: 'a@nmamit.in|other-website' }).ok, false);
  assert.strictEqual(google.call('signIn', { credential: 'bad' }).ok, false);
  assert.match(google.call('signIn', { credential: 'a@nitte.in|client' }).error, /college account/);
  const user = google.call('signIn', { credential: 'a@nmamit.in|client' }).data.token;
  const admin = google.call('adminSignIn', { username: 'admin', password: 'pass' }).data.token;
  const { venues, today } = google.call('load', {}, user).data;
  const date = new Date(Date.parse(today) + 3 * 86400000).toISOString().slice(0, 10);

  const request = { venueId: venues[0].id, title: '=1+1', organiser: "'ISE", date, start: '10:00', end: '11:00' };
  const { id } = google.call('requestBooking', request, user).data;
  assert.ok(google.sheets.Bookings.rows[1].every((cell) => cell.startsWith("'")), 'cells are text, not formulas');
  assert.ok(google.call('decideBooking', { id, decision: 'accept' }, admin).ok);
  const saved = google.call('load', {}, user).data.bookings[0];
  assert.deepStrictEqual([saved.title, saved.organiser, saved.status, saved.date, saved.start], ['=1+1', "'ISE", 'accepted', date, '10:00']);
  assert.strictEqual(google.sheets.Bookings.rows.length, 2);
});
