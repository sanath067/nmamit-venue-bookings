/* Website for booking venues. The booking rules are in apps-script/Code.js. */
(() => {
  'use strict';

  const { API_URL, GOOGLE_CLIENT_ID } = window.CONFIG;
  const isDemo = !API_URL;
  const $ = (id) => document.getElementById(id);
  const main = $('main');
  const dialog = $('dialog');

  const STATUS = { accepted: 'Booked', pending: 'Waiting for admin', blocked: 'Blocked', cancelled: 'Cancelled' };

  const state = { token: null, data: null, view: 'calendar', day: null, month: null };

  // ------------------------------------------------------------ Helpers

  const store = {
    get(key) { try { return localStorage.getItem(`venues.${key}`); } catch { return null; } },
    set(key, value) { try { localStorage.setItem(`venues.${key}`, value); } catch { /* private window */ } },
    remove(key) { try { localStorage.removeItem(`venues.${key}`); } catch { /* private window */ } },
  };

  /** Create an element. Texts are always added as text, never as HTML. */
  function h(tag, props, ...children) {
    const element = document.createElement(tag);
    Object.entries(props || {}).forEach(([key, value]) => {
      if (value === undefined || value === null || value === false) return;
      if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
      else if (key === 'class') element.className = value;
      else if (key === 'value') element.value = value;
      else element.setAttribute(key, value === true ? '' : value);
    });
    element.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
    return element;
  }

  const toDate = (day) => new Date(`${day}T00:00:00Z`);
  const toDay = (date) => date.toISOString().slice(0, 10);
  const format = (day, options) => toDate(day).toLocaleDateString('en-IN', { timeZone: 'UTC', ...options });
  const longDay = (day) => format(day, { weekday: 'long', day: 'numeric', month: 'long' });
  const shortDay = (day) => format(day, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const clock = (time) => {
    const [hours, minutes] = time.split(':').map(Number);
    return `${hours % 12 || 12}${minutes ? `:${String(minutes).padStart(2, '0')}` : ''} ${hours < 12 ? 'am' : 'pm'}`;
  };
  const minutesOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  const timeOf = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  const isAdmin = () => state.data?.user.role === 'admin';
  const activeVenues = () => state.data.venues.filter((venue) => venue.active);
  const venueName = (id) => state.data.venues.find((venue) => venue.id === id)?.name || 'Removed venue';
  const byTime = (a, b) => `${a.date} ${a.start}`.localeCompare(`${b.date} ${b.start}`);
  const onCalendar = () => state.data.bookings.filter((b) => b.status === 'accepted' || b.status === 'pending');
  const badge = (status) => h('span', { class: `badge ${status}` }, STATUS[status]);

  let toastTimer;
  function toast(message, isBad) {
    const element = $('toast');
    // An open dialog covers the rest of the page, so the message has to be inside of it
    (dialog.open ? dialog : document.body).append(element);
    element.textContent = message;
    element.className = `toast show${isBad ? ' bad' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { element.className = 'toast'; }, isBad ? 7000 : 4000);
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = h('script', { src, onload: resolve, onerror: () => { script.remove(); reject(new Error('The page could not be loaded completely. Please check your connection.')); } });
      document.head.append(script);
    });
  }

  // ------------------------------------------------------------ Server

  let demoEnvironment;
  async function send(action, data) {
    let result;
    if (isDemo) {
      demoEnvironment ||= await createDemo();
      result = window.handleRequest(demoEnvironment, { action, data, token: state.token });
    } else {
      try {
        // Without a content type header, the browser can send this to Google Apps Script directly
        const response = await fetch(API_URL, { method: 'POST', body: JSON.stringify({ action, data, token: state.token }) });
        result = await response.json();
      } catch {
        throw new Error('No connection to the server. Please try again.');
      }
    }
    if (result.ok) return result.data;
    if (result.signedOut) signOut();
    throw new Error(result.error);
  }

  /** Runs the same rules as the server, but saves everything in this browser */
  async function createDemo() {
    await loadScript('apps-script/Code.js');
    const localTime = (date) => new Date(date.getTime() + 5.5 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
    const newId = () => Math.random().toString(36).slice(2, 12);
    let tables = JSON.parse(store.get('demo') || 'null');
    const save = () => store.set('demo', JSON.stringify(tables));
    if (!tables) {
      tables = { Venues: DEFAULT_VENUES.map((name) => ({ id: newId(), name, capacity: '', location: '', notes: '', active: 'yes' })), Bookings: [] };
      const example = (venue, days, start, end, title, organiser, status) => tables.Bookings.push({
        id: newId(), venueId: tables.Venues[venue].id, title, organiser, date: localTime(new Date(Date.now() + days * 86400000)).slice(0, 10), start, end, status,
        name: 'Example User', email: 'example@nmamit.in', phone: '', notes: '', reason: '', createdAt: '', decidedBy: '', decidedAt: '',
      });
      example(0, 1, '10:00', '13:00', 'Guest lecture', 'ISE Department', 'accepted');
      example(3, 1, '16:00', '19:00', 'Music night practice', 'Music Club', 'pending');
      example(6, 2, '11:00', '12:30', 'Project review', 'CSE Department', 'accepted');
      example(7, 4, '09:00', '17:00', 'Hackathon', 'Coding Club', 'pending');
      save();
    }
    let failed = 0;
    return {
      now: () => new Date(), localTime, newId, log: (error) => console.error(error), lock: (run) => run(),
      sign: (text) => `demo${[...text].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) >>> 0, 7)}`,
      domains: () => DEFAULT_DOMAINS.split(','),
      admins: () => [{ username: 'admin', password: 'demo' }],
      failedSignIns: { count: () => failed, add: () => { failed += 1; }, clear: () => { failed = 0; } },
      googleAccount: (email) => (/^[^@\s]+@[^@\s]+$/.test(email || '') ? { email } : null),
      read: (table) => tables[table].map((row) => ({ ...row })),
      append: (table, row) => { tables[table].push(Object.fromEntries(TABLES[table].map((c) => [c, String(row[c] ?? '')]))); save(); },
      update: (table, id, changes) => { Object.assign(tables[table].find((row) => row.id === id), changes); save(); },
    };
  }

  async function refresh() {
    state.data = await send('load');
    state.day ||= state.data.today;
    state.month ||= state.day.slice(0, 7);
    render();
  }

  /** Do something on the server, with the button turned off in the meantime */
  async function perform(button, action, data, message) {
    const label = button.textContent;
    button.disabled = true;
    button.textContent = 'Please wait…';
    try {
      const result = await send(action, data);
      if (dialog.open) dialog.close();
      toast(typeof message === 'function' ? message(result) : message);
      await refresh();
    } catch (error) {
      toast(error.message, true);
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  }

  // ------------------------------------------------------------ Sign-in

  async function finishSignIn(action, data) {
    try {
      const { token } = await send(action, data);
      state.token = token;
      store.set('token', token);
      state.view = 'calendar';
      $('toast').className = 'toast';
      await refresh();
    } catch (error) {
      toast(error.message, true);
    }
  }

  function signOut() {
    window.google?.accounts?.id.disableAutoSelect();
    state.token = null;
    state.data = null;
    store.remove('token');
    if (dialog.open) dialog.close();
    render();
  }

  function submitWith(run) {
    return async (event) => {
      event.preventDefault();
      const button = event.submitter || event.target.querySelector('[type=submit]');
      button.disabled = true;
      await run(Object.fromEntries(new FormData(event.target)));
      button.disabled = false;
    };
  }

  function renderSignIn() {
    const google = h('div', { class: 'google' });
    if (isDemo) {
      google.append(h('form', { class: 'stack', style: 'width:100%', onsubmit: submitWith(({ email }) => finishSignIn('signIn', { credential: email })) },
        h('label', {}, 'College email', h('input', { name: 'email', type: 'email', placeholder: 'yourname@nmamit.in', autocomplete: 'email', required: true })),
        h('button', { class: 'button primary', type: 'submit' }, 'Try the demo')));
    } else {
      google.append(h('p', { class: 'muted' }, 'Loading Google sign-in…'));
      loadScript('https://accounts.google.com/gsi/client').then(() => {
        window.google.accounts.id.initialize({ client_id: GOOGLE_CLIENT_ID, callback: ({ credential }) => finishSignIn('signIn', { credential }) });
        google.replaceChildren();
        window.google.accounts.id.renderButton(google, { theme: 'filled_blue', size: 'large', shape: 'pill', width: 280 });
      }).catch((error) => google.replaceChildren(h('p', { class: 'notice bad' }, error.message)));
    }
    main.replaceChildren(h('div', { class: 'welcome stack' },
      h('section', { class: 'card stack' },
        h('h2', {}, 'Find a free venue and book it'),
        h('p', { class: 'muted' }, 'See all bookings in one calendar, send a request, and an admin will answer it.'),
        google),
      h('details', { class: 'card' },
        h('summary', {}, 'Admin sign-in'),
        h('form', { class: 'stack', onsubmit: submitWith((data) => finishSignIn('adminSignIn', data)) },
          isDemo && h('p', { class: 'notice pending' }, 'For the demo, use admin and demo.'),
          h('label', {}, 'Username', h('input', { name: 'username', autocomplete: 'username', autocapitalize: 'none', required: true })),
          h('label', {}, 'Password', h('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true })),
          h('div', { class: 'actions' }, h('button', { class: 'button primary', type: 'submit' }, 'Sign in'))))));
  }

  // ------------------------------------------------------------ Calendar

  function renderMonth() {
    const { month, day, data } = state;
    const first = toDate(`${month}-01`);
    const count = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    const blanks = (first.getUTCDay() + 6) % 7; // the week starts on Monday
    const move = (steps) => () => {
      state.month = toDay(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + steps, 1))).slice(0, 7);
      render();
    };
    const statuses = {};
    onCalendar().forEach((booking) => { (statuses[booking.date] ||= new Set()).add(booking.status); });

    const days = Array.from({ length: count }, (_, i) => {
      const date = `${month}-${String(i + 1).padStart(2, '0')}`;
      const found = statuses[date] || new Set();
      const label = [longDay(date), found.has('accepted') && 'has bookings', found.has('pending') && 'has requests'].filter(Boolean).join(', ');
      return h('button', {
        type: 'button', 'aria-label': label, 'aria-pressed': String(date === day), 'data-day': date,
        class: `day${date < data.today ? ' past' : ''}${date === data.today ? ' today' : ''}`,
        onclick: () => { state.day = date; render(); main.querySelector(`[data-day="${date}"]`)?.focus({ preventScroll: true }); },
      }, String(i + 1), h('span', { class: 'dots' }, found.has('accepted') && h('i', { class: 'dot' }), found.has('pending') && h('i', { class: 'dot pending' })));
    });

    return h('section', { class: 'card side' },
      h('div', { class: 'month-head' },
        h('button', { class: 'button', type: 'button', 'aria-label': 'Previous month', onclick: move(-1) }, '‹'),
        h('h2', {}, format(`${month}-01`, { month: 'long', year: 'numeric' })),
        h('button', { class: 'button', type: 'button', 'aria-label': 'Next month', onclick: move(1) }, '›')),
      h('div', { class: 'month' },
        ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((name) => h('div', { class: 'weekday' }, name)),
        Array.from({ length: blanks }, () => h('span')), days),
      h('div', { class: 'legend' },
        h('span', {}, h('i', { class: 'dot' }), 'Booked'),
        h('span', {}, h('i', { class: 'dot pending' }), 'Requested'),
        day !== data.today && h('button', { class: 'button', type: 'button', onclick: () => { state.day = data.today; state.month = data.today.slice(0, 7); render(); } }, 'Go to today')));
  }

  function renderDay() {
    const { day, data } = state;
    const opens = minutesOf(data.opens);
    const length = minutesOf(data.closes) - opens;
    const canBook = !isAdmin() && day >= data.today && day <= data.lastDay;
    const bookings = onCalendar().filter((booking) => booking.date === day).sort(byTime);
    const booked = bookings.filter((booking) => booking.status === 'accepted').length;
    const venues = data.venues.filter((venue) => venue.active || bookings.some((booking) => booking.venueId === venue.id));

    return h('section', { class: 'card' },
      h('h2', {}, longDay(day)),
      h('p', { class: 'muted' }, bookings.length ? `${booked} booked, ${bookings.length - booked} requested` : 'Everything is free on this day.'),
      venues.map((venue) => {
        const own = bookings.filter((booking) => booking.venueId === venue.id);
        return h('article', { class: 'venue' },
          h('div', { class: 'row' },
            h('div', {}, h('h3', {}, venue.name),
              h('p', { class: 'muted' }, [venue.capacity && `${venue.capacity} seats`, venue.location].filter(Boolean).join(' · '))),
            canBook && venue.active && h('button', { class: 'button', type: 'button', 'aria-label': `Book ${venue.name}`, onclick: () => openBooking({ venueId: venue.id, date: day }) }, 'Book')),
          h('div', { class: 'track', 'aria-hidden': 'true' }, own.map((booking) => h('i', {
            class: booking.status,
            style: `left:${((minutesOf(booking.start) - opens) / length) * 100}%;width:${((minutesOf(booking.end) - minutesOf(booking.start)) / length) * 100}%`,
          }))),
          h('div', { class: 'scale', 'aria-hidden': 'true' }, [0, 1 / 3, 2 / 3, 1].map((part) => h('span', {}, clock(timeOf(opens + length * part))))),
          own.map((booking) => h('div', { class: 'slot' }, h('time', {}, `${clock(booking.start)} – ${clock(booking.end)}`),
            h('div', {}, `${booking.title} (${booking.organiser}) `, badge(booking.status)))));
      }));
  }

  // ------------------------------------------------------------ Bookings

  function openBooking(values) {
    const { data } = state;
    const steps = [];
    for (let t = minutesOf(data.opens); t <= minutesOf(data.closes); t += 30) steps.push(timeOf(t));
    const options = (times) => times.map((time) => h('option', { value: time }, clock(time)));
    const venue = h('select', { name: 'venueId', required: true }, h('option', { value: '' }, 'Choose a venue'),
      activeVenues().map((item) => h('option', { value: item.id }, item.name + (item.capacity ? ` (${item.capacity} seats)` : ''))));
    const date = h('input', { name: 'date', type: 'date', min: data.today, max: data.lastDay, required: true });
    const start = h('select', { name: 'start' }, options(steps.slice(0, -1)));
    const end = h('select', { name: 'end' }, options(steps.slice(1)));
    venue.value = values.venueId || '';
    date.value = values.date && values.date >= data.today && values.date <= data.lastDay ? values.date : data.today;
    start.value = '10:00';
    end.value = '11:00';
    const notice = h('p', { class: 'notice', role: 'status' });
    const submit = h('button', { class: 'button primary', type: 'submit' }, 'Send request');

    const check = () => {
      const show = (text, kind) => { notice.textContent = text; notice.className = `notice ${kind || ''}`; submit.disabled = kind === 'bad'; };
      if (end.value <= start.value) return show('The end time must be after the start time.', 'bad');
      if (!venue.value) return show('Choose a venue to see if it is free.');
      const clash = (status) => state.data.bookings.find((b) => b.status === status && b.venueId === venue.value && b.date === date.value && b.start < end.value && start.value < b.end);
      const taken = clash('accepted');
      if (taken) return show(`Already booked from ${clock(taken.start)} to ${clock(taken.end)}.`, 'bad');
      const waiting = clash('pending');
      if (waiting) return show(`Someone already requested ${clock(waiting.start)} to ${clock(waiting.end)}. You can still ask.`, 'pending');
      return show('This time is free.');
    };
    start.addEventListener('change', () => {
      // Keep at least one hour, if possible
      if (end.value <= start.value) end.value = steps[Math.min(steps.indexOf(start.value) + 2, steps.length - 1)];
    });
    const form = h('form', {
      onsubmit: (event) => {
        event.preventDefault();
        perform(submit, 'requestBooking', Object.fromEntries(new FormData(form)), 'Request sent. An admin will answer it.');
      },
      onchange: check,
    },
    h('h2', {}, 'Book a venue'),
    h('label', {}, 'Venue', venue), h('label', {}, 'Date', date),
    h('div', { class: 'pair' }, h('label', {}, 'From', start), h('label', {}, 'To', end)),
    notice,
    h('label', {}, 'Event name', h('input', { name: 'title', maxlength: 80, required: true })),
    h('label', {}, 'Club or department', h('input', { name: 'organiser', maxlength: 80, required: true })),
    h('label', {}, 'Phone number (optional)', h('input', { name: 'phone', type: 'tel', maxlength: 20, autocomplete: 'tel' })),
    h('label', {}, 'Notes for the admin (optional)', h('textarea', { name: 'notes', maxlength: 500 })),
    h('div', { class: 'actions' }, h('button', { class: 'button', type: 'button', onclick: () => dialog.close() }, 'Close'), submit));
    check();
    openDialog(form);
  }

  function openDialog(content) {
    dialog.replaceChildren(content);
    dialog.showModal();
    dialog.scrollTop = 0;
  }

  /** Ask before something is changed */
  function confirmAction({ title, text, button, reason, run }) {
    const input = reason && h('input', { maxlength: 200, placeholder: 'For example: exams on this day' });
    openDialog(h('div', { class: 'content' }, h('h2', {}, title), h('p', {}, text),
      input && h('label', {}, 'Reason (optional, the user can see it)', input),
      h('div', { class: 'actions' },
        h('button', { class: 'button', type: 'button', onclick: () => dialog.close() }, 'Go back'),
        h('button', { class: 'button danger', type: 'button', onclick: (event) => run(event.currentTarget, input ? input.value : '') }, button))));
  }

  function bookingCard(booking, buttons) {
    return h('article', { class: 'card stack' },
      h('div', { class: 'row' }, h('h2', {}, booking.title), badge(booking.status)),
      h('div', { class: 'details' },
        h('p', {}, h('strong', {}, venueName(booking.venueId))),
        h('p', {}, `${shortDay(booking.date)}, ${clock(booking.start)} – ${clock(booking.end)}`),
        h('p', { class: 'muted' }, booking.organiser),
        isAdmin() && h('p', { class: 'muted' }, [booking.name, booking.email, booking.phone].filter(Boolean).join(' · ')),
        booking.notes && h('p', { class: 'muted' }, `Notes: ${booking.notes}`),
        booking.reason && h('p', { class: 'notice bad' }, booking.reason)),
      buttons && buttons.length > 0 && h('div', { class: 'actions' }, buttons));
  }

  function renderMine() {
    const mine = state.data.bookings.filter((booking) => booking.isMine).sort(byTime);
    const upcoming = mine.filter((booking) => booking.date >= state.data.today);
    const earlier = mine.filter((booking) => booking.date < state.data.today).reverse();
    const cancel = (booking) => h('button', {
      class: 'button danger', type: 'button',
      onclick: () => confirmAction({
        title: 'Cancel this booking?', text: `${booking.title}, ${shortDay(booking.date)}`, button: 'Cancel booking',
        run: (button) => perform(button, 'cancelBooking', { id: booking.id }, 'The booking was cancelled.'),
      }),
    }, 'Cancel');
    main.replaceChildren(
      ...(upcoming.length ? upcoming.map((booking) => bookingCard(booking, ['pending', 'accepted'].includes(booking.status) ? [cancel(booking)] : []))
        : [h('div', { class: 'card empty' }, 'You have no upcoming bookings.')]),
      ...(earlier.length ? [h('h2', {}, 'Earlier'), ...earlier.map((booking) => bookingCard(booking))] : []));
  }

  // ------------------------------------------------------------ Admin

  function renderRequests() {
    const upcoming = state.data.bookings.filter((booking) => booking.date >= state.data.today).sort(byTime);
    const pending = upcoming.filter((booking) => booking.status === 'pending');
    const accepted = upcoming.filter((booking) => booking.status === 'accepted');
    const block = (booking) => h('button', {
      class: 'button danger', type: 'button',
      onclick: () => confirmAction({
        title: 'Block this booking?', text: `${booking.title} in ${venueName(booking.venueId)}, ${shortDay(booking.date)}`, button: 'Block', reason: true,
        run: (button, reason) => perform(button, 'decideBooking', { id: booking.id, decision: 'block', reason }, 'The booking was blocked.'),
      }),
    }, 'Block');
    const accept = (booking) => h('button', {
      class: 'button primary', type: 'button',
      onclick: (event) => perform(event.currentTarget, 'decideBooking', { id: booking.id, decision: 'accept' },
        ({ alsoBlocked }) => `Accepted.${alsoBlocked ? ` ${alsoBlocked} other request${alsoBlocked > 1 ? 's' : ''} for the same time ${alsoBlocked > 1 ? 'were' : 'was'} blocked.` : ''}`),
    }, 'Accept');
    main.replaceChildren(
      h('h2', {}, `Waiting for an answer (${pending.length})`),
      ...(pending.length ? pending.map((booking) => {
        const rivals = pending.filter((b) => b.id !== booking.id && b.venueId === booking.venueId && b.date === booking.date && b.start < booking.end && booking.start < b.end).length;
        const card = bookingCard(booking, [block(booking), accept(booking)]);
        if (rivals) card.querySelector('.details').append(h('p', { class: 'notice pending' }, `${rivals} other request${rivals > 1 ? 's' : ''} for this time. Accepting this one blocks the other${rivals > 1 ? 's' : ''}.`));
        return card;
      }) : [h('div', { class: 'card empty' }, 'No requests are waiting.')]),
      h('h2', {}, `Accepted (${accepted.length})`),
      ...(accepted.length ? accepted.map((booking) => bookingCard(booking, [block(booking)])) : [h('div', { class: 'card empty' }, 'No upcoming bookings.')]));
  }

  function openVenue(venue = {}) {
    const submit = h('button', { class: 'button primary', type: 'submit' }, 'Save');
    const form = h('form', {
      onsubmit: (event) => {
        event.preventDefault();
        perform(submit, 'saveVenue', { id: venue.id, ...Object.fromEntries(new FormData(form)) }, 'The venue was saved.');
      },
    },
    h('h2', {}, venue.id ? 'Edit venue' : 'Add a venue'),
    h('label', {}, 'Name', h('input', { name: 'name', maxlength: 60, value: venue.name || '', required: true })),
    h('label', {}, 'Seats (optional)', h('input', { name: 'capacity', type: 'number', min: 1, max: 999999, value: venue.capacity || '' })),
    h('label', {}, 'Location (optional)', h('input', { name: 'location', maxlength: 80, value: venue.location || '' })),
    h('label', {}, 'Notes (optional)', h('input', { name: 'notes', maxlength: 200, value: venue.notes || '' })),
    h('div', { class: 'actions' }, h('button', { class: 'button', type: 'button', onclick: () => dialog.close() }, 'Close'), submit));
    openDialog(form);
  }

  function renderVenues() {
    main.replaceChildren(
      h('div', { class: 'row' }, h('h2', {}, `Venues (${activeVenues().length})`)),
      ...activeVenues().map((venue) => h('article', { class: 'card stack' },
        h('div', { class: 'details' }, h('h2', {}, venue.name),
          h('p', { class: 'muted' }, [venue.capacity ? `${venue.capacity} seats` : 'Seats not set', venue.location, venue.notes].filter(Boolean).join(' · '))),
        h('div', { class: 'actions' },
          h('button', {
            class: 'button danger', type: 'button',
            onclick: () => confirmAction({
              title: `Remove ${venue.name}?`, text: 'It can no longer be booked. Old bookings are kept.', button: 'Remove',
              run: (button) => perform(button, 'removeVenue', { id: venue.id }, 'The venue was removed.'),
            }),
          }, 'Remove'),
          h('button', { class: 'button', type: 'button', onclick: () => openVenue(venue) }, 'Edit')))));
  }

  // ------------------------------------------------------------ Settings

  function applySettings() {
    document.body.dataset.hand = store.get('hand') === 'left' ? 'left' : 'right';
    document.body.dataset.bar = store.get('bar') === 'top' ? 'top' : 'bottom';
  }

  function openSettings() {
    const { user } = state.data;
    const choice = (name, title, options) => h('fieldset', {}, h('legend', {}, title), h('div', { class: 'choice' },
      options.map(([value, label]) => h('label', {}, h('input', {
        type: 'radio', name, value, checked: document.body.dataset[name] === value,
        onchange: () => { store.set(name, value); applySettings(); },
      }), h('span', {}, label)))));
    openDialog(h('div', { class: 'content' },
      h('div', {}, h('h2', {}, user.name), h('p', { class: 'muted' }, user.role === 'admin' ? 'Admin' : user.email)),
      choice('hand', 'Which hand do you use?', [['left', 'Left hand'], ['right', 'Right hand']]),
      choice('bar', 'Where should the button bar be?', [['top', 'Top'], ['bottom', 'Bottom']]),
      h('div', { class: 'actions' },
        h('button', { class: 'button danger', type: 'button', onclick: signOut }, 'Sign out'),
        h('button', { class: 'button primary', type: 'button', onclick: () => dialog.close() }, 'Done'))));
  }

  // ------------------------------------------------------------ Page

  const VIEWS = {
    calendar: { label: 'Calendar', icon: '📅', render: () => main.replaceChildren(h('div', { class: 'calendar-page' }, renderMonth(), renderDay())) },
    mine: { label: 'My bookings', icon: '🎟️', role: 'user', render: renderMine },
    requests: { label: 'Requests', icon: '📥', role: 'admin', render: renderRequests },
    venues: { label: 'Venues', icon: '🏛️', role: 'admin', render: renderVenues },
  };

  function render() {
    const { data } = state;
    document.body.classList.toggle('signed-in', Boolean(data));
    $('bar').hidden = !data;
    $('account').hidden = !data;
    $('book').hidden = !data || (isAdmin() && state.view !== 'venues');
    if (!data) { renderSignIn(); return; }

    $('account').textContent = `⚙ ${data.user.name}`;
    $('account').setAttribute('aria-label', `Settings for ${data.user.name}`);
    $('book').textContent = isAdmin() ? '＋ Add a venue' : '＋ Book a venue';
    const waiting = isAdmin() ? data.bookings.filter((b) => b.status === 'pending' && b.date >= data.today).length : 0;
    $('bar').replaceChildren(
      ...Object.entries(VIEWS).filter(([, view]) => !view.role || view.role === data.user.role).map(([key, view]) => h('button', {
        type: 'button', 'aria-current': state.view === key && 'page', onclick: () => { state.view = key; render(); window.scrollTo(0, 0); refreshQuietly(); },
      }, h('span', { class: 'icon', 'aria-hidden': 'true' }, view.icon), view.label, key === 'requests' && waiting > 0 && h('span', { class: 'count' }, String(waiting)))),
      h('button', { type: 'button', onclick: openSettings }, h('span', { class: 'icon', 'aria-hidden': 'true' }, '⚙️'), 'Settings'));
    VIEWS[state.view].render();
  }

  let lastRefresh = 0;
  async function refreshQuietly() {
    if (!state.token || dialog.open || Date.now() - lastRefresh < 15000) return;
    lastRefresh = Date.now();
    try {
      const data = await send('load');
      if (state.token && !dialog.open) { state.data = data; render(); }
    } catch { /* the page keeps showing the last known bookings */ }
  }

  applySettings();
  $('demo').hidden = !isDemo;
  $('account').addEventListener('click', openSettings);
  $('book').addEventListener('click', () => (isAdmin() ? openVenue() : openBooking({ date: state.day })));
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => document.body.append($('toast')));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshQuietly(); });

  state.token = store.get('token');
  if (state.token) {
    main.replaceChildren(h('p', { class: 'empty' }, 'Loading the calendar…'));
    refresh().catch((error) => {
      if (state.token) {
        main.replaceChildren(h('div', { class: 'card empty stack' }, h('p', {}, error.message),
          h('button', { class: 'button primary', type: 'button', onclick: () => location.reload() }, 'Try again')));
      } else toast(error.message, true);
    });
  } else render();
})();
