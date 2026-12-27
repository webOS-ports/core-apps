// @@@LICENSE
//
//      Copyright (c) 2026 Herman van Hazendonk <github.com@herrie.org>
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
// http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
//
// LICENSE@@@

// Calendar on a phone (deviceInfo.tabletUi false): the body gets
// calendar-phone, which app/PhoneLayout.css hangs the narrow layout on, and
// the headers take their short forms. Needs LUNEOS_ROOT, as every Calendar
// test does.
"use strict";

const fs = require("fs");
const path = require("path");
const {describe, it} = require("node:test");
const assert = require("node:assert/strict");
const {LUNEOS_ROOT} = require("../../../tests/harness/env");
const {usePage, plain} = require("../../../tests/harness/fixtures");

const needsRoot = LUNEOS_ROOT ? {} : {skip: "set LUNEOS_ROOT to a LuneOS root filesystem"};

const PHONE = {tabletUi: false, keyboardAvailable: true};
const TABLET = {tabletUi: true, keyboardAvailable: false};

// First Launch has been shown: the app opens on its calendar views.
const LAUNCHED = {_kind: "com.palm.firstlaunch:1", appId: "com.palm.app.calendar"};

async function open(page, seed) {
	page.env.luna.db.seed(seed || []);
	page.env.launch({});
	await page.env.settle();
	return page.env.windows.find((w) => w.name === "Calendar").window;
}

// The weekday names over the month, and whether the week's dates fall back
// to their short form when the long one does not fit.
function headers(win) {
	const month = new win.calendar.month.MonthHeader();
	const week = new win.calendar.week.WeekHeader();
	const out = {
		days: plain(month.$.weekHeader.getControls().map((c) => c.content)),
		weekFits: week.$.dateHeader.fit
	};
	month.destroy();
	week.destroy();
	return out;
}

const LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

describe("Calendar on a phone", needsRoot, () => {
	const page = usePage({app: "com.palm.app.calendar", now: "2026-11-03T10:00:00", deviceInfo: PHONE});

	it("takes the phone layout on its calendar views", async () => {
		const win = await open(page, [LAUNCHED]);

		assert.ok(win.enyo.application.view instanceof win.calendar.AppView);
		assert.equal(win.Utilities.isPhone(), true);
		assert.equal(win.document.body.classList.contains("calendar-phone"), true);
		assert.deepEqual(headers(win), {days: SHORT, weekFits: true});
	});

	it("takes it on First Launch too", async () => {
		const win = await open(page);

		assert.ok(win.enyo.application.view instanceof win.calendar.FirstLaunchView);
		assert.equal(win.document.body.classList.contains("calendar-phone"), true);
	});

	it("starts the short weekday names on the first day of the week", async () => {
		const win = await open(page, [LAUNCHED]);
		const month = new win.calendar.month.MonthHeader();

		month.setStartOfWeek(1);
		assert.deepEqual(plain(month.$.weekHeader.getControls().map((c) => c.content)),
			["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
		month.destroy();
	});
});

describe("Calendar on a tablet", needsRoot, () => {
	const page = usePage({app: "com.palm.app.calendar", now: "2026-11-03T10:00:00", deviceInfo: TABLET});

	it("keeps the tablet layout", async () => {
		const win = await open(page, [LAUNCHED]);

		assert.equal(win.Utilities.isPhone(), false);
		assert.equal(win.document.body.classList.contains("calendar-phone"), false);
		assert.deepEqual(headers(win), {days: LONG, weekFits: false});
	});
});

describe("Calendar without deviceInfo.tabletUi", needsRoot, () => {
	// The harness's deviceInfo has no tabletUi, as a desktop browser has no
	// deviceInfo at all: the tablet layout.
	const page = usePage({app: "com.palm.app.calendar", now: "2026-11-03T10:00:00"});

	it("keeps the tablet layout", async () => {
		const win = await open(page, [LAUNCHED]);

		assert.equal(win.Utilities.isPhone(), false);
		assert.equal(win.document.body.classList.contains("calendar-phone"), false);
		assert.deepEqual(headers(win), {days: LONG, weekFits: false});
	});
});

describe("The calendar selectors", needsRoot, () => {
	const page = usePage({app: "com.palm.app.calendar", now: "2026-11-03T10:00:00"});

	// Without a share of the row the chosen calendar's box is 0 px wide and
	// shows neither its swatch nor its name (AppView.css).
	it("give the chosen calendar its share of the row", async () => {
		const win = await open(page, [LAUNCHED]);
		// The event form and the preferences are loaded on first use, by a
		// script element jsdom does not run here: run their sources.
		for (const src of ["edit/EditView.js", "prefs/PreferencesView.js"]) {
			win.eval(fs.readFileSync(path.join(__dirname, "../../app", src), "utf8"));
		}

		for (const kind of ["calendar.edit.CalendarSelector", "calendar.prefs.CalendarPicker"]) {
			const selector = win.enyo.create({kind});
			assert.equal(selector.$.itemContainer.hasClass("calendar-selector-item"), true, kind);
			selector.destroy();
		}
	});
});
