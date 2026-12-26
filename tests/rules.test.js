// Run with: node --test tests/rules.test.js
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const code = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.js'), 'utf8');
const { handleRequest, DEFAULT_VENUES } = new Function(`${code}; return { handleRequest, DEFAULT_VENUES };`)();

function createEnvironment() {
  const tables = { Bookings: [], Venues: DEFAULT_VENUES.map((name, i) => ({ id: `v${i}`, name, capacity: '', location: '', notes: '', active: 'yes' })) };
  let ids = 0;
  let failed = 0;
  const env = {
    time: new Date('2026-12-28T04:30:00Z'), // 10:00 in India
    adminList: [{ username: 'admin', password: 'secret-1' }],
    tables,
    now: () => env.time,
    localTime: (date) => new Date(date.getTime() + 5.5 * 3600000).toISOString().slice(0, 19).replace('T', ' '),
    newId: () => `b${++ids}`,
    log: (error) => { throw error; },
    lock: (run) => run(),
    sign: (text) => crypto.createHmac('sha256', 'test').update(text).digest('base64url'),
    domains: () => ['nmamit.in', 'nitte.in'],
    admins: () => env.adminList,
    failedSignIns: { count: () => failed, add: () => { failed++; }, clear: () => { failed = 0; } },
    googleAccount: (credential) => (credential ? { email: credential, name: 'Asha' } : null),
    read: (table) => tables[table].map((row) => ({ ...row })),
    append: (table, row) => tables[table].push({ ...row }),
    update: (table, id, changes) => Object.assign(tables[table].find((row) => row.id === id), changes),
  };
  env.call = (action, data, token) => handleRequest(env, { action, data, token });
  env.user = (email = 'asha@nmamit.in') => env.call('signIn', { credential: email }).data.token;
  env.admin = () => env.call('adminSignIn', { username: 'admin', password: 'secret-1' }).data.token;
  return env;
}

const event = (changes) => ({ venueId: 'v0', title: 'Tech talk', organiser: 'ISE', date: '2026-12-30', start: '10:00', end: '12:00', ...changes });
const fails = (result, pattern) => { assert.strictEqual(result.ok, false); assert.match(result.error, pattern); };

test('only college accounts can sign in', () => {
  const env = createEnvironment();
  assert.ok(env.call('signIn', { credential: 'A@NMAMIT.IN' }).ok);
  assert.ok(env.call('signIn', { credential: 'a@nitte.in' }).ok);
  ['a@gmail.com', 'a@nmamit.in.evil.com', 'a@xnmamit.in'].forEach((email) => fails(env.call('signIn', { credential: email }), /college account/));
  fails(env.call('signIn', {}), /failed/);
});

test('sessions can not be forged and expire', () => {
  const env = createEnvironment();
  const token = env.user();
  assert.ok(env.call('load', {}, token).ok);
  const forged = token.replace('user', 'admin');
  assert.notStrictEqual(forged, token);
  [undefined, '', 'x', '.', forged].forEach((bad) => assert.ok(env.call('load', {}, bad).signedOut));
  env.time = new Date('2027-01-05T04:30:00Z');
  assert.ok(env.call('load', {}, token).signedOut);
});

test('admin sign-in', () => {
  const env = createEnvironment();
  const token = env.admin();
  assert.strictEqual(env.call('load', {}, token).data.user.role, 'admin');
  env.adminList = [{ username: 'admin', password: 'changed' }];
  assert.ok(env.call('load', {}, token).signedOut);
  for (let i = 0; i < 5; i++) fails(env.call('adminSignIn', { username: 'admin', password: 'x' }), /wrong/);
  fails(env.call('adminSignIn', { username: 'admin', password: 'changed' }), /Too many/);
});

test('users can not use admin actions', () => {
  const env = createEnvironment();
  ['decideBooking', 'saveVenue', 'removeVenue'].forEach((action) => fails(env.call(action, {}, env.user()), /Only an admin/));
  fails(env.call('constructor', {}, env.user()), /Unknown/);
});

test('invalid requests are refused', () => {
  const env = createEnvironment();
  const token = env.user();
  const cases = [[{ title: ' ' }, /Event name/], [{ title: 'x'.repeat(81) }, /too long/], [{ date: '2026-02-30' }, /date/], [{ end: '10:00' }, /after/],
    [{ start: '06:00' }, /07:00/], [{ end: '23:00' }, /22:00/], [{ date: '2026-12-28', start: '09:00' }, /passed/], [{ date: '2028-01-01' }, /ahead/],
    [{ venueId: 'nope' }, /venue/], [{ phone: 'abc' }, /phone/], [{ start: '1' }, /start and end/]];
  cases.forEach(([changes, pattern]) => fails(env.call('requestBooking', event(changes), token), pattern));
  fails(env.call('requestBooking', event(), env.admin()), /college account/);
  assert.strictEqual(env.tables.Bookings.length, 0);
});

test('accepting a request takes the time', () => {
  const env = createEnvironment();
  const [asha, ravi, admin] = [env.user(), env.user('ravi@nmamit.in'), env.admin()];
  const first = env.call('requestBooking', event(), asha).data.id;
  fails(env.call('requestBooking', event({ start: '11:00', end: '13:00' }), asha), /already requested/);
  env.call('requestBooking', event({ start: '11:00', end: '13:00' }), ravi);
  assert.strictEqual(env.call('decideBooking', { id: first, decision: 'accept' }, admin).data.alsoBlocked, 1);
  assert.deepStrictEqual(env.tables.Bookings.map((b) => b.status), ['accepted', 'blocked']);
  fails(env.call('requestBooking', event({ start: '09:00', end: '10:30' }), ravi), /already booked/);
  assert.ok(env.call('requestBooking', event({ start: '12:00', end: '13:00' }), ravi).ok);
  assert.ok(env.call('requestBooking', event({ venueId: 'v1' }), ravi).ok);
  fails(env.call('decideBooking', { id: first, decision: 'accept' }, admin), /already answered/);
  assert.ok(env.call('decideBooking', { id: first, decision: 'block', reason: 'Exam' }, admin).ok);
  assert.ok(env.call('requestBooking', event({ start: '10:00', end: '11:00' }), ravi).ok);
});

test('contact details are private', () => {
  const env = createEnvironment();
  env.call('requestBooking', event({ phone: '+91 9000000000', notes: 'Private' }), env.user());
  const seen = (token) => env.call('load', {}, token).data.bookings[0];
  const other = seen(env.user('ravi@nmamit.in'));
  ['email', 'phone', 'notes', 'name'].forEach((key) => assert.strictEqual(other[key], undefined));
  assert.strictEqual(seen(env.user()).isMine, true);
  assert.strictEqual(seen(env.admin()).phone, '+91 9000000000');
});

test('users can only cancel their own bookings', () => {
  const env = createEnvironment();
  const id = env.call('requestBooking', event(), env.user()).data.id;
  fails(env.call('cancelBooking', { id }, env.user('ravi@nmamit.in')), /own/);
  assert.ok(env.call('cancelBooking', { id }, env.user()).ok);
  fails(env.call('cancelBooking', { id }, env.user()), /no longer active/);
  assert.strictEqual(env.call('load', {}, env.user('ravi@nmamit.in')).data.bookings.length, 0);
});

test('admins manage venues', () => {
  const env = createEnvironment();
  const admin = env.admin();
  assert.ok(env.call('saveVenue', { name: 'New Hall', capacity: '200' }, admin).ok);
  fails(env.call('saveVenue', { name: 'new hall' }, admin), /already/);
  fails(env.call('saveVenue', { name: 'Other', capacity: '-1' }, admin), /whole number/);
  assert.ok(env.call('saveVenue', { id: 'v0', name: 'Sambhram Hall' }, admin).ok);
  assert.strictEqual(env.tables.Venues[0].name, 'Sambhram Hall');
  const id = env.call('requestBooking', event(), env.user()).data.id;
  fails(env.call('removeVenue', { id: 'v0' }, admin), /upcoming/);
  env.call('decideBooking', { id, decision: 'block' }, admin);
  assert.ok(env.call('removeVenue', { id: 'v0' }, admin).ok);
  fails(env.call('requestBooking', event(), env.user()), /choose a venue/);
});
