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

// Calendar: the note in an event's details. An Exchange meeting's note shows
// as text with named links, and a tap on one is handed to the system, which
// picks the app. Needs LUNEOS_ROOT, as every Calendar test that loads the app
// does.
"use strict";

const {describe, it} = require("node:test");
const assert = require("node:assert/strict");
const {LUNEOS_ROOT} = require("../../../tests/harness/env");
const {usePage, plain} = require("../../../tests/harness/fixtures");

const needsRoot = LUNEOS_ROOT ? {} : {skip: "set LUNEOS_ROOT to a LuneOS root filesystem"};
const LAUNCHED = {_kind: "com.palm.firstlaunch:1", appId: "com.palm.app.calendar"};
const MEETING = "https://teams.microsoft.com/l/meetup-join/19%3ameeting_AbC%40thread.v2/0?context=%7b%22Tid%22%3a%221%22%7d";

describe("The note in an event's details", needsRoot, () => {
	const page = usePage({app: "com.palm.app.calendar", now: "2026-11-03T10:00:00"});

	async function details(note) {
		page.env.luna.db.seed([LAUNCHED]);
		page.env.launch({});
		await page.env.settle();
		const win = page.env.windows.find((w) => w.name === "Calendar").window;
		const host = win.enyo.create({kind: "Control", components: [{name: "view", kind: "calendar.edit.DetailView"}]});
		host.renderInto(win.document.body.appendChild(win.document.createElement("div")));
		const start = new Date("2026-11-04T10:00:00").getTime();
		host.$.view.setEvent(new win.CalendarEvent({
			subject: "Review", dtstart: start, dtend: start + 3600000, note: note
		}));
		await page.env.settle();
		return {win, view: host.$.view, node: host.$.view.$.note.hasNode()};
	}

	it("shows an Exchange meeting's note as text with named links", async () => {
		const {view, node} = await details(
			"Agenda\r\n" + "_".repeat(80) + "\r\nJoin: https://teams.microsoft.com/meet/123?p=xYz\r\n" +
			"Need help?<https://aka.ms/JoinTeamsMeeting?omkt=en-US> | System reference<" + MEETING + ">\r\n");

		assert.equal(view.$.noteContainer.getShowing(), true);
		assert.equal(node.textContent,
			"AgendaJoin: https://teams.microsoft.com/meet/123?p=xYzNeed help? | System reference");
		assert.deepEqual(plain(Array.from(node.querySelectorAll("a")).map((a) => a.getAttribute("href"))),
			[MEETING, "https://aka.ms/JoinTeamsMeeting?omkt=en-US", MEETING]);
		assert.equal(node.querySelectorAll("hr").length, 1);
	});

	it("shows the text of a note that is stored as HTML", async () => {
		const {node} = await details("<html><head><style>p { margin: 0 }</style></head><body><p>Bring <b>laptop</b></p>" +
			"<p><a href=\"https://example.org/doc\">Agenda</a></p></body></html>");

		assert.equal(node.textContent, "Bring laptopAgenda");
		assert.equal(node.querySelector("a").getAttribute("href"), "https://example.org/doc");
		assert.equal(node.querySelector("b"), null);
	});

	it("hides the row of a note that holds no text", async () => {
		const {view} = await details("<html><body><div class=\"PlainText\">&nbsp;</div></body></html>");

		assert.equal(view.$.noteContainer.getShowing(), false);
	});

	it("hands a tapped link to the system instead of leaving the app", async () => {
		const {win, node} = await details("Docs<https://example.org/doc?a=1&b=2>");
		const before = win.location.href;

		const click = new win.MouseEvent("click", {bubbles: true, cancelable: true});
		node.querySelector("a").dispatchEvent(click);
		await page.env.settle();

		assert.equal(click.defaultPrevented, true);
		assert.equal(win.location.href, before);
		assert.deepEqual(plain(page.env.luna.callsTo("luna://com.palm.applicationManager/open").map((c) => c.payload)),
			[{target: "https://example.org/doc?a=1&b=2"}]);
	});
});
