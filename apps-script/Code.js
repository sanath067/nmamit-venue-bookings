/**
 * Backend of the venue booking website. It runs as a Google Apps Script that is attached to a Google Sheet.
 * The first part contains the booking rules. They don't use any Google service, so that the demo mode of the
 * website and the tests can use them too. The second part connects the rules to the Google Sheet.
 */

const TABLES = {
  Venues: ['id', 'name', 'capacity', 'location', 'notes', 'active'],
  Bookings: ['id', 'venueId', 'title', 'organiser', 'date', 'start', 'end', 'status', 'name', 'email', 'phone',
    'notes', 'reason', 'createdAt', 'decidedBy', 'decidedAt'],
};
const DEFAULT_VENUES = ['Sambhram', 'Shambhavi', 'Sadananda', 'Amphitheatre', 'Phalguni', 'Abhyuday Hall',
  'Conference Room', 'Vista Lab'];
const DEFAULT_DOMAINS = 'nmamit.in,nitte.in';

const OPENS = '07:00';
const CLOSES = '22:00';
const MAX_DAYS_AHEAD = 180;
const DAYS_OF_HISTORY = 60;
const MAX_PENDING = 10;
const SESSION_DAYS = 7;
const MAX_LOGIN_ATTEMPTS = 5;

// ---------------------------------------------------------------- Rules

function userError(message, signedOut) {
  const error = new Error(message);
  error.isUserError = true;
  error.signedOut = Boolean(signedOut);
  return error;
}

const ACTIONS = {
  signIn: { isPublic: true, run: signIn },
  adminSignIn: { isPublic: true, run: adminSignIn },
  load: { run: load },
  requestBooking: { writes: true, run: requestBooking },
  cancelBooking: { writes: true, run: cancelBooking },
  decideBooking: { writes: true, admin: true, run: decideBooking },
  saveVenue: { writes: true, admin: true, run: saveVenue },
  removeVenue: { writes: true, admin: true, run: removeVenue },
};

function handleRequest(env, request) {
  try {
    const action = Object.prototype.hasOwnProperty.call(ACTIONS, request.action) && ACTIONS[request.action];
    if (!action) throw userError('Unknown action.');
    const user = action.isPublic ? null : readSession(env, request.token);
    if (action.admin && user.role !== 'admin') throw userError('Only an admin can do this.');
    const run = () => action.run(env, request.data || {}, user);
    return { ok: true, data: action.writes ? env.lock(run) : run() };
  } catch (error) {
    if (error.isUserError) return { ok: false, error: error.message, signedOut: error.signedOut };
    env.log(error);
    return { ok: false, error: 'Something went wrong. Please try again.' };
  }
}

// ----- Sign-in

function createSession(env, user) {
  const session = Object.assign({ expires: env.now().getTime() + SESSION_DAYS * 86400000 }, user);
  const text = encodeURIComponent(JSON.stringify(session));
  return { token: `${text}.${env.sign(text)}`, user: { name: user.name, email: user.email, role: user.role } };
}

function readSession(env, token) {
  const signInAgain = userError('Please sign in again.', true);
  const parts = String(token || '').split('.');
  const signature = parts.pop();
  const text = parts.join('.');
  if (!text || !sameText(signature, env.sign(text))) throw signInAgain;
  const user = JSON.parse(decodeURIComponent(text));
  if (user.expires < env.now().getTime()) throw signInAgain;
  // An admin is signed out when the username or password changes
  if (user.role === 'admin' && !env.admins().some((admin) => sameText(user.key, adminKey(env, admin)))) throw signInAgain;
  return user;
}

function adminKey(env, admin) {
  return env.sign(`admin:${admin.username}:${admin.password}`);
}

/** Compare two texts without revealing by the time it takes how much of them is equal */
function sameText(a, b) {
  a = String(a);
  b = String(b);
  let difference = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
  return difference === 0;
}

function signIn(env, data) {
  const account = env.googleAccount(data.credential);
  if (!account) throw userError('Google sign-in failed. Please try again.');
  const email = String(account.email).toLowerCase();
  const domain = email.split('@').pop();
  if (!env.domains().includes(domain)) {
    throw userError(`Please use your college account (${env.domains().map((name) => '@' + name).join(' or ')}). ` +
      `You chose ${email}.`);
  }
  return createSession(env, { role: 'user', email, name: account.name || email.split('@')[0] });
}

function adminSignIn(env, data) {
  const username = String(data.username || '').trim();
  if (env.failedSignIns.count() >= MAX_LOGIN_ATTEMPTS) {
    throw userError('Too many failed attempts. Please wait 10 minutes.');
  }
  const admin = env.admins().find((item) => sameText(item.username, username)
    && sameText(item.password, String(data.password || '')));
  if (!admin) {
    env.failedSignIns.add();
    throw userError('The username or password is wrong.');
  }
  env.failedSignIns.clear();
  return createSession(env, { role: 'admin', name: admin.username, email: '', key: adminKey(env, admin) });
}

// ----- Bookings

function dayText(env, offset) {
  return env.localTime(new Date(env.now().getTime() + (offset || 0) * 86400000)).slice(0, 10);
}

function load(env, data, user) {
  const from = dayText(env, -DAYS_OF_HISTORY);
  const isAdmin = user.role === 'admin';
  const bookings = env.read('Bookings')
    .filter((booking) => booking.date >= from)
    .filter((booking) => isAdmin || isOwn(booking, user) || isOnCalendar(booking))
    .map((booking) => publicBooking(booking, user));
  return {
    user: { name: user.name, email: user.email, role: user.role },
    venues: env.read('Venues').map((venue) => Object.assign({}, venue, { active: venue.active !== 'no' })),
    bookings,
    today: dayText(env),
    lastDay: dayText(env, MAX_DAYS_AHEAD),
    opens: OPENS,
    closes: CLOSES,
  };
}

function isOwn(booking, user) {
  return user.role === 'user' && booking.email === user.email;
}

function isOnCalendar(booking) {
  return booking.status === 'accepted' || booking.status === 'pending';
}

/** Contact details and notes are only for the admin and for the person who made the booking */
function publicBooking(booking, user) {
  const isMine = isOwn(booking, user);
  const result = {};
  ['id', 'venueId', 'title', 'organiser', 'date', 'start', 'end', 'status'].forEach((key) => { result[key] = booking[key]; });
  if (isMine || user.role === 'admin') {
    ['name', 'email', 'phone', 'notes', 'reason', 'createdAt', 'decidedBy'].forEach((key) => { result[key] = booking[key]; });
  }
  result.isMine = isMine;
  return result;
}

function overlaps(a, b) {
  return a.venueId === b.venueId && a.date === b.date && a.start < b.end && b.start < a.end;
}

function cleanText(value, label, maxLength, required) {
  const text = String(value === undefined || value === null ? '' : value).replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim();
  if (required && !text) throw userError(`${label} is missing.`);
  if (text.length > maxLength) throw userError(`${label} is too long (at most ${maxLength} characters).`);
  return text;
}

function isDate(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

function isTime(text) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(text);
}

function requestBooking(env, data, user) {
  if (user.role !== 'user') throw userError('Please sign in with your college account to request a booking.');
  const booking = {
    id: env.newId(),
    venueId: String(data.venueId || ''),
    title: cleanText(data.title, 'Event name', 80, true),
    organiser: cleanText(data.organiser, 'Organiser', 80, true),
    date: String(data.date || ''),
    start: String(data.start || ''),
    end: String(data.end || ''),
    status: 'pending',
    name: user.name,
    email: user.email,
    phone: cleanText(data.phone, 'Phone number', 20),
    notes: cleanText(data.notes, 'Notes', 500),
    reason: '',
    createdAt: env.localTime(env.now()),
    decidedBy: '',
    decidedAt: '',
  };
  if (!isDate(booking.date)) throw userError('Please choose a date.');
  if (!isTime(booking.start) || !isTime(booking.end)) throw userError('Please choose a start and end time.');
  if (booking.end <= booking.start) throw userError('The end time must be after the start time.');
  if (booking.start < OPENS || booking.end > CLOSES) throw userError(`Venues can be booked from ${OPENS} to ${CLOSES}.`);
  if (`${booking.date} ${booking.start}` <= env.localTime(env.now()).slice(0, 16)) throw userError('This time has already passed.');
  if (booking.date > dayText(env, MAX_DAYS_AHEAD)) throw userError(`Bookings are possible up to ${MAX_DAYS_AHEAD} days ahead.`);
  if (booking.phone && !/^[+\d][\d ()-]{6,}$/.test(booking.phone)) throw userError('Please check the phone number.');

  const venue = env.read('Venues').find((item) => item.id === booking.venueId && item.active !== 'no');
  if (!venue) throw userError('Please choose a venue.');

  const bookings = env.read('Bookings');
  const taken = bookings.find((other) => other.status === 'accepted' && overlaps(other, booking));
  if (taken) throw userError(`${venue.name} is already booked from ${taken.start} to ${taken.end}.`);
  const mine = bookings.filter((other) => other.email === user.email && other.status === 'pending' && other.date >= dayText(env));
  if (mine.some((other) => overlaps(other, booking))) throw userError('You already requested this venue for this time.');
  if (mine.length >= MAX_PENDING) throw userError(`You already have ${MAX_PENDING} requests waiting for an answer.`);

  env.append('Bookings', booking);
  return publicBooking(booking, user);
}

function findBooking(env, id) {
  const booking = env.read('Bookings').find((item) => item.id === String(id));
  if (!booking) throw userError('This booking was not found.');
  return booking;
}

function cancelBooking(env, data, user) {
  const booking = findBooking(env, data.id);
  if (!isOwn(booking, user)) throw userError('You can only cancel your own bookings.');
  if (!isOnCalendar(booking)) throw userError('This booking is no longer active.');
  if (booking.date < dayText(env)) throw userError('This booking is in the past.');
  env.update('Bookings', booking.id, { status: 'cancelled' });
  return {};
}

function decideBooking(env, data, user) {
  const booking = findBooking(env, data.id);
  if (!isOnCalendar(booking)) throw userError('This booking is no longer active.');
  const decision = { decidedBy: user.name, decidedAt: env.localTime(env.now()) };

  if (data.decision === 'block') {
    env.update('Bookings', booking.id, Object.assign({ status: 'blocked', reason: cleanText(data.reason, 'Reason', 200) }, decision));
    return { alsoBlocked: 0 };
  }
  if (data.decision !== 'accept' || booking.status !== 'pending') throw userError('This request was already answered.');

  const venue = env.read('Venues').find((item) => item.id === booking.venueId && item.active !== 'no');
  if (!venue) throw userError('This venue was removed.');
  const others = env.read('Bookings').filter((other) => other.id !== booking.id && overlaps(other, booking));
  const taken = others.find((other) => other.status === 'accepted');
  if (taken) throw userError(`This time is already taken by "${taken.title}".`);

  env.update('Bookings', booking.id, Object.assign({ status: 'accepted', reason: '' }, decision));
  // Requests for the same time can't be accepted any more
  const pending = others.filter((other) => other.status === 'pending');
  pending.forEach((other) => env.update('Bookings', other.id,
    Object.assign({ status: 'blocked', reason: 'Another booking was accepted for this time.' }, decision)));
  return { alsoBlocked: pending.length };
}

// ----- Venues

function saveVenue(env, data) {
  const venues = env.read('Venues');
  const venue = {
    name: cleanText(data.name, 'Venue name', 60, true),
    capacity: cleanText(data.capacity, 'Capacity', 6),
    location: cleanText(data.location, 'Location', 80),
    notes: cleanText(data.notes, 'Notes', 200),
  };
  if (venue.capacity && !/^[1-9]\d*$/.test(venue.capacity)) throw userError('Capacity must be a whole number.');
  const isSameName = (item) => item.active !== 'no' && item.id !== data.id && item.name.toLowerCase() === venue.name.toLowerCase();
  if (venues.some(isSameName)) throw userError(`There is already a venue called ${venue.name}.`);

  if (data.id) {
    if (!venues.some((item) => item.id === data.id && item.active !== 'no')) throw userError('This venue was not found.');
    env.update('Venues', data.id, venue);
  } else {
    env.append('Venues', Object.assign({ id: env.newId(), active: 'yes' }, venue));
  }
  return {};
}

function removeVenue(env, data) {
  const venue = env.read('Venues').find((item) => item.id === data.id && item.active !== 'no');
  if (!venue) throw userError('This venue was not found.');
  const upcoming = env.read('Bookings')
    .filter((booking) => booking.venueId === venue.id && isOnCalendar(booking) && booking.date >= dayText(env));
  if (upcoming.length) {
    throw userError(`${venue.name} still has ${upcoming.length} upcoming booking${upcoming.length > 1 ? 's' : ''}. Block ${upcoming.length > 1 ? 'them' : 'it'} first.`);
  }
  env.update('Venues', venue.id, { active: 'no' }); // kept in the sheet, because old bookings refer to it
  return {};
}

// ---------------------------------------------------------------- Google Sheet

function googleEnvironment() {
  const properties = PropertiesService.getScriptProperties();
  const cache = CacheService.getScriptCache();
  const sheetOf = (table) => SpreadsheetApp.getActive().getSheetByName(table);
  // The apostrophe makes Google Sheets store the value as text and never as a formula or date
  const toCells = (table, row) => TABLES[table].map((column) => `'${row[column] === undefined ? '' : row[column]}`);
  const readRows = (table) => {
    const rows = sheetOf(table).getDataRange().getDisplayValues().slice(1);
    return rows.map((cells) => Object.fromEntries(TABLES[table].map((column, i) => [column, cells[i] || ''])));
  };

  return {
    now: () => new Date(),
    localTime: (date) => Utilities.formatDate(date, 'Asia/Kolkata', 'yyyy-MM-dd HH:mm:ss'),
    newId: () => Utilities.getUuid().slice(0, 13),
    log: (error) => console.error(error.stack || error),
    lock: (run) => {
      const lock = LockService.getScriptLock();
      if (!lock.tryLock(15000)) throw userError('The website is busy. Please try again.');
      try {
        const result = run();
        SpreadsheetApp.flush();
        return result;
      } finally {
        lock.releaseLock();
      }
    },
    sign: (text) => {
      const secret = properties.getProperty('SESSION_SECRET');
      if (!secret) throw new Error('SESSION_SECRET is missing. Run setup() first.');
      return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(text, secret, Utilities.Charset.UTF_8));
    },
    domains: () => (properties.getProperty('ALLOWED_DOMAINS') || DEFAULT_DOMAINS).toLowerCase().split(',').map((name) => name.trim()),
    admins: () => [1, 2]
      .map((i) => ({ username: properties.getProperty(`ADMIN${i}_USERNAME`), password: properties.getProperty(`ADMIN${i}_PASSWORD`) }))
      .filter((admin) => admin.username && admin.password),
    failedSignIns: {
      count: () => Number(cache.get('failedSignIns') || 0),
      add: () => cache.put('failedSignIns', String(Number(cache.get('failedSignIns') || 0) + 1), 600),
      clear: () => cache.remove('failedSignIns'),
    },
    googleAccount: (credential) => {
      const response = UrlFetchApp.fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential || '')}`,
        { muteHttpExceptions: true });
      if (response.getResponseCode() !== 200) return null;
      const account = JSON.parse(response.getContentText());
      const clientId = properties.getProperty('GOOGLE_CLIENT_ID');
      return clientId && account.aud === clientId && String(account.email_verified) === 'true' ? account : null;
    },
    read: readRows,
    append: (table, row) => sheetOf(table).appendRow(toCells(table, row)),
    update: (table, id, changes) => {
      const rows = readRows(table);
      const index = rows.findIndex((row) => row.id === id);
      if (index < 0) throw new Error(`${table} ${id} was not found`);
      sheetOf(table).getRange(index + 2, 1, 1, TABLES[table].length).setValues([toCells(table, Object.assign(rows[index], changes))]);
    },
  };
}

/** The website sends its requests here */
function doPost(event) {
  let result;
  try {
    result = handleRequest(googleEnvironment(), JSON.parse(event.postData.contents));
  } catch (error) {
    console.error(error);
    result = { ok: false, error: 'The request could not be read.' };
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return ContentService.createTextOutput('The venue booking backend is running.');
}

/** Run this once in the Apps Script editor. Running it again does not delete anything. */
function setup() {
  const spreadsheet = SpreadsheetApp.getActive();
  Object.keys(TABLES).forEach((table) => {
    const sheet = spreadsheet.getSheetByName(table) || spreadsheet.insertSheet(table);
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(TABLES[table]);
      sheet.setFrozenRows(1);
      sheet.getRange(1, 1, 1, TABLES[table].length).setFontWeight('bold');
    }
  });
  const env = googleEnvironment();
  if (!env.read('Venues').length) {
    DEFAULT_VENUES.forEach((name) => env.append('Venues', { id: env.newId(), name, active: 'yes' }));
  }
  const properties = PropertiesService.getScriptProperties();
  if (!properties.getProperty('SESSION_SECRET')) {
    properties.setProperty('SESSION_SECRET', Utilities.getUuid() + Utilities.getUuid());
  }
  const missing = ['GOOGLE_CLIENT_ID', 'ADMIN1_USERNAME', 'ADMIN1_PASSWORD'].filter((name) => !properties.getProperty(name));
  console.log(missing.length ? `The sheets are ready. Still missing in the script properties: ${missing.join(', ')}` : 'Everything is ready.');
}
