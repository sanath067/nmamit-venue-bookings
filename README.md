# NMAMIT Venue Bookings

**Live website:** https://nmamit-venue-bookings.vercel.app (sign-in needs an `@nmamit.in` account)

A website where college users see all venue bookings in one calendar and request a venue. An admin accepts or blocks each request. The data is stored in a Google Sheet.

## Features
- Shared calendar with the free and booked times of every venue
- Sign-in with a college Google account
- Booking requests, which can't overlap with accepted bookings
- Admin page to accept or block requests and to add, edit and remove venues
- Made for phones: left or right hand mode, and a button bar at the top or bottom
- Contact details are only visible to the admin and to the person who made the booking

## How it works
| Part | Files |
|---|---|
| Website (HTML, CSS, JavaScript) | `index.html`, `styles.css`, `app.js`, `config.js` |
| Backend and booking rules (Google Apps Script) | `apps-script/Code.js` |
| Tests | `tests/` |

While `API_URL` in `config.js` is empty, the website runs in **demo mode**: it needs no setup and saves the bookings only in the browser.

## Setup

### 1. Google Sheet and backend
1. Create a new Google Sheet.
2. Open **Extensions > Apps Script**, delete the example code and paste the content of `apps-script/Code.js`. Save.
3. Open **Project Settings > Script properties** and add:

   | Property | Value |
   |---|---|
   | `ADMIN1_USERNAME` | username of the first admin |
   | `ADMIN1_PASSWORD` | a long password |
   | `ADMIN2_USERNAME`, `ADMIN2_PASSWORD` | second admin (optional) |
   | `GOOGLE_CLIENT_ID` | from step 2 below |
   | `ALLOWED_DOMAINS` | optional, the email domains that can sign in, separated by commas (default: `nmamit.in`) |

4. In the editor, choose the function `setup` and click **Run**. Allow the access that it asks for. It creates the sheets `Venues` and `Bookings`.
5. Click **Deploy > New deployment > Web app**. Execute as **Me**, access for **Anyone**. Copy the web app URL.

After changing the code, use **Deploy > Manage deployments > Edit > New version**, so that the URL stays the same.

Don't write passwords in the code or in the sheet, and share the sheet only with people who may see the contact details.

### 2. Google sign-in
1. In the [Google Cloud Console](https://console.cloud.google.com/), create a project and set up the OAuth consent screen (**External**), then publish it.
2. Create an **OAuth client ID** of the type **Web application**.
3. Add the address of the website to **Authorised JavaScript origins**, for example `https://nmamit-venue-bookings.vercel.app`, without a slash at the end.
4. Copy the client ID to the script property `GOOGLE_CLIENT_ID` and to `config.js`.

### 3. Website
1. Enter `API_URL` and `GOOGLE_CLIENT_ID` in `config.js`. Both are not secret.
2. Host the folder as a static website, for example with Vercel.

## Run it locally
```bash
python -m http.server 8000
```
Open http://localhost:8000.

## Tests
```bash
node --test tests/rules.test.js tests/sheet.test.js
```
