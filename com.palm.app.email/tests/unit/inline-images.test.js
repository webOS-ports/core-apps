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

// Email: a message's inline images. The body refers to them as
// "cid:<content id>"; each is a part of the email with that contentId and,
// once the mail service has downloaded it, a path. The HtmlView turns the
// references into the files, MessageDisplay downloads the parts the body
// refers to (within limits), and an image that arrives goes into the body
// on show without loading it again.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const {describe, it} = require("node:test");
const assert = require("node:assert/strict");
const {LUNEOS_ROOT} = require("../../../tests/harness/env");
const {usePage, imapAccount, plain} = require("../fixtures");

const needsRoot = LUNEOS_ROOT ? {} : {skip: "set LUNEOS_ROOT to a LuneOS root filesystem"};

// The mail card's errors that are not about this (jsdom does no layout).
const NO_LAYOUT = /^(Detected 0-size list component: .*|   mailList height: 0|Scheduling recovery\.|Clearing pending recovery attempt\.)$/;

const INBOX = "acct1-inbox";
const DOWNLOAD = "palm://com.palm.imap/downloadAttachment";
const KB = 1024, MB = 1024 * 1024;

// An inline part as mojomail-eas stores it: no path until it is downloaded,
// and octet-stream whatever it is.
function inlinePart(id, contentId, extra = {}) {
	return Object.assign({_id: id, type: "inline", contentId, name: "image.png", mimeType: "application/octet-stream",
		estimatedSize: 20 * KB, path: ""}, extra);
}

function message(id, parts, extra = {}) {
	return Object.assign({_kind: "com.palm.email:1", _id: id, folderId: INBOX, subject: "Pictures",
		from: {name: "Sender", addr: "sender@example.org"}, to: [{addr: "me@example.org", type: "to"}],
		timestamp: Date.now(), flags: {read: true},
		parts: [{_id: id + "-body", type: "body", mimeType: "text/html", path: "/bodies/" + id + ".html"}].concat(parts)}, extra);
}

const img = (cid) => "<img src=\"cid:" + cid + "\">";

describe("Email's inline images", needsRoot, () => {
	const page = usePage({deviceInfo: {tabletUi: false, keyboardAvailable: false}});
	const luna = () => page.env.luna;

	// The bodies on "disk", by path, and how often each was read.
	let bodies, reads;

	async function openMailCard() {
		luna().db.seed(imapAccount("acct1", "Work"));
		luna().db.seed([{_kind: "com.palm.folder:1", _id: INBOX, accountId: "acct1", displayName: "Inbox"}]);
		page.env.launch({});
		await page.env.settle();
		const app = page.env.enyo.application.mailApp;
		const win = page.env.windows.find((w) => w.name === "mail").window;
		app.selectViewByName("slidingPane", true);
		app.$.slidingPane.selectViewImmediate(app.$.mailSliding);
		bodies = new Map();
		reads = [];
		win.palmGetResource = (file) => {
			reads.push(file);
			return bodies.get(file) || "";
		};
		const pane = app.$.body, display = pane.$.messageLoader;
		return {app, win, pane, display, view: display.$.body};
	}

	// Stores the message with its body and opens it in the message pane.
	async function show(card, msg, html) {
		bodies.set(msg.parts[0].path, html);
		luna().db.seed([msg]);
		card.pane.setMessage(JSON.parse(JSON.stringify(msg)));
		await page.env.settle();
	}

	const requested = () => luna().callsTo(DOWNLOAD).map((c) => c.payload.partId);

	// The mail service answers the download of a part.
	async function answer(partId, response) {
		for (const call of luna().callsTo(DOWNLOAD).filter((c) => c.payload.partId === partId)) {
			luna().deliver(call.bridge, response);
		}
		await page.env.settle();
	}
	const downloaded = (partId, file) => answer(partId, {returnValue: true, bytesDownloaded: 100, totalBytes: 100, path: file});

	const images = (view) => [...view.wrapperNode.querySelectorAll("img")].map((n) => n.getAttribute("src"));
	const waiting = (view) => [...view.wrapperNode.querySelectorAll("img[data-inline-cid]")].length;
	const isPlaceholder = (src) => /^data:image\/gif;base64,/.test(src);

	function otherErrors() {
		return page.env.errors.splice(0).filter((e) => !NO_LAYOUT.test(e));
	}

	describe("in the body's html", () => {
		// sanitizeHtml on its own: what loadPage puts into the page.
		async function sanitizer(parts, allowRemote) {
			const card = await openMailCard();
			card.view.setAllowRemoteContent(!!allowRemote);
			card.view.setInlineParts(parts);
			card.view.cidRefs = [];
			return card.view;
		}

		it("puts the part's file where the body says cid:, however either side writes the id", async () => {
			const view = await sanitizer([
				inlinePart("p1", "<Logo.PNG@01DB1234.ABCD>", {path: "/var/lib/mojomail-eas/bodies/1/att_1.png"}),
				inlinePart("p2", "pic 2@example.org", {path: "/var/lib/mojomail-eas/bodies/1/att 2 (b)'#.png"}),
				inlinePart("p3", "%3Cangle@x%3E", {path: "/a/3.png"}),
				inlinePart("p4", "listed@x", {type: "attachment", path: "/a/4.png"}),
				// not URL-encoded, for all its %
				inlinePart("p5", "<50%Off@X>", {path: "/a/5.png"}),
				// a path that is a url already
				inlinePart("p6", "six@x", {path: "file:///a/6%20\"six\".png"})
			]);
			const html = view.sanitizeHtml("<p>Hi</p>" +
				"<img width=\"20\" src=\"cid:logo.png@01db1234.abcd\" alt=\"logo\">" +
				"<img src='CID:pic%202%40example.org'>" +
				"<img src=cid:angle@x>" +
				"<img src=\" cid:Listed@X \">" +
				"<img src=\"cid:50%off@x\">" +
				"<img src=\"cid:six@x\">");

			assert.equal(html, "<p>Hi</p>" +
				"<img width=\"20\" src=\"file:///var/lib/mojomail-eas/bodies/1/att_1.png\" alt=\"logo\">" +
				"<img src=\"file:///var/lib/mojomail-eas/bodies/1/att%202%20%28b%29%27%23.png\">" +
				"<img src=\"file:///a/3.png\">" +
				"<img src=\"file:///a/4.png\">" +
				"<img src=\"file:///a/5.png\">" +
				"<img src=\"file:///a/6%20%22six%22.png\">");
			assert.deepEqual(plain(view.getPendingInlineParts()), []);
		});

		it("leaves a transparent placeholder, with its id, for a part that is not downloaded", async () => {
			const view = await sanitizer([inlinePart("p1", "one@x"), inlinePart("p2", "two@x", {path: "/a/2.png"})]);
			const html = view.sanitizeHtml(
				"<img src=\"cid:one@x\" width=\"40\" height=\"30\">" + img("two@x") + img("nosuchpart@x") +
				"<img data-inline-cid=\"two@x\" src=\"data:image/png;base64,AAAA\">");
			view.$.wrapper.setContent(html);
			view.cidDomCurrent = true;
			const nodes = [...view.wrapperNode.querySelectorAll("img")];

			assert.ok(isPlaceholder(nodes[0].getAttribute("src")), "not a broken image");
			assert.equal(nodes[0].getAttribute("data-inline-cid"), "one@x");
			assert.equal(nodes[0].getAttribute("width"), "40", "the room the mail gives it stays");
			assert.equal(nodes[1].getAttribute("src"), "file:///a/2.png");
			assert.equal(nodes[1].hasAttribute("data-inline-cid"), false);
			assert.ok(isPlaceholder(nodes[2].getAttribute("src")), "an id no part has");
			// What the mail itself says of the attribute is not believed:
			// this image is not one to fill in.
			assert.equal(nodes[3].hasAttribute("data-inline-cid"), false);
			assert.equal(nodes[3].getAttribute("src"), "data:image/png;base64,AAAA");

			assert.deepEqual(plain(view.getPendingInlineParts()).map((p) => p._id), ["p1"]);
			assert.doesNotMatch(html, /cid:one@x/, "no cid: url is left for the page to fetch");
		});

		it("maps background attributes and css urls as well", async () => {
			const view = await sanitizer([
				inlinePart("p1", "bg@x", {path: "/a/bg.png"}),
				inlinePart("p2", "cell@x", {path: "/a/cell.png"}),
				inlinePart("p3", "later@x")
			]);
			const html = view.sanitizeHtml(
				"<style>.hero { background-image: url(cid:bg@x); } .late { background: url('cid:later@x') }</style>" +
				"<table background=\"cid:cell@x\"><tr>" +
				"<td style=\"background: #fff url('cid:bg@x') no-repeat\">a</td>" +
				"<td style=\"background:url(&quot;cid:BG@x&quot;)\">b</td>" +
				"<td background='cid:later@x' style='background-image:url(cid:later@x)'>c</td></tr></table>");

			assert.match(html, /\.divhtmlview-wrapper \.hero \{ background-image: url\("?file:\/\/\/a\/bg\.png"?\); \}/);
			assert.match(html, /<table background="file:\/\/\/a\/cell\.png">/);
			assert.match(html, /<td style="background: #fff url\('file:\/\/\/a\/bg\.png'\) no-repeat">/);
			assert.match(html, /<td style="background:url\(&quot;file:\/\/\/a\/bg\.png&quot;\)">/);
			// Not downloaded: left as they are (css and backgrounds show
			// nothing for a url they cannot load), to be filled in later.
			assert.match(html, /<td background='cid:later@x' style='background-image:url\(cid:later@x\)'>/);
			assert.match(html, /\.late \{ background: url\("?cid:later@x"?\)/);
			assert.deepEqual(plain(view.getPendingInlineParts()).map((p) => p._id), ["p3"]);
		});

		it("leaves a mail without cid: references as it is", async () => {
			const view = await sanitizer([inlinePart("p1", "one@x", {path: "/a/1.png"})], true);
			const mail = "<div style=\"color:red\"><p>cid:one@x is how it is written</p>" +
				"<a href=\"https://example.org/?a=1&amp;b=2\">link</a>" +
				"<img src=\"https://example.org/a.png\" alt=\"a\"><img src=\"data:image/png;base64,AAAA\"></div>";

			view.remoteContentWasBlocked = false;
			assert.equal(view.sanitizeHtml(mail), mail);
			assert.deepEqual(plain(view.getPendingInlineParts()), []);
			assert.equal(view.wasRemoteContentBlocked(), false);
		});

		it("keeps remote images out until they are allowed, whatever the inline ones do", async () => {
			const view = await sanitizer([inlinePart("p1", "one@x", {path: "/a/1.png"})]);
			const mail = "<img src=\"http://example.org/pixel.gif\" width=\"1\">" + img("one@x") + "<img src=\"HTTPS://example.org/b.png\">";

			view.remoteContentWasBlocked = false;
			assert.equal(view.sanitizeHtml(mail), "<img  width=\"1\"><img src=\"file:///a/1.png\"><img >");
			assert.equal(view.wasRemoteContentBlocked(), true);

			view.setAllowRemoteContent(true);
			view.remoteContentWasBlocked = false;
			assert.equal(view.sanitizeHtml(mail),
				"<img src=\"http://example.org/pixel.gif\" width=\"1\"><img src=\"file:///a/1.png\"><img src=\"HTTPS://example.org/b.png\">");
			assert.equal(view.wasRemoteContentBlocked(), false);
		});

		it("gives the old sanitizer's url mapper the same file", async () => {
			// mapUrl looked the id up without "cid:" in a map keyed with it.
			const view = await sanitizer([inlinePart("p1", "<One@X>", {path: "/a/1.png"}), inlinePart("p2", "two@x")]);
			assert.equal(view.mapUrl("cid:ONE@x", "img", "src"), "/a/1.png");
			assert.equal(view.mapUrl("cid:two@x", "img", "src"), "");
			assert.equal(view.mapUrl("cid:nosuch@x", "img", "src"), "");
		});
	});

	describe("downloading what the body shows", () => {
		it("asks for the parts the body refers to, and only those", async () => {
			const card = await openMailCard();
			await show(card, message("m1", [
				inlinePart("p1", "<one@x>"),
				inlinePart("p2", "two@x", {path: "/a/2.png"}),
				inlinePart("p3", "unreferenced@x"),
				{_id: "p4", type: "attachment", name: "report.pdf", mimeType: "application/pdf", estimatedSize: 9 * KB, path: ""},
				inlinePart("p5", "five@x")
			]), "<p>Hi</p>" + img("five@x") + img("ONE@x") + img("two@x") + img("five@x"));

			assert.deepEqual(requested(), ["p5", "p1"], "in the body's order, each once");
			assert.deepEqual(plain(luna().callsTo(DOWNLOAD)[0].payload),
				{accountId: "acct1", folderId: INBOX, emailId: "m1", partId: "p5", subscribe: true});
			assert.deepEqual(images(card.view).map((s) => isPlaceholder(s) ? "placeholder" : s),
				["placeholder", "placeholder", "file:///a/2.png", "placeholder"]);
			assert.deepEqual(otherErrors(), []);
		});

		it("asks for nothing when a message is only in the list, or has no inline references", async () => {
			const card = await openMailCard();
			luna().db.seed([message("listed", [inlinePart("p1", "one@x")])]);
			await page.env.settle();
			assert.deepEqual(requested(), [], "a mail that is not opened");

			await show(card, message("m2", [inlinePart("p2", "two@x")]), "<p>No pictures here</p>");
			assert.deepEqual(requested(), []);

			await show(card, message("m3", [inlinePart("p3", "three@x")], {
				parts: [{_id: "m3-body", type: "body", mimeType: "text/plain", path: "/bodies/m3.txt"}, inlinePart("p3", "three@x")]
			}), "<img src=\"cid:three@x\"> in plain text is text");
			assert.deepEqual(requested(), []);
			assert.deepEqual(otherErrors(), []);
		});

		it("leaves out a part over the limit for one, and stops at the limit for a message", async () => {
			const card = await openMailCard();
			const d = card.display;
			assert.deepEqual([d.INLINE_AUTO_MAX_PART_BYTES, d.INLINE_AUTO_MAX_TOTAL_BYTES, d.INLINE_AUTO_MAX_PARTS, d.INLINE_AUTO_CONCURRENT],
				[2 * MB, 8 * MB, 40, 4]);

			const ids = (parts) => plain(d.selectInlineDownloads(parts)).map((p) => p._id);
			const part = (id, size) => inlinePart(id, id + "@x", {estimatedSize: size});

			assert.deepEqual(ids([part("small", 30 * KB), part("huge", 2 * MB + 1), part("screenshot", 1.5 * MB), part("atlimit", 2 * MB)]),
				["small", "screenshot", "atlimit"], "one part: up to 2 MB");
			// 5 x 1.5 MB = 7.5 MB; a sixth would pass 8 MB, a small one after it still fits
			assert.deepEqual(ids([1, 2, 3, 4, 5, 6].map((n) => part("big" + n, 1.5 * MB)).concat(part("icon", 100 * KB), part("toomuch", 500 * KB))),
				["big1", "big2", "big3", "big4", "big5", "icon"], "a message: up to 8 MB");
			const many = [];
			for (let n = 1; n <= 120; n++) {
				many.push(part("icon" + n, 2 * KB));
			}
			assert.deepEqual(ids(many), many.slice(0, 40).map((p) => p._id), "a message: the first 40 parts");
			assert.deepEqual(ids([part("unknown", undefined), inlinePart(undefined, "noid@x")]), ["unknown"], "a part needs an _id to be asked for");
		});

		it("downloads a few at a time, and the next when one is done", async () => {
			const card = await openMailCard();
			const parts = [1, 2, 3, 4, 5, 6, 7].map((n) => inlinePart("p" + n, "c" + n + "@x"));
			parts.push(inlinePart("big", "big@x", {estimatedSize: 3 * MB}));
			await show(card, message("m1", parts), img("big@x") + parts.slice(0, 7).map((p) => img(p.contentId)).join(""));

			assert.deepEqual(requested(), ["p1", "p2", "p3", "p4"]);
			await answer("p2", {returnValue: true, bytesDownloaded: 10, totalBytes: 100});
			assert.deepEqual(requested(), ["p1", "p2", "p3", "p4"], "progress is not the end of one");

			await downloaded("p2", "/a/p2.png");
			assert.deepEqual(requested(), ["p1", "p2", "p3", "p4", "p5"]);

			// One that fails makes room too, and says nothing: nobody asked for it
			const errors = [];
			card.win.MailErrorDialog.displayError = (owner, params) => errors.push(params.caption);
			await answer("p1", {returnValue: false, errorCode: 1234, errorText: "no such part"});
			assert.deepEqual(requested(), ["p1", "p2", "p3", "p4", "p5", "p6"]);
			assert.deepEqual(errors, []);

			await downloaded("p3", "/a/p3.png");
			await downloaded("p4", "/a/p4.png");
			await downloaded("p5", "/a/p5.png");
			await downloaded("p6", "/a/p6.png");
			await downloaded("p7", "/a/p7.png");
			assert.deepEqual(requested(), ["p1", "p2", "p3", "p4", "p5", "p6", "p7"], "each once, the 3 MB one not at all");
			assert.deepEqual(images(card.view).map((s) => isPlaceholder(s) ? "placeholder" : s),
				["placeholder", "placeholder", "file:///a/p2.png", "file:///a/p3.png", "file:///a/p4.png", "file:///a/p5.png", "file:///a/p6.png", "file:///a/p7.png"]);
			assert.deepEqual(otherErrors(), []);
		});

		it("does not ask for a part that got its file some other way while it waited its turn", async () => {
			const card = await openMailCard();
			const parts = [1, 2, 3, 4, 5, 6].map((n) => inlinePart("p" + n, "c" + n + "@x"));
			const msg = message("m1", parts);
			await show(card, msg, parts.map((p) => img(p.contentId)).join(""));
			assert.deepEqual(requested(), ["p1", "p2", "p3", "p4"]);

			// The record says p5 is there (and p1, which is being downloaded)
			const stored = JSON.parse(JSON.stringify(msg));
			stored.parts[1].path = "/a/p1.png";
			stored.parts[5].path = "/a/p5.png";
			luna().db.seed([stored]);
			await page.env.settle();

			assert.deepEqual(requested(), ["p1", "p2", "p3", "p4", "p6"], "p1's turn went to p6, not to p5");
			await downloaded("p2", "/a/p2.png");
			await downloaded("p3", "/a/p3.png");
			assert.deepEqual(requested(), ["p1", "p2", "p3", "p4", "p6"]);
			assert.equal(waiting(card.view), 2);
			assert.deepEqual(otherErrors(), []);
		});

		it("gives the turn of a download cancelled in the attachments list to the next", async () => {
			const card = await openMailCard();
			const parts = [1, 2, 3, 4, 5].map((n) => inlinePart("p" + n, "c" + n + "@x"));
			await show(card, message("m1", parts), parts.map((p) => img(p.contentId)).join(""));
			assert.deepEqual(requested(), ["p1", "p2", "p3", "p4"]);

			const drawer = card.display.$.attachments;
			drawer.getItemForPart(drawer.attachments[1]).cancelDownload();
			await page.env.settle();
			assert.deepEqual(requested(), ["p1", "p2", "p3", "p4", "p5"]);
			assert.equal(waiting(card.view), 5);
			assert.deepEqual(otherErrors(), []);
		});

		it("needs no row in the attachments list to hear of its downloads", async () => {
			const card = await openMailCard();
			const parts = [1, 2, 3, 4, 5].map((n) => inlinePart("p" + n, "c" + n + "@x"));
			await show(card, message("m1", parts), parts.map((p) => img(p.contentId)).join(""));
			card.display.$.attachments.$.list.destroyControls();
			assert.deepEqual(requested(), ["p1", "p2", "p3", "p4"]);

			await downloaded("p1", "/a/p1.png");
			assert.equal(images(card.view)[0], "file:///a/p1.png");
			assert.deepEqual(requested(), ["p1", "p2", "p3", "p4", "p5"]);
			await answer("p2", {returnValue: false, errorCode: 1234, errorText: "no such part"});
			await downloaded("p5", "/a/p5.png");
			assert.deepEqual(images(card.view).map((x) => isPlaceholder(x) ? "placeholder" : x),
				["file:///a/p1.png", "placeholder", "placeholder", "placeholder", "file:///a/p5.png"]);
			assert.deepEqual(otherErrors(), []);
		});

		it("uses a file that is there already although the email's record does not say so", async () => {
			const card = await openMailCard();
			const msg = message("m1", [inlinePart("p1", "one@x")]);
			// Downloaded for another view (a compose card quoting the mail,
			// say), which still holds it
			const other = page.env.windows.find((w) => w.name === "mail").window.enyo.create(
				{kind: "SharedAttachment", message: JSON.parse(JSON.stringify(msg)), part: JSON.parse(JSON.stringify(msg.parts[1]))});
			other.download();
			await downloaded("p1", "/a/1.png");
			assert.deepEqual(requested(), ["p1"]);

			await show(card, msg, img("one@x"));
			assert.deepEqual(images(card.view), ["file:///a/1.png"]);
			assert.deepEqual(requested(), ["p1"], "not asked for again");
			other.destroy();
			assert.deepEqual(otherErrors(), []);
		});

		it("shares the download with the attachments list, which still reports its own errors", async () => {
			const card = await openMailCard();
			await show(card, message("m1", [inlinePart("p1", "one@x"), inlinePart("p2", "two@x")]), img("one@x") + img("two@x"));
			const errors = [];
			card.win.MailErrorDialog.displayError = (owner, params) => errors.push(params.caption);
			const drawer = card.display.$.attachments;
			assert.deepEqual(plain(drawer.attachments).map((p) => p._id), ["p1", "p2"], "the list has the inline parts, as it had");

			// A tap on the part in the list, while it is being downloaded for the body
			const item = drawer.getItemForPart(drawer.attachments[0]);
			item.download();
			await page.env.settle();
			assert.deepEqual(requested(), ["p1", "p2"], "one request for a part, whoever asks");
			await answer("p1", {returnValue: true, bytesDownloaded: 40, totalBytes: 100});
			assert.equal(item.$.progress.getShowing(), true, "the list shows the progress");

			await answer("p1", {returnValue: false, errorCode: 1234, errorText: "no such part"});
			await answer("p2", {returnValue: false, errorCode: 1234, errorText: "no such part"});
			assert.deepEqual(errors, ["Unable to Download Attachment"], "for the one tapped, not for the other");
			assert.deepEqual(otherErrors(), []);
		});
	});

	describe("when a part arrives", () => {
		it("puts the image into the body on show, without loading the body again", async () => {
			const card = await openMailCard();
			const msg = message("m1", [inlinePart("p1", "<one@x>"), inlinePart("p2", "two@x")]);
			await show(card, msg, "<p id=\"keep\">Hi</p>" + img("one@x") + "<table><tr><td background=\"cid:two@x\" style=\"background-image:url(cid:two@x)\">x</td></tr></table>" +
				"<style>.b { background: url(cid:two@x) }</style>" + img("ONE@X"));
			const paragraph = card.view.wrapperNode.querySelector("#keep");
			const loads = reads.length;
			// jsdom has no sizes to fit; that it is measured again is seen here,
			// what that does with real sizes in the zoom test below
			let measured = 0;
			const zoomChanged = card.view.zoomChanged;
			card.view.zoomChanged = function () {
				measured++;
				return zoomChanged.apply(this, arguments);
			};
			assert.equal(waiting(card.view), 2);

			await downloaded("p1", "/var/lib/mojomail-eas/bodies/1/att_1.png");

			assert.deepEqual(images(card.view), ["file:///var/lib/mojomail-eas/bodies/1/att_1.png", "file:///var/lib/mojomail-eas/bodies/1/att_1.png"]);
			assert.equal(waiting(card.view), 0);
			assert.equal(reads.length, loads, "the body was not read again");
			assert.equal(card.view.wrapperNode.querySelector("#keep"), paragraph, "nor put into the page again");

			await downloaded("p2", "/a/2.png");
			const cell = card.view.wrapperNode.querySelector("td");
			assert.equal(cell.getAttribute("background"), "file:///a/2.png");
			assert.equal(cell.getAttribute("style"), "background-image:url(file:///a/2.png)");
			assert.match(card.view.wrapperNode.querySelector("style").textContent, /url\("?file:\/\/\/a\/2\.png"?\)/);
			assert.equal(card.view.wrapperNode.querySelector("#keep"), paragraph);
			assert.equal(reads.length, loads);
			assert.ok(measured >= 1, "measured again for the size the images give it");
			assert.deepEqual(otherErrors(), []);
		});

		it("does so when the email's record gets the path", async () => {
			const card = await openMailCard();
			const msg = message("m1", [inlinePart("p1", "one@x"), inlinePart("big", "big@x", {estimatedSize: 5 * MB})]);
			await show(card, msg, img("one@x") + img("big@x"));
			const loads = reads.length;
			assert.deepEqual(requested(), ["p1"]);

			// The mail service stores the paths, of the part asked for here and
			// of one that was not (downloaded from another card, say)
			const stored = JSON.parse(JSON.stringify(msg));
			stored.parts[1].path = "/a/1.png";
			stored.parts[2].path = "/a/big.png";
			luna().db.seed([stored]);
			await page.env.settle();

			assert.deepEqual(images(card.view), ["file:///a/1.png", "file:///a/big.png"]);
			assert.equal(reads.length, loads, "the body was not read again");
			assert.deepEqual(otherErrors(), []);
		});

		it("does so when the attachments list downloaded it", async () => {
			const card = await openMailCard();
			await show(card, message("m1", [inlinePart("big", "big@x", {estimatedSize: 5 * MB})]), img("big@x"));
			const loads = reads.length;
			assert.deepEqual(requested(), [], "over the limit: not by itself");
			assert.equal(waiting(card.view), 1);

			const drawer = card.display.$.attachments;
			drawer.getItemForPart(drawer.attachments[0]).$.sharedAttachment.download();
			await page.env.settle();
			assert.deepEqual(requested(), ["big"]);
			await downloaded("big", "/a/big.png");

			assert.deepEqual(images(card.view), ["file:///a/big.png"]);
			assert.equal(reads.length, loads, "the body was not read again");
			assert.deepEqual(otherErrors(), []);
		});

		it("keeps a zoom the user pinched, and fits a message that was not zoomed again", async () => {
			const card = await openMailCard();
			await show(card, message("m1", [inlinePart("p1", "one@x")]), img("one@x"));
			const view = card.view;
			const sizes = (viewWidth, contentWidth) => {
				Object.defineProperty(view.hasNode(), "clientWidth", {configurable: true, value: viewWidth});
				Object.defineProperty(view.wrapperNode, "scrollWidth", {configurable: true, value: contentWidth});
				Object.defineProperty(view.wrapperNode, "scrollHeight", {configurable: true, value: 1000});
			};
			sizes(400, 400);
			view.fitWidth();
			assert.equal(view.zoom, 1);

			// The image arrives and is wider than the view
			await downloaded("p1", "/a/1.png");
			sizes(400, 800);
			view.wrapperNode.querySelector("img").dispatchEvent(new card.win.Event("load"));
			await page.env.settle();
			assert.equal(view.zoom, 0.5, "fitted to the width again");
			assert.equal(view.$.clipbox.domStyles.width, "400px");

			// Pinched to full size; another image loads
			view.setZoom(1);
			sizes(400, 1000);
			view.wrapperNode.querySelector("img").dispatchEvent(new card.win.Event("load"));
			await page.env.settle();
			assert.equal(view.zoom, 1, "the pinch stays");
			assert.equal(view.$.clipbox.domStyles.width, "1000px", "the room for it follows the new size");
			assert.deepEqual(otherErrors(), []);
		});
	});

	describe("when the message is left while parts are pending", () => {
		const listeners = (win, partId) => {
			const unique = win.enyo.application._uniqueAttachmentCache[partId];
			return unique ? unique.listeners.length : 0;
		};

		it("does not give the next message the images of the last", async () => {
			const card = await openMailCard();
			// Both mails call their picture image001.png, as Outlook does
			await show(card, message("m1", [inlinePart("a1", "image001.png")]), "<p>first</p>" + img("image001.png"));
			assert.deepEqual(requested(), ["a1"]);
			assert.equal(listeners(card.win, "a1"), 2, "the attachments list and the body");

			await show(card, message("m2", [inlinePart("b1", "image001.png")]), "<p>second</p>" + img("image001.png"));
			assert.match(card.view.wrapperNode.textContent, /second/);
			assert.deepEqual(requested(), ["a1", "b1"]);
			assert.equal(listeners(card.win, "a1"), 0, "nothing of this card listens to the first mail's part any more");

			await downloaded("a1", "/a/first.png");
			assert.equal(waiting(card.view), 1, "the second mail still waits for its own");
			assert.ok(isPlaceholder(images(card.view)[0]));

			await downloaded("b1", "/a/second.png");
			assert.deepEqual(images(card.view), ["file:///a/second.png"]);
			assert.deepEqual(otherErrors(), []);
		});

		it("does not fill the body still on show while the next one loads", async () => {
			const card = await openMailCard();
			await show(card, message("m1", [inlinePart("a1", "image001.png")]), "<p>first</p>" + img("image001.png"));

			// The next mail is set and has its picture already; its body is
			// not in the page yet.
			const next = message("m2", [inlinePart("b1", "image001.png", {path: "/a/second.png"})]);
			bodies.set(next.parts[0].path, "<p>second</p>" + img("image001.png"));
			luna().db.seed([next]);
			card.pane.setMessage(JSON.parse(JSON.stringify(next)));
			card.display.setBody(card.display.email);
			assert.match(card.view.wrapperNode.textContent, /first/, "still the first mail in the page");
			card.display.refreshInlineImages();
			assert.equal(card.view.fillInlineImages(), 0);
			assert.ok(isPlaceholder(images(card.view)[0]), "the first mail's picture is not the second's");

			await page.env.settle();
			assert.match(card.view.wrapperNode.textContent, /second/);
			assert.deepEqual(images(card.view), ["file:///a/second.png"]);
			assert.deepEqual(otherErrors(), []);
		});

		it("lets go of everything when the message is closed", async () => {
			const card = await openMailCard();
			const parts = [1, 2, 3, 4, 5, 6].map((n) => inlinePart("p" + n, "c" + n + "@x"));
			await show(card, message("m1", parts), parts.map((p) => img(p.contentId)).join(""));
			assert.deepEqual(requested(), ["p1", "p2", "p3", "p4"]);

			card.pane.setMessage(undefined);
			await page.env.settle();
			assert.deepEqual(plain(card.display._inlineDownloads), []);
			assert.deepEqual(parts.map((p) => listeners(card.win, p._id)), [0, 0, 0, 0, 0, 0]);
			assert.deepEqual(Object.keys(card.display.$).filter((n) => /^sharedAttachment/.test(n)), []);

			await downloaded("p1", "/a/1.png");
			assert.deepEqual(requested(), ["p1", "p2", "p3", "p4"], "the ones not started are not started now");
			assert.equal(waiting(card.view), 6, "and nothing is put into what was on show");
			assert.deepEqual(otherErrors(), []);
		});

		it("leaves no timer or listener behind when the view goes", async () => {
			const card = await openMailCard();
			await show(card, message("m1", [inlinePart("p1", "one@x")]), img("one@x"));
			const view = card.view, node = view.wrapperNode;
			let remeasured = 0;
			view.remeasure = () => {
				remeasured++;
			};
			await downloaded("p1", "/a/1.png");
			assert.ok(view._remeasureTimer || remeasured, "measuring again was set off");
			node.dispatchEvent(new card.win.Event("load"));

			const before = remeasured;
			view.destroy();
			assert.equal(view._remeasureTimer, null);
			node.dispatchEvent(new card.win.Event("load"));
			await page.env.settle();
			assert.equal(remeasured, before, "nothing runs for a view that is gone");
			assert.equal(view._remeasureTimer, null);
		});
	});

	describe("the remote images bar", () => {
		it("shows when remote images were kept out, and loads them on a tap, inline ones in place all along", async () => {
			const card = await openMailCard();
			const bar = card.display.$.remoteImagesBar;
			await show(card, message("m1", [inlinePart("p1", "one@x", {path: "/a/1.png"})]),
				img("one@x") + "<img src=\"https://example.org/remote.png\">");
			assert.deepEqual(images(card.view), ["file:///a/1.png", null]);
			assert.equal(bar.getShowing(), true);

			card.display.loadRemoteImages();
			await page.env.settle();
			assert.deepEqual(images(card.view), ["file:///a/1.png", "https://example.org/remote.png"]);
			assert.equal(bar.getShowing(), false);

			// The next mail starts with remote images kept out again; one
			// without any shows no bar.
			await show(card, message("m2", []), "<img src=\"https://example.org/other.png\">");
			assert.deepEqual(images(card.view), [null]);
			assert.equal(bar.getShowing(), true);
			await show(card, message("m3", [inlinePart("p3", "three@x", {path: "/a/3.png"})]), img("three@x"));
			assert.equal(bar.getShowing(), false);
			assert.deepEqual(otherErrors(), []);
		});
	});

	describe("a reply to a mail with inline images", () => {
		it("quotes the body with its cid: references, not with files on the device", async () => {
			const card = await openMailCard();
			const file = "/var/lib/mojomail-eas/bodies/1/att_1.png";
			const msg = message("m1", [inlinePart("p1", "<one@x>", {path: file}), inlinePart("p2", "two@x")]);
			await show(card, msg, "<p>See</p>" + img("one@x") + img("two@x"));
			await downloaded("p2", "/a/2.png");
			assert.deepEqual(images(card.view), ["file://" + file, "file:///a/2.png"], "shown from the files");

			for (const click of ["replyClick", "replyAllClick", "forwardClick"]) {
				let params;
				card.pane.doComposeMessage = (p) => {
					params = p;
				};
				card.pane[click]();
				assert.equal(params.bodyHTML, "<p>See</p><img src=\"cid:one@x\"><img src=\"cid:two@x\">", click);
			}

			// What Compose does with it on send (Compose.js): the original
			// text, then Composition.replaceURIs.
			let params;
			card.pane.doComposeMessage = (p) => {
				params = p;
			};
			card.pane.replyClick();
			for (const file of ["EmailRecipient.js", "Composition.js"]) {
				card.win.eval(fs.readFileSync(path.join(__dirname, "../../compose/source", file), "utf8"));
			}
			const composition = new card.win.EmailApp.Composition(JSON.parse(JSON.stringify(params)));
			const sent = composition.replaceURIs(composition.sanitizeOriginalText());
			assert.match(sent, /<img src="cid:one@x"><img src="cid:two@x">/);
			assert.doesNotMatch(sent, /file:|mojomail-eas|\/a\/2\.png/);
			assert.deepEqual(otherErrors(), []);
		});
	});
});
