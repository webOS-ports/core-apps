// @@@LICENSE
//
//      Copyright (c) 2027 Herman van Hazendonk <github.com@herrie.org>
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

// Email: what a write to a mail account sets off.
//
// The transports write to the com.palm.mail.account record all day - a retry
// count, an error, a token, a sync key - and each write is an "accounts
// changed" to the app. On a Q25 with four accounts that was every six
// minutes, and each time the app read all its mail again in pages of 40 and
// made every folder list anew, with a db8 watch for the unread count of each
// of a hundred folders: 5400 lines on the console and 8856 in db8's log in
// under twelve hours.
"use strict";

const {describe, it} = require("node:test");
const assert = require("node:assert/strict");
const {usePage, imapAccount} = require("../fixtures");

const LUNEOS_ROOT = process.env.LUNEOS_ROOT;
const needsRoot = LUNEOS_ROOT ? {} : {skip: "set LUNEOS_ROOT to a LuneOS root filesystem"};

// The mail card's errors that are not about this: Mail.checkList's no-layout
// logging (jsdom does no layout), as in phone-layout.test.js.
const NO_LAYOUT = /^(Detected 0-size list component: .*|   mailList height: 0|Scheduling recovery\.|Clearing pending recovery attempt\.)$/;
const otherErrors = (page) => page.env.errors.splice(0).filter((e) => !NO_LAYOUT.test(e));

const MAILS = 85; // three pages of 40
const FOLDERS = ["inbox", "sent", "drafts", "trash", "archive"];

// What the change processors log of their ordinary work.
const ROUTINE = /_someLoaded|_loadComplete|Processing all|EmailProcessor: Processing|commitBatchedWrites|reprocessing emails/;

function seedMailbox(db) {
	db.seed(imapAccount("acct1", "Work", {_id: "acct1-mail"}));
	db.seed(imapAccount("acct2", "Home", {_id: "acct2-mail"}));
	for (const account of ["acct1", "acct2"]) {
		db.seed(FOLDERS.map((f, i) => ({_kind: "com.palm.folder:1", _id: account + "-" + f, accountId: account,
			displayName: f, sortKey: "0" + i, favorite: f === "inbox"})));
	}
	const mails = [];
	for (let i = 0; i < MAILS; i++) {
		mails.push({_kind: "com.palm.email:1", _id: "mail" + i, folderId: "acct1-inbox", subject: "Mail " + i,
			from: {name: "Sender", addr: "sender@example.org"}, timestamp: 1000 + i, initialRev: 1,
			flags: {read: i % 2 === 0, flagged: false, replied: false},
			parts: [{type: "body", mimeType: "text/plain", path: "/tmp/mail" + i + ".txt"}]});
	}
	db.seed(mails);
}

// mojomail is another service: its write is not an answer to the page.
async function writes(page, object) {
	page.env.luna.db.handle("merge", {objects: [object]});
	await page.env.settle();
}

// The finds for all mail that the change processor has sent (batch of finds on the email kind).
const emailReads = (env) => env.luna.callsTo("luna://com.palm.db/batch")
	.filter((c) => JSON.stringify(c.payload || c.params || c).includes("EmailProcessorRev")).length;

const routine = (env) => env.logs.filter((l) => ROUTINE.test(l));

describe("Email when a transport writes to a mail account", () => {
	const page = usePage({stubWindows: true});

	async function startHeadless() {
		seedMailbox(page.env.luna.db);
		page.env.launch({launchedAtBoot: true});
		await page.env.settle();
	}

	it("reads all mail once at start, in pages", async () => {
		await startHeadless();
		assert.ok(emailReads(page.env) >= 3, "85 mails are three pages of 40: " + emailReads(page.env));
	});

	it("does not read all mail again for a retry count, an error or a token", async () => {
		await startHeadless();
		const before = emailReads(page.env);

		await writes(page, {_id: "acct1-mail", retry: {count: 1, interval: 60}});
		await writes(page, {_id: "acct1-mail", retry: {count: 2, interval: 120}, error: {errorCode: 1}});
		await writes(page, {_id: "acct2-mail", accessToken: "t2", tokenExpiry: 2});
		await writes(page, {_id: "acct1-mail", retry: null, error: null});

		assert.equal(emailReads(page.env), before);
	});

	it("reads all mail again when an account gets another inbox", async () => {
		await startHeadless();
		const before = emailReads(page.env);

		await writes(page, {_id: "acct1-mail", inboxFolderId: "acct1-archive"});

		assert.ok(emailReads(page.env) >= before + 3, "read again in three pages: " + before + " -> " + emailReads(page.env));
		// and the mail that was in the inbox is no longer within one
		assert.equal(page.env.luna.db.get("_id", "mail0").withinInbox, false);
	});

	it("reads all mail again when an account with an inbox is added", async () => {
		await startHeadless();
		const before = emailReads(page.env);

		page.env.luna.db.handle("put", {objects: imapAccount("acct3", "Third", {_id: "acct3-mail"})});
		await page.env.settle();

		assert.ok(emailReads(page.env) > before);
	});

	it("logs nothing of its ordinary work", async () => {
		await startHeadless();
		await writes(page, {_id: "acct1-mail", inboxFolderId: "acct1-archive"});
		assert.deepEqual(routine(page.env), []);
	});

	it("logs its work when logging is turned on", async () => {
		await startHeadless();
		const processor = page.env.enyo.application.emailProcessor.processor;
		processor.loggingEnabled = true;

		await writes(page, {_id: "acct1-mail", inboxFolderId: "acct1-archive"});

		const lines = routine(page.env);
		assert.ok(lines.some((l) => /Inboxes changed, reprocessing emails/.test(l)), lines.join("\n"));
		assert.ok(lines.some((l) => /_someLoaded: got 40 changed com\.palm\.email:1/.test(l)), lines.join("\n"));
		assert.ok(lines.some((l) => /EmailProcessor: Processing 40 emails/.test(l)), lines.join("\n"));
		assert.ok(lines.some((l) => /_loadComplete: Collected \d+ changed and 0 deleted objects/.test(l)), lines.join("\n"));
		assert.ok(lines.some((l) => /commitBatchedWrites: sending \d+ writes/.test(l)), lines.join("\n"));
	});

	it("logs a failure whether logging is on or not", async () => {
		await startHeadless();
		const processor = page.env.enyo.application.emailProcessor.processor;
		assert.equal(processor.loggingEnabled, false);

		processor._loadFailed({returnValue: false, errorText: "db: kind not registered"});

		assert.ok(page.env.logs.some((l) => /ChangeProcessor com\.palm\.email:1: load failed:db: kind not registered/.test(l)));
	});
});

describe("EmailProcessor.sameInboxes", () => {
	const page = usePage({stubWindows: true});

	it("compares two sets of inbox folders", async () => {
		page.env.launch({launchedAtBoot: true});
		await page.env.settle();
		const same = page.env.enyo.EmailApp ? page.env.enyo.EmailApp.EmailProcessor.sameInboxes
			: page.env.window.EmailApp.EmailProcessor.sameInboxes;

		assert.equal(same({}, {}), true);
		assert.equal(same({a: true, b: true}, {b: true, a: true}), true);
		assert.equal(same({a: true}, {b: true}), false);
		assert.equal(same({a: true}, {a: true, b: true}), false);
		assert.equal(same({a: true, b: true}, {a: true}), false);
		assert.equal(same(undefined, {}), false, "not calculated yet is not the same");
		assert.equal(same({}, undefined), false);
	});
});

describe("Email's account list when a transport writes to a mail account", needsRoot, () => {
	const page = usePage();

	async function openMailCard() {
		seedMailbox(page.env.luna.db);
		page.env.launch({});
		await page.env.settle();
		const app = page.env.enyo.application.mailApp;
		app.selectViewByName("slidingPane", true);
		app.$.slidingPane.selectViewImmediate(app.$.mailSliding);
		await page.env.settle();
		return app.$.accounts;
	}

	const folderLists = (accounts) => accounts.$.accountsList.getControls();
	const captions = (accounts) => Array.from(folderLists(accounts), (f) => f.$.header.getCaption());
	// The watched finds for a folder's unread count (limit 0, flags.read false) sent so far.
	const unreadWatches = (env) => env.luna.callsTo("luna://com.palm.db/find")
		.filter((c) => /"flags\.read"/.test(JSON.stringify(c)) && /"limit":0/.test(JSON.stringify(c))).length;

	it("shows a folder list for favourites and for each account", async () => {
		const accounts = await openMailCard();
		assert.deepEqual(captions(accounts), ["Favorites", "Work", "Home"]);
		assert.ok(unreadWatches(page.env) >= 2 * FOLDERS.length, "an unread count is watched for each folder");
		assert.deepEqual(otherErrors(page), []);
	});

	it("keeps its folder lists, and their watches, for a retry count, an error or a token", async () => {
		const accounts = await openMailCard();
		const lists = folderLists(accounts).slice();
		const watches = unreadWatches(page.env);

		await writes(page, {_id: "acct1-mail", retry: {count: 1, interval: 60}});
		await writes(page, {_id: "acct2-mail", accessToken: "t2", tokenExpiry: 2});
		await writes(page, {_id: "acct1-mail", retry: null, error: null});

		const now = folderLists(accounts);
		assert.equal(now.length, lists.length);
		// assert.ok, not assert.equal: for a failed comparison of two components node prints both,
		// each with the whole page behind it, and the test runs out of memory instead of failing.
		now.forEach((list, i) => assert.ok(list === lists[i], "folder list " + i + " is the one it was"));
		assert.equal(unreadWatches(page.env), watches, "no unread count is asked for again");
		assert.deepEqual(otherErrors(page), []);
	});

	it("makes the lists anew when an account is renamed", async () => {
		const accounts = await openMailCard();
		const lists = folderLists(accounts).slice();

		await writes(page, {_id: "acct1", alias: "Office"});

		assert.deepEqual(captions(accounts), ["Favorites", "Office", "Home"]);
		assert.ok(folderLists(accounts)[1] !== lists[1], "the folder list of the account is a new one");
		assert.deepEqual(otherErrors(page), []);
	});

	it("makes the lists anew when an account gets another inbox", async () => {
		const accounts = await openMailCard();
		const lists = folderLists(accounts).slice();

		await writes(page, {_id: "acct1-mail", inboxFolderId: "acct1-archive"});

		assert.deepEqual(captions(accounts), ["Favorites", "Work", "Home"]);
		assert.ok(folderLists(accounts)[1] !== lists[1], "the folder list of the account is a new one");
		assert.deepEqual(otherErrors(page), []);
	});

	it("makes the lists anew when an account is added, and when one goes", async () => {
		const accounts = await openMailCard();

		page.env.luna.db.handle("put", {objects: imapAccount("acct3", "Third", {_id: "acct3-mail"})});
		await page.env.settle();
		assert.deepEqual(captions(accounts), ["Favorites", "Work", "Home", "Third"]);

		page.env.luna.db.handle("del", {ids: ["acct2"]});
		await page.env.settle();
		assert.deepEqual(captions(accounts), ["Favorites", "Work", "Third"]);
		assert.deepEqual(otherErrors(page), []);
	});
});
