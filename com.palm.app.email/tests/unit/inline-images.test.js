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

// A newsletter-shaped body of about `bytes` bytes: tables in a row, inline
// styles, remote images, links, an inline image every tenth article, and a
// <style> with a remote url and a media rule.
function newsletter(bytes) {
	const head = "<html><head><meta charset=\"utf-8\"><title>News</title><style>" +
		"body { margin: 0; background: #f4f4f4; } table { border-collapse: collapse; } " +
		".btn { background: #06c url(https://cdn.example.org/btn.png) no-repeat; color: #fff; } " +
		"@media (max-width: 600px) { .col { width: 100% !important; display: block; } } " +
		"a { color: #06c; } .hero td { padding: 20px; }</style></head><body bgcolor=\"#f4f4f4\">";
	let rows = "", n = 0;
	while (head.length + rows.length < bytes) {
		n++;
		rows += "<table width=\"600\" cellpadding=\"0\" cellspacing=\"0\" class=\"hero\" style=\"margin:0 auto;background-color:#ffffff\"><tr>" +
			"<td class=\"col\" width=\"300\" style=\"font-family:Arial,sans-serif;font-size:14px;line-height:20px;color:#333333;padding:12px 16px\">" +
			"<a href=\"https://example.org/article/" + n + "?utm_source=news&amp;utm_medium=email\" style=\"text-decoration:none;color:#0066cc\">" +
			"<img src=\"https://cdn.example.org/img/" + n + ".jpg\" width=\"268\" height=\"150\" alt=\"Article " + n + "\" style=\"display:block;border:0\"></a></td>" +
			"<td class=\"col\" width=\"300\" style=\"font-family:Arial,sans-serif;font-size:14px;line-height:20px;color:#333333;padding:12px 16px\">" +
			"<h2 style=\"margin:0 0 8px 0;font-size:18px\">Headline number " + n + "</h2>" +
			"<p style=\"margin:0 0 8px 0\">Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.</p>" +
			"<a class=\"btn\" href=\"https://example.org/read/" + n + "\" style=\"display:inline-block;padding:8px 14px;border-radius:3px\">Read more</a>" +
			(n % 10 === 0 ? "<img src=\"cid:logo" + n + "@x\" width=\"40\" height=\"40\">" : "") +
			"</td></tr></table>";
	}
	return head + rows + "</body></html>";
}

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
			assert.match(html, /<td style="background: #fff url\(&quot;file:\/\/\/a\/bg\.png&quot;\) no-repeat">/);
			assert.match(html, /<td style="background:url\(&quot;file:\/\/\/a\/bg\.png&quot;\)">/);
			// Not downloaded: left as they are (css and backgrounds show
			// nothing for a url they cannot load), to be filled in later.
			assert.match(html, /<td background="cid:later@x" style="background-image:url\(cid:later@x\)">/);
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
			assert.equal(view.sanitizeHtml(mail), "<img width=\"1\"><img src=\"file:///a/1.png\"><img>");
			assert.equal(view.wasRemoteContentBlocked(), true);

			view.setAllowRemoteContent(true);
			view.remoteContentWasBlocked = false;
			assert.equal(view.sanitizeHtml(mail),
				"<img src=\"http://example.org/pixel.gif\" width=\"1\"><img src=\"file:///a/1.png\"><img src=\"HTTPS://example.org/b.png\">");
			assert.equal(view.wasRemoteContentBlocked(), false);
		});

		// Everything in a mail that makes the page fetch from the network by
		// itself. `loads` is what must be in the html once remote content is
		// allowed; without it, the vector never loads, allowed or not.
		const EVIL = "evil.example";
		const REMOTE = [
			{name: "img src", html: "<img src=\"http://evil.example/a.png\">", loads: /<img src="http:\/\/evil\.example\/a\.png">/},
			{name: "img src, scheme in capitals and blanks around", html: "<img src=\" HTTPS://evil.example/a.png \">", loads: /HTTPS:\/\/evil\.example\/a\.png/},
			{name: "img src, scheme written with entities", html: "<img src=\"&#104;ttp&#x3a;//evil.example/a.png\">", loads: /src="http:\/\/evil\.example\/a\.png"/},
			{name: "img src, a tab and a line end inside the scheme", html: "<img src=\"ht\ttp\n://evil.example/a.png\">", loads: /evil\.example\/a\.png/},
			{name: "img src, unquoted", html: "<img src=http://evil.example/a.png width=1>", loads: /<img src="http:\/\/evil\.example\/a\.png" width="1">/},
			{name: "img srcset", html: "<img srcset=\"http://evil.example/a.png 1x, http://evil.example/b.png 2x\">", loads: /srcset="http:\/\/evil\.example\/a\.png 1x, http:\/\/evil\.example\/b\.png 2x"/},
			{name: "picture source srcset", html: "<picture><source srcset=\"https://evil.example/a.webp\" type=\"image/webp\"><img alt=\"x\"></picture>", loads: /<source srcset="https:\/\/evil\.example\/a\.webp"/},
			{name: "img lowsrc and dynsrc", html: "<img lowsrc=\"http://evil.example/l.png\" dynsrc=\"http://evil.example/d.avi\">", loads: /lowsrc="http:\/\/evil\.example\/l\.png"/},
			{name: "image, the old name of img", html: "<image src=\"http://evil.example/a.png\">", loads: /<img src="http:\/\/evil\.example\/a\.png">/},
			{name: "video src", html: "<video src=\"http://evil.example/v.mp4\"></video>", loads: /<video src="http:\/\/evil\.example\/v\.mp4">/},
			{name: "video poster", html: "<video poster=\"http://evil.example/p.png\"></video>", loads: /poster="http:\/\/evil\.example\/p\.png"/},
			{name: "video source", html: "<video><source src=\"http://evil.example/v.webm\"></video>", loads: /<source src="http:\/\/evil\.example\/v\.webm">/},
			{name: "video track", html: "<video><track src=\"http://evil.example/t.vtt\" default></video>", loads: /<track src="http:\/\/evil\.example\/t\.vtt"/},
			{name: "audio src", html: "<audio src=\"http://evil.example/a.mp3\" autoplay></audio>", loads: /<audio src="http:\/\/evil\.example\/a\.mp3"/},
			{name: "audio source", html: "<audio><source src=\"http://evil.example/a.ogg\"></audio>", loads: /<source src="http:\/\/evil\.example\/a\.ogg">/},
			{name: "input type=image", html: "<input type=\"image\" src=\"http://evil.example/i.png\">", loads: /<input type="image" src="http:\/\/evil\.example\/i\.png">/},
			{name: "table background", html: "<table background=\"http://evil.example/t.png\"><tr><td>x</td></tr></table>", loads: /<table background="http:\/\/evil\.example\/t\.png">/},
			{name: "cell background", html: "<table><tr><td background=\"http://evil.example/c.png\">x</td></tr></table>", loads: /<td background="http:\/\/evil\.example\/c\.png">/},
			{name: "style attribute url()", html: "<div style=\"background:url(http://evil.example/s.png)\">x</div>", loads: /url\(&quot;http:\/\/evil\.example\/s\.png&quot;\)/},
			{name: "style attribute url(), quoted", html: "<div style=\"background-image: URL( 'http://evil.example/s.png' )\">x</div>", loads: /url\(&quot;http:\/\/evil\.example\/s\.png&quot;\)/},
			{name: "style attribute url() that is not closed", html: "<div style=\"background:url(http://evil.example/s.png\">x</div>", loads: /url\(&quot;http:\/\/evil\.example\/s\.png&quot;\)/},
			{name: "style attribute url(\" that is not closed", html: "<div style='background:url(\"http://evil.example/s.png'>x</div>", loads: /url\(&quot;http:\/\/evil\.example\/s\.png&quot;\)/},
			{name: "style attribute, url written with css escapes", html: "<div style=\"background:u\\72l(http://evil.example/s.png)\">x</div>", loads: /url\(&quot;http:\/\/evil\.example\/s\.png&quot;\)/},
			{name: "style attribute, address written with css escapes", html: "<div style=\"background:url(\\68ttp\\3a //evil.example/s.png)\">x</div>", loads: /url\(&quot;http:\/\/evil\.example\/s\.png&quot;\)/},
			{name: "style attribute image-set() strings", html: "<div style=\"background-image:-webkit-image-set('http://evil.example/1.png' 1x, 'http://evil.example/2.png' 2x)\">x</div>", loads: /image-set\(&quot;http:\/\/evil\.example\/1\.png&quot; 1x, &quot;http:\/\/evil\.example\/2\.png&quot; 2x\)/},
			{name: "list-style-image, cursor and content", html: "<ul style=\"list-style-image:url(http://evil.example/l.png);cursor:url(http://evil.example/c.cur),auto\"><li>x</li></ul>", loads: /evil\.example\/l\.png.*evil\.example\/c\.cur/},
			{name: "style url()", html: "<style>.x { background: url(http://evil.example/s.png) }</style><p class=\"x\">x</p>", loads: /url\("?http:\/\/evil\.example\/s\.png"?\)/},
			{name: "style in the body", html: "<p>x</p><style>p { background-image: url('https://evil.example/s.png') }</style>", loads: /url\("?https:\/\/evil\.example\/s\.png"?\)/},
			{name: "style @media url()", html: "<style>@media (min-width: 1px) { .x { background: url(http://evil.example/m.png) } }</style>", loads: /@media[^{]*\{\s*\.divhtmlview-wrapper \.x \{ background: url\("?http:\/\/evil\.example\/m\.png"?\)/},
			{name: "protocol-relative img", html: "<img src=\"//evil.example/a.png\">", loads: /<img src="https:\/\/evil\.example\/a\.png">/},
			{name: "protocol-relative img, with backslashes", html: "<img src=\"\\\\evil.example\\a.png\">", loads: /<img src="https:\/\/evil\.example\\a\.png">/},
			{name: "protocol-relative css url", html: "<div style=\"background:url(//evil.example/s.png)\">x</div>", loads: /url\(&quot;https:\/\/evil\.example\/s\.png&quot;\)/},
			{name: "protocol-relative srcset", html: "<img srcset=\"//evil.example/a.png 2x\">", bar: true},
			// Never in the html, allowed or not. A style sheet (bar) is fetched
			// by itself once remote content is allowed.
			{name: "body background", html: "<html><body background=\"http://evil.example/b.png\"><p>x</p></body></html>"},
			{name: "link stylesheet", html: "<link rel=\"stylesheet\" href=\"http://evil.example/s.css\"><p>x</p>", bar: true},
			{name: "link preload, prefetch, icon", html: "<link rel=\"preload\" as=\"image\" href=\"http://evil.example/p.png\"><link rel=prefetch href=//evil.example/x><link rel=\"icon\" href=\"http://evil.example/i.ico\"><p>x</p>"},
			{name: "style @import", html: "<style>@import url(http://evil.example/i.css); @import 'http://evil.example/j.css'; p { color: red }</style><p>x</p>", bar: true},
			{name: "style @import written with css escapes", html: "<style>@\\69mport url(http://evil.example/i.css); @\\49 MPORT 'http://evil.example/j.css'; p { color: red }</style><p>x</p>", bar: true},
			{name: "svg image href", html: "<svg width=\"10\" height=\"10\"><image href=\"http://evil.example/a.png\" width=\"10\" height=\"10\"/></svg>"},
			{name: "svg image xlink:href", html: "<svg xmlns:xlink=\"http://www.w3.org/1999/xlink\"><image xlink:href=\"http://evil.example/a.png\"/></svg>"},
			{name: "svg use", html: "<svg><use href=\"http://evil.example/sprite.svg#a\"/><use xlink:href=\"//evil.example/sprite.svg#b\"/></svg>"},
			{name: "svg style and feImage", html: "<svg><style>rect { fill: url(http://evil.example/f.svg#p) }</style><filter><feImage href=\"http://evil.example/a.png\"/></filter></svg>"},
			{name: "math href", html: "<math><mtext href=\"http://evil.example/\">x</mtext></math>"},
			{name: "meta refresh", html: "<meta http-equiv=\"refresh\" content=\"0;url=http://evil.example/\"><p>x</p>"},
			{name: "meta refresh in the body", html: "<p>x</p><META HTTP-EQUIV=refresh CONTENT=\"1; URL=http://evil.example/\">"},
			{name: "iframe, frame, object, embed, applet", html: "<iframe src=\"http://evil.example/f\"></iframe><object data=\"http://evil.example/o\"></object><embed src=\"http://evil.example/e\"><applet code=\"http://evil.example/a\"></applet>"},
			{name: "iframe srcdoc", html: "<iframe srcdoc=\"&lt;img src=http://evil.example/a.png&gt;\"></iframe>"},
			{name: "script src", html: "<script src=\"http://evil.example/s.js\"></script><p>x</p>"},
			{name: "bgsound", html: "<bgsound src=\"http://evil.example/s.wav\">"},
			{name: "a ping", html: "<a href=\"https://good.example/\" ping=\"http://evil.example/ping\">x</a>"},
			{name: "noscript, whose end is read differently with scripts on", html: "<p>x</p><noscript><p title=\"</noscript><img src=http://evil.example/a.png onerror=alert(1)>\"></p></noscript>"},
			{name: "template content", html: "<p>x</p><template><img src=\"http://evil.example/a.png\"></template>"},
			{name: "link in the body", html: "<p>x</p><link rel=\"stylesheet\" href=\"http://evil.example/s.css\"><link rel=\"prefetch\" href=\"//evil.example/x\">", bar: true},
			{name: "a css string that reads as the end of the style", html: "<style>p::before { content: \"<\\2f style><img src=http://evil.example/a.png onerror=x>\" }</style>", noElements: "img"},
			{name: "event handler", html: "<img src=\"data:image/gif;base64,AAAA\" onerror=\"new Image().src='http://evil.example/'\" ONLOAD=\"x()\">"},
			{name: "form action and button formaction with script", html: "<form action=\"javascript:fetch('http://evil.example/')\"><button formaction=\" JaVaScRiPt:fetch('http://evil.example/')\">x</button></form>"},
			{name: "a href with script", html: "<a href=\"java\nscript:fetch('http://evil.example/')\">x</a><a href=\"data:text/html,<img src=http://evil.example/>\">y</a>"}
		];

		for (const allow of [false, true]) {
			it("lets nothing in a mail fetch from the network " + (allow ? "that is not safe to, once remote content is allowed" : "while remote content is not allowed"), async () => {
				const view = await sanitizer([], allow);
				for (const vector of REMOTE) {
					view.remoteContentWasBlocked = false;
					const html = view.sanitizeHtml(vector.html);
					if (allow && vector.loads) {
						assert.match(html, vector.loads, vector.name);
						assert.equal(view.wasRemoteContentBlocked(), false, vector.name);
					} else if (vector.noElements) {
						// Text that stays text when the page reads the html
						view.$.wrapper.setContent(html);
						assert.equal(view.wrapperNode.querySelectorAll(vector.noElements).length, 0, vector.name + ": " + html);
						assert.equal(view.wrapperNode.querySelectorAll("style").length, 1, vector.name);
					} else {
						assert.ok(!html.includes(EVIL), vector.name + ": " + html);
						// The bar is for what allowing would load
						assert.equal(view.wasRemoteContentBlocked(), !allow && !!(vector.loads || vector.bar), vector.name + " (bar)");
					}
					if (!vector.noElements) {
						assert.doesNotMatch(html, /<script|<iframe|<link|<meta|<base|<svg|<math|<template|\son\w+=|javascript:/i, vector.name);
					}
				}
			});
		}

		it("treats the urls of a style sheet as written out by the page", async () => {
			// jsdom's CSSOM drops an @font-face's src; a browser's keeps it,
			// with its url as url("..."), and that text is what is filtered.
			const view = await sanitizer([inlinePart("p1", "one@x", {path: "/a/1.png"})], false);
			const sheet = "@font-face { font-family: f; src: url(\"http://evil.example/f.woff\") format(\"woff\"), url(\"//evil.example/f.ttf\"); }\n" +
				".divhtmlview-wrapper p { background: url(\"cid:one@x\"), url(\"data:image/gif;base64,AAAA\"), url(\"x.png\"); }\n";
			view.remoteContentWasBlocked = false;
			assert.equal(view.filterCss(sheet),
				"@font-face { font-family: f; src: url(\"about:invalid\") format(\"woff\"), url(\"about:invalid\"); }\n" +
				".divhtmlview-wrapper p { background: url(\"file:///a/1.png\"), url(\"data:image/gif;base64,AAAA\"), url(\"about:invalid\"); }\n");
			assert.equal(view.wasRemoteContentBlocked(), true);

			view.setAllowRemoteContent(true);
			view.remoteContentWasBlocked = false;
			assert.equal(view.filterCss(sheet),
				"@font-face { font-family: f; src: url(\"http://evil.example/f.woff\") format(\"woff\"), url(\"https://evil.example/f.ttf\"); }\n" +
				".divhtmlview-wrapper p { background: url(\"file:///a/1.png\"), url(\"data:image/gif;base64,AAAA\"), url(\"about:invalid\"); }\n");
			assert.equal(view.wasRemoteContentBlocked(), false);
		});

		it("does not let a relative url, or a <base>, reach outside the message", async () => {
			const view = await sanitizer([], true);
			const html = view.sanitizeHtml("<html><head><base href=\"http://evil.example/\"></head><body>" +
				"<img src=\"pixel.gif\"><img src=\"/etc/passwd\"><img src=\"file:///etc/passwd\"><img src=\"../images/list-error.png\">" +
				"<div style=\"background:url(pixel.gif)\">x</div><table background=\"bg.png\"></table>" +
				"<a href=\"page.html\">a link stays a link</a><base href=\"http://evil.example/\"><base target=\"_top\"></body></html>");
			assert.equal(html, "<img><img><img><img><div style=\"background:url(&quot;about:invalid&quot;)\">x</div><table></table>" +
				"<a href=\"page.html\">a link stays a link</a>");
		});

		it("takes an @import out before the page parses the style sheet, however it is spelled", async () => {
			// Parsing it is what fetches it (seen in Chromium), so it must be
			// gone from what scopeCss is given, not only from what comes out.
			const view = await sanitizer([], true);
			const parsed = [];
			const scopeCss = view.scopeCss;
			view.scopeCss = function (css) {
				parsed.push(css);
				return scopeCss.apply(this, arguments);
			};
			view.sanitizeHtml("<style>@import url(http://evil.example/a.css); @IMPORT 'http://evil.example/b.css' screen;\n" +
				"@\\69mport url(http://evil.example/c.css); @\\49 MPOR\\54  \"http://evil.example/d.css\"; @i\\mport 'http://evil.example/e.css';\n" +
				".sm\\:x { color: red } @media screen { p { color: blue } }</style>");
			assert.equal(parsed.length, 1);
			assert.doesNotMatch(parsed[0], /evil\.example|import/i);
			assert.match(parsed[0], /\.sm\\:x \{ color: red \} @media screen \{ p \{ color: blue \} \}/, "the rest as it was, escapes and all");
		});

		it("keeps data: images, links and the message's own anchors, and shows no bar for them", async () => {
			const view = await sanitizer([inlinePart("p1", "one@x", {path: "/a/1.png"})], false);
			view.remoteContentWasBlocked = false;
			const mail = "<p id=\"top\"><a href=\"https://good.example/?a=1&amp;b=2\" target=\"_blank\">web</a> <a href=\"mailto:x@example.org\">mail</a> " +
				"<a href=\"#top\" name=\"here\">up</a></p>" +
				"<img src=\"data:image/png;base64,AAAA\" srcset=\"data:image/png;base64,BBBB 2x\">" +
				"<div style=\"background:url(data:image/gif;base64,R0lGOD);filter:url(#blur)\">x</div>";
			assert.equal(view.sanitizeHtml(mail + img("one@x")), mail + "<img src=\"file:///a/1.png\">");
			assert.equal(view.wasRemoteContentBlocked(), false);
		});

		it("takes out what would run in, or stand in for parts of, the app's page", async () => {
			const view = await sanitizer([], true);
			const html = view.sanitizeHtml(
				"<p onclick=\"x()\" OnMouseOver=\"y()\">text</p><img name=\"getElementById\" src=\"data:image/gif;base64,AAAA\">" +
				"<form name=\"createElement\"><input name=\"q\"></form><button href=\"https://nolink.example/\">b</button>" +
				"<svg onload=\"z()\"><script>z()</script><a xlink:href=\"javascript:z()\"><text>x</text></a></svg>" +
				"<math><mtext><table><mglyph><style><!--</style><img title=\"--&gt;&lt;img src=1 onerror=alert(1)&gt;\">" +
				"</mglyph></table></mtext></math><script>alert(1)</script><p>after</p>");
			assert.doesNotMatch(html, /\son\w+\s*=|<script|<svg|<math|javascript:|getElementById|createElement|alert|nolink/i);
			assert.match(html, /<p>text<\/p>/);
			assert.match(html, /<form><input name="q"><\/form>/);
			assert.match(html, /<p>after<\/p>/);
		});

		it("shows an svg as a picture of itself, with nothing in it that runs or fetches", async () => {
			const view = await sanitizer([], true);
			view.remoteContentWasBlocked = false;
			const html = view.sanitizeHtml("<p>a</p><svg width=\"40\" height=\"20\" class=\"logo\" viewBox=\"0 0 40 20\" onload=\"x()\"><title>The  logo</title>" +
				"<defs><linearGradient id=\"g\"><stop offset=\"0\" stop-color=\"red\"/></linearGradient></defs>" +
				"<rect id=\"r\" width=\"40\" height=\"20\" fill=\"url(#g)\" transform=\"translate(1,2)\"/><script>x()</script>" +
				"<image href=\"http://evil.example/a.png\"/><image xlink:href=\"data:image/png;base64,AAAA\"/><image href=\"data:image/svg+xml,<svg/>\"/>" +
				"<use href=\"#r\"/><use xlink:href=\"//evil.example/s.svg#a\"/>" +
				"<circle onclick=\"x()\" style=\"fill:url(http://evil.example/p.svg#a)\" mask=\"url(https://evil.example/m.svg#m)\"/>" +
				"<style>@import 'http://evil.example/i.css'; rect { filter: url(http://evil.example/f.svg#f); stroke: u\\72l(//evil.example/x) }</style>" +
				"<a href=\"https://evil.example/\"><text>t</text></a><foreignObject><div>hi<img src=\"http://evil.example/b.png\"></div></foreignObject>" +
				"<svg><rect/></svg></svg><p>b</p>");

			const m = /^<p>a<\/p><img src="data:image\/svg\+xml;charset=utf-8,([^"]*)" width="40" height="20" class="logo" alt="The logo"><p>b<\/p>$/.exec(html);
			assert.ok(m, html);
			const svg = decodeURIComponent(m[1]);
			assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
			assert.match(svg, /<rect id="r" width="40" height="20" fill="url\(#g\)" transform="translate\(1,2\)"\/>/);
			assert.match(svg, /<linearGradient id="g">/);
			assert.match(svg, /href="#r"/);
			assert.match(svg, /href="data:image\/png;base64,AAAA"/);
			assert.match(svg, /<svg><rect\/><\/svg>|<svg xmlns="[^"]*"><rect\/><\/svg>/, "an svg inside it stays inside it");
			assert.doesNotMatch(svg, /evil\.example|<script|foreignObject|onclick|onload|@import|image\/svg|x\(\)/);
			assert.equal(view.wasRemoteContentBlocked(), false, "nothing in it would load if allowed");
			assert.equal(new view.wrapperNode.ownerDocument.defaultView.DOMParser().parseFromString(svg, "image/svg+xml").getElementsByTagName("parsererror").length, 0);
		});

		it("leaves out an svg that is too big to be a picture, and takes its size only from plain numbers", async () => {
			const view = await sanitizer([], false);
			const big = "<svg><path d=\"" + "M0 0L1 1".repeat(40000) + "\"/></svg>";
			assert.equal(view.sanitizeHtml("<p>a</p>" + big + "<p>b</p>"), "<p>a</p><p>b</p>");
			assert.match(view.sanitizeHtml("<svg width=\"expression(1)\" height=\"50%\" style=\"background:url(http://evil.example/a.png)\"><rect/></svg>"),
				/^<img src="data:image\/svg\+xml;charset=utf-8,[^"]*" height="50%" style="background:url\(&quot;about:invalid&quot;\)">$/);
		});

		it("fetches the style sheets a mail links to or imports once remote content is allowed, and cleans them like its own", async () => {
			const mail = "<html><head><link rel=\"stylesheet\" href=\"https://cdn.example.org/css/a.css\">" +
				"<link rel=\"STYLESHEET\" href=\"//cdn.example.org/css/b.css\" media=\"screen\">" +
				"<link rel=\"stylesheet\" href=\"https://cdn.example.org/css/print.css\" media=\"print\">" +
				"<link rel=\"alternate stylesheet\" href=\"https://cdn.example.org/css/alt.css\">" +
				"<link rel=\"stylesheet\" href=\"local.css\"><link rel=\"stylesheet\" href=\"file:///etc/passwd\">" +
				"<link rel=\"stylesheet\" href=\"https://cdn.example.org/css/a.css\">" +
				"<style>@import url(\"https://fonts.example.org/f.css\"); @import 'https://cdn.example.org/css/p.css' print; p { color: red }</style>" +
				"</head><body><p>x</p></body></html>";
			const wanted = ["https://cdn.example.org/css/a.css", "https://cdn.example.org/css/b.css", "https://fonts.example.org/f.css"];

			// Not allowed: the bar, and nothing is fetched
			let view = await sanitizer([], false);
			const fetched = [];
			view.fetchStyleSheet = (url, callback) => {
				fetched.push({url, callback});
				return {abort() {}};
			};
			view.remoteContentWasBlocked = false;
			let html = view.sanitizeHtml(mail);
			assert.equal(view.wasRemoteContentBlocked(), true);
			assert.doesNotMatch(html, /example\.org|<link|import/);
			view.$.wrapper.setContent(html);
			view.loadRemoteStyleSheets();
			assert.equal(fetched.length, 0);
			view.remoteStyleSheets = ["https://cdn.example.org/css/a.css"];
			view.loadRemoteStyleSheets();
			assert.equal(fetched.length, 0, "whatever was noted");

			// Allowed: each once, in order, none of the others
			view.setAllowRemoteContent(true);
			view.remoteContentWasBlocked = false;
			html = view.sanitizeHtml(mail);
			assert.equal(view.wasRemoteContentBlocked(), false);
			assert.doesNotMatch(html, /example\.org|<link|import/);
			assert.deepEqual(Array.from(view.remoteStyleSheets), wanted);
			view.$.wrapper.setContent(html);
			view.loadRemoteStyleSheets();
			assert.deepEqual(fetched.map((f) => f.url), wanted);

			// They arrive out of order, and go in in the order asked for
			fetched[1].callback("* { box-sizing: border-box } .b { color: blue; background: url(data:image/gif;base64,AAAA) } .b::after { content: '</style><img src=x onerror=y()>' }");
			fetched[2].callback("@import url(https://evil.example/more.css); @font-face { font-family: F; src: url(f.woff) }\n" +
				"body { margin: 0 } p { font-family: F; background: url('../img/bg.png'), url(/root.png), url(//other.example.org/o.png), url(javascript:x) }");
			fetched[0].callback(".a { color: green }");
			const sheets = Array.from(view.wrapperNode.querySelectorAll("style"));
			assert.deepEqual(sheets.map((el) => el.getAttribute("data-remote-sheet")), ["0", "1", "2", null]);
			assert.equal(view.wrapperNode.querySelectorAll("img").length, 0, "a sheet is text, whatever is in it");
			assert.match(sheets[0].textContent, /\.divhtmlview-wrapper \.a \{ color: green; \}/);
			assert.match(sheets[1].textContent, /\.divhtmlview-wrapper \* \{ box-sizing: border-box; \}/);
			assert.match(sheets[1].textContent, /url\("?data:image\/gif;base64,AAAA"?\)/);
			assert.match(sheets[2].textContent, /url\("https:\/\/cdn\.example\.org\/img\/bg\.png"\)|url\("https:\/\/fonts\.example\.org\/img\/bg\.png"\)/);
			assert.match(sheets[2].textContent, /url\("https:\/\/fonts\.example\.org\/root\.png"\), url\("https:\/\/other\.example\.org\/o\.png"\), url\("about:invalid"\)/);
			assert.doesNotMatch(sheets[2].textContent, /evil\.example|import|javascript/);
			assert.match(sheets[2].textContent, /^\.divhtmlview-wrapper \{ margin: 0px; \}$/m, "body is the message");
			assert.equal(fetched.length, 3, "what a fetched sheet imports is not followed");
			assert.equal(view.remoteStyleSheets.length, 0, "nor kept for later");

			// A sheet that arrives for a message no longer on show is dropped
			html = view.sanitizeHtml(mail);
			view.$.wrapper.setContent(html);
			view.loadRemoteStyleSheets();
			assert.equal(fetched.length, 6);
			view.$.wrapper.setContent(view.sanitizeHtml("<p>the next mail</p>"));
			view.loadRemoteStyleSheets();
			fetched[3].callback(".late { color: red }");
			assert.equal(view.wrapperNode.querySelectorAll("style").length, 0);
			assert.equal(fetched.length, 6);
		});

		it("asks for at most eight style sheets, and for none that is not on the network", async () => {
			const view = await sanitizer([], true);
			let mail = "";
			for (let i = 0; i < 12; i++) {
				mail += "<link rel=\"stylesheet\" href=\"http://cdn.example.org/" + i + ".css\">";
			}
			view.sanitizeHtml(mail + "<link rel=\"stylesheet\" href=\"data:text/css,p{}\"><link rel=\"stylesheet\" href=\"cid:one@x\"><link rel=\"icon\" href=\"http://cdn.example.org/i.css\">");
			assert.equal(view.remoteStyleSheets.length, 8);
			assert.equal(view.remoteStyleSheets[7], "http://cdn.example.org/7.css");
		});

		it("cleans a 300 KB newsletter completely", async (t) => {
			const view = await sanitizer([inlinePart("p1", "logo10@x", {path: "/a/logo.png"})], false);
			const mail = newsletter(300 * 1024);
			view.remoteContentWasBlocked = false;
			const start = process.hrtime.bigint();
			const html = view.sanitizeHtml(mail);
			t.diagnostic("sanitizeHtml of " + mail.length + " bytes in jsdom: " + (Number(process.hrtime.bigint() - start) / 1e6).toFixed(0) + " ms");

			assert.ok(!html.includes("cdn.example.org"), "no remote image or css url is left");
			assert.equal(view.wasRemoteContentBlocked(), true);
			const articles = mail.match(/<h2/g).length;
			assert.equal(html.match(/<h2/g).length, articles, "all of it is there");
			assert.equal(html.match(/<a href="https:\/\/example\.org\/article\//g).length, articles, "with its links");
			assert.match(html, /<img src="file:\/\/\/a\/logo\.png" width="40" height="40">/);
			assert.match(html, /\.divhtmlview-wrapper \.btn \{/);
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

		it("gives the turn of a download that was cancelled to the next", async () => {
			const card = await openMailCard();
			const parts = [1, 2, 3, 4, 5].map((n) => inlinePart("p" + n, "c" + n + "@x"));
			await show(card, message("m1", parts), parts.map((p) => img(p.contentId)).join(""));
			assert.deepEqual(requested(), ["p1", "p2", "p3", "p4"]);

			// Cancelled where it is shared from (another card showing the mail)
			const other = card.win.enyo.create({kind: "SharedAttachment", message: {_id: "m1", folderId: INBOX}, part: parts[1]});
			other.cancel();
			await page.env.settle();
			assert.deepEqual(requested(), ["p1", "p2", "p3", "p4", "p5"]);
			assert.equal(waiting(card.view), 5);
			other.destroy();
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
			// Pictures the sender attached and also put into the body: listed,
			// as attachments are, and fetched for the body
			await show(card, message("m1", [inlinePart("p1", "one@x", {type: "attachment"}), inlinePart("p2", "two@x", {type: "attachment"})]),
				img("one@x") + img("two@x"));
			const errors = [];
			card.win.MailErrorDialog.displayError = (owner, params) => errors.push(params.caption);
			const drawer = card.display.$.attachments;
			assert.deepEqual(plain(drawer.attachments).map((p) => p._id), ["p1", "p2"]);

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
			assert.deepEqual(plain(drawer.attachments).map((p) => p._id), ["big"], "its row stays where the user tapped it");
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
			assert.equal(listeners(card.win, "a1"), 1, "the body's");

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

	describe("the attachments list", () => {
		const listed = (drawer) => plain(drawer.attachments).map((p) => p._id);
		const rows = (drawer) => Object.keys(drawer.$).filter((n) => /^attachmentItem_/.test(n)).length;
		const PDF = {_id: "pdf", type: "attachment", name: "report.pdf", mimeType: "application/pdf", estimatedSize: 9 * KB, path: "/a/report.pdf"};

		it("does not list the inline images the body shows, or is fetching", async () => {
			const card = await openMailCard();
			const drawer = card.display.$.attachments;
			const msg = message("m1", [
				inlinePart("shown", "shown@x", {path: "/a/shown.png"}),
				inlinePart("fetching", "fetching@x"),
				PDF,
				inlinePart("unreferenced", "unreferenced@x", {path: "/a/unreferenced.png"}),
				inlinePart("big", "big@x", {estimatedSize: 5 * MB}),
				inlinePart("noid", undefined, {name: "photo.jpg"}),
				inlinePart("attached", "attached@x", {type: "attachment", path: "/a/attached.png"})
			]);
			bodies.set(msg.parts[0].path, img("shown@x") + img("fetching@x") + img("big@x") + img("attached@x"));
			luna().db.seed([msg]);
			card.pane.setMessage(JSON.parse(JSON.stringify(msg)));
			// Before the body is there: none of the inline images, so that
			// no row shows and goes again
			assert.deepEqual(listed(drawer), ["pdf", "noid", "attached"]);

			await page.env.settle();
			assert.deepEqual(requested(), ["fetching"]);
			assert.deepEqual(listed(drawer), ["pdf", "unreferenced", "big", "noid", "attached"],
				"the attachment, the picture the body does not use, the one over the limit, one without a content id, and a picture that is an attachment as well");
			assert.equal(rows(drawer), 5, "no row is made for the others");
			assert.equal(String(drawer.$.count.content), "5");
			assert.equal(drawer.$.summary.content, "report.pdf, image.png, image.png, photo.jpg, image.png");
			assert.equal(card.win.enyo.application._uniqueAttachmentCache.shown, undefined, "nothing of the list holds a hidden part");

			await downloaded("fetching", "/a/fetching.png");
			assert.deepEqual(listed(drawer), ["pdf", "unreferenced", "big", "noid", "attached"]);
			assert.deepEqual(otherErrors(), []);
		});

		it("lists every inline part of a mail whose body shows none", async () => {
			const card = await openMailCard();
			const drawer = card.display.$.attachments;
			await show(card, message("m1", [inlinePart("p1", "one@x", {path: "/a/1.png"}), inlinePart("p2", "two@x")]), "<p>No pictures in the text</p>");
			assert.deepEqual(listed(drawer), ["p1", "p2"]);
			assert.equal(rows(drawer), 2);
			assert.deepEqual(requested(), []);
			assert.deepEqual(otherErrors(), []);
		});

		it("lists an inline image whose download failed, to be fetched with a tap", async () => {
			const card = await openMailCard();
			const drawer = card.display.$.attachments;
			const errors = [];
			card.win.MailErrorDialog.displayError = (owner, params) => errors.push(params.caption);
			await show(card, message("m1", [inlinePart("p1", "one@x"), inlinePart("p2", "two@x"), PDF]), img("one@x") + img("two@x"));
			assert.deepEqual(listed(drawer), ["pdf"]);
			assert.equal(drawer.$.count.content, "");

			await answer("p1", {returnValue: false, errorCode: 1234, errorText: "no such part"});
			assert.deepEqual(listed(drawer), ["p1", "pdf"], "p2 is still being fetched");
			assert.equal(String(drawer.$.count.content), "2");
			assert.deepEqual(errors, [], "nobody asked for it");

			// A tap on its row now fetches it, and says so if that fails too
			drawer.getItemForPart(drawer.attachments[0]).download();
			await page.env.settle();
			assert.deepEqual(requested(), ["p1", "p2", "p1"]);
			await answer("p1", {returnValue: false, errorCode: 1234, errorText: "no such part"});
			assert.deepEqual(errors, ["Unable to Download Attachment"]);

			drawer.getItemForPart(drawer.attachments[0]).download();
			await page.env.settle();
			await downloaded("p1", "/a/1.png");
			assert.equal(images(card.view)[0], "file:///a/1.png");
			assert.deepEqual(listed(drawer), ["p1", "pdf"]);
			assert.deepEqual(otherErrors(), []);
		});

		it("saves what is listed with Save All, not the pictures in the body", async () => {
			const card = await openMailCard();
			const drawer = card.display.$.attachments;
			await show(card, message("m1", [
				inlinePart("shown", "shown@x", {path: "/var/file-cache/shown.png"}),
				PDF,
				inlinePart("unreferenced", "unreferenced@x", {name: "extra.png", path: "/var/file-cache/extra.png"})
			]), img("shown@x"));
			assert.deepEqual(listed(drawer), ["pdf", "unreferenced"]);

			drawer.doSaveAll();
			await page.env.settle();
			assert.deepEqual(plain(luna().callsTo("palm://com.palm.filecache/CopyCacheObject").map((c) => c.payload)),
				[{pathName: "/a/report.pdf", fileName: "report.pdf"}, {pathName: "/var/file-cache/extra.png", fileName: "extra.png"}]);
			assert.deepEqual(otherErrors(), []);
		});
	});

	describe("an image attachment's row and preview", () => {
		const photo = (id, extra = {}) => Object.assign({_id: id, type: "attachment", name: "Photo 1.JPG", mimeType: "application/octet-stream",
			estimatedSize: 300 * KB, path: ""}, extra);
		const row = (item) => ({
			icon: item.$.itemIcon.getClassName(),
			thumbnail: item.$.itemThumbnail.getShowing() ? item.$.itemThumbnail.getSrc() : null
		});

		it("shows the downloaded picture itself as the row's icon", async () => {
			const card = await openMailCard();
			const drawer = card.display.$.attachments;
			await show(card, message("m1", [
				photo("there", {path: "/var/lib/mojomail-eas/att/Photo 1 (2).JPG"}),
				photo("notyet"),
				photo("huge", {path: "/a/huge.jpg", estimatedSize: 4 * MB + 1}),
				photo("typed", {name: "scan", mimeType: "image/webp", path: "/a/scan"}),
				photo("tiff", {name: "fax.tiff", mimeType: "image/tiff", path: "/a/fax.tiff"}),
				{_id: "pdf", type: "attachment", name: "report.pdf", mimeType: "application/pdf", path: "/a/report.pdf"}
			]), "<p>See attached</p>");
			const item = (id) => drawer.getItemForPart(drawer.attachments.find((p) => p._id === id));

			assert.deepEqual(row(item("there")), {icon: "attachment-icon attachment-thumbnail", thumbnail: "file:///var/lib/mojomail-eas/att/Photo%201%20%282%29.JPG"});
			assert.deepEqual(row(item("notyet")), {icon: "attachment-icon image", thumbnail: null}, "an image by its name, whatever EAS calls it");
			assert.deepEqual(row(item("huge")), {icon: "attachment-icon image", thumbnail: null}, "not decoded for an icon");
			assert.deepEqual(row(item("typed")), {icon: "attachment-icon attachment-thumbnail", thumbnail: "file:///a/scan"});
			assert.deepEqual(row(item("tiff")), {icon: "attachment-icon image", thumbnail: null}, "not a type the page can draw");
			assert.deepEqual(row(item("pdf")), {icon: "attachment-icon pdf", thumbnail: null});

			item("notyet").$.sharedAttachment.download();
			await page.env.settle();
			await downloaded("notyet", "/a/photo.jpg");
			assert.deepEqual(row(item("notyet")), {icon: "attachment-icon attachment-thumbnail", thumbnail: "file:///a/photo.jpg"});
			assert.doesNotMatch(drawer.hasNode().innerHTML, /extractfs/);
			assert.deepEqual(otherErrors(), []);
		});

		it("previews every image type the page can draw from its file, and hands the others to their app", async () => {
			const card = await openMailCard();
			const drawer = card.display.$.attachments;
			await show(card, message("m1", []), "<p>See attached</p>");
			// The pop-up and its ImageView need a layout jsdom does not do:
			// what the view is given, and that the pop-up is opened, is seen here
			const shown = [];
			let given;
			drawer.$.preview.validateComponents();
			drawer.$.imageView.setCenterSrc = (src) => {
				given = src;
			};
			drawer.$.preview.openAtCenter = () => shown.push(given);
			// Which app opens a file is asked by its extension, then by its type:
			// the two questions Email may ask (application.launcher).
			// getResourceInfo is for appmanager.management only, and is refused.
			const HANDLERS = {pdf: "org.example.pdf", "image/tiff": "org.example.pictures", xyz: "org.example.xyz", noapp: ""};
			const TYPES = {pdf: "application/x-pdf-as-the-app-manager-has-it", xyz: "application/x-xyz"};
			luna().on("palm://com.palm.applicationManager/getHandlerForExtension", (p) =>
				HANDLERS[p.extension] !== undefined ? {returnValue: true, mimeType: TYPES[p.extension] || p.extension, appId: HANDLERS[p.extension]} : {returnValue: false, errorCode: "No mime type mapped to extension " + p.extension});
			luna().on("palm://com.palm.applicationManager/getHandlerForMimeType", (p) =>
				HANDLERS[p.mimeType] ? {returnValue: true, mimeType: p.mimeType, appId: HANDLERS[p.mimeType]} : {returnValue: false, errorCode: "No handler mapped to this mimeType"});
			luna().on("palm://com.palm.applicationManager/open", () => ({returnValue: true}));
			const asked = () => luna().callsTo("palm://com.palm.applicationManager/getHandlerForExtension").length +
				luna().callsTo("palm://com.palm.applicationManager/getHandlerForMimeType").length;
			const opened = () => plain(luna().callsTo("palm://com.palm.applicationManager/open").map((c) => c.payload));
			for (const [name, type] of [["a b.png", "application/octet-stream"], ["a.jpg", undefined], ["a.jpeg", "image/jpeg"], ["a.gif", "image/gif"],
				["a.webp", "application/octet-stream"], ["a.bmp", "application/octet-stream"], ["a.svg", "application/octet-stream"]]) {
				drawer.showAttachment({_id: name, type: "attachment", name, mimeType: type, path: "/var/file-cache/att/" + name});
			}
			assert.deepEqual(shown, ["file:///var/file-cache/att/a%20b.png", "file:///var/file-cache/att/a.jpg", "file:///var/file-cache/att/a.jpeg",
				"file:///var/file-cache/att/a.gif", "file:///var/file-cache/att/a.webp", "file:///var/file-cache/att/a.bmp", "file:///var/file-cache/att/a.svg"]);
			assert.equal(asked(), 0, "none of them went to another app");

			// Copy To Photos: for what the file cache holds, and not for a gif
			drawer.showAttachment({_id: "g", type: "attachment", name: "a.gif", path: "/var/file-cache/att/a.gif"});
			assert.equal(drawer.$.copyButton.getShowing(), false);
			drawer.showAttachment({_id: "p", type: "attachment", name: "a.png", path: "/var/lib/mojomail-eas/att/a.png"});
			assert.deepEqual([drawer.$.copyButton.getShowing(), drawer.$.copyButton.getDisabled()], [true, true]);
			drawer.showAttachment({_id: "p", type: "attachment", name: "a.png", path: "/var/file-cache/att/a.png"});
			assert.deepEqual([drawer.$.copyButton.getShowing(), drawer.$.copyButton.getDisabled()], [true, false]);

			shown.length = 0;
			drawer.showAttachment({_id: "t", type: "attachment", name: "fax.tiff", mimeType: "image/tiff", path: "/a/fax.tiff"});
			drawer.showAttachment({_id: "d", type: "attachment", name: "report.pdf", mimeType: "application/octet-stream", path: "/a/report.pdf"});
			await page.env.settle();
			assert.deepEqual(shown, []);
			// The tiff after the pdf: its extension is not known, its type is
			assert.deepEqual(opened(), [
				{id: "org.example.pdf", params: {target: "file:///a/report.pdf", mimeType: "application/pdf", fileName: "report.pdf"}},
				{id: "org.example.pictures", params: {target: "file:///a/fax.tiff", mimeType: "image/tiff", fileName: "fax.tiff"}}]);
			assert.equal(luna().callsTo("palm://com.palm.applicationManager/getResourceInfo").length, 0);

			// A name without an extension goes by its type; what nothing opens says so
			const errors = [];
			drawer.cantFindAppError = (sender, response, request) => errors.push([request.fileName, request.mimeType]);
			drawer.showAttachment({_id: "n", type: "attachment", name: "scan", mimeType: "image/tiff", path: "/a/att_1"});
			drawer.showAttachment({_id: "u", type: "attachment", name: "data.zzz", mimeType: "application/x-unknown", path: "/a/data.zzz"});
			drawer.showAttachment({_id: "o", type: "attachment", name: "blob", mimeType: "application/octet-stream", path: "/a/att_2"});
			await page.env.settle();
			assert.deepEqual(plain(luna().callsTo("palm://com.palm.applicationManager/getHandlerForMimeType").map((c) => c.payload.mimeType)),
				["image/tiff", "image/tiff", "application/x-unknown"], "octet-stream is no type to ask by");
			assert.deepEqual(opened().slice(2), [{id: "org.example.pictures", params: {target: "file:///a/att_1", mimeType: "image/tiff", fileName: "scan"}}]);
			assert.deepEqual(errors, [["blob", "application/octet-stream"], ["data.zzz", "application/x-unknown"]], "the one with nothing to ask by first");

			// The file's own extension where the name has none; the app
			// manager's type where Email knows none; and no app, no opening
			errors.length = 0;
			drawer.showAttachment({_id: "f", type: "attachment", name: "scan", mimeType: "application/octet-stream", path: "/a.b/att_3.pdf"});
			await page.env.settle();
			drawer.showAttachment({_id: "x", type: "attachment", name: "plan.xyz", mimeType: "application/octet-stream", path: "/a/att_4"});
			await page.env.settle();
			drawer.showAttachment({_id: "y", type: "attachment", name: "thing.noapp", mimeType: "application/octet-stream", path: "/a/att_5"});
			await page.env.settle();
			assert.deepEqual(opened().slice(3), [
				{id: "org.example.pdf", params: {target: "file:///a.b/att_3.pdf", mimeType: "application/pdf", fileName: "scan"}},
				{id: "org.example.xyz", params: {target: "file:///a/att_4", mimeType: "application/x-xyz", fileName: "plan.xyz"}}]);
			assert.deepEqual(errors, [["thing.noapp", "application/octet-stream"]]);
			assert.deepEqual(otherErrors(), []);
		});

		it("tells an image the page can show by its type, its file or its name", async () => {
			const card = await openMailCard();
			const util = card.win.EmailApp.Util;
			const type = (part) => util.viewableImageType(part);
			assert.equal(type({mimeType: "image/png"}), "image/png");
			assert.equal(type({mimeType: "IMAGE/JPEG", name: "x"}), "image/jpeg");
			assert.equal(type({mimeType: "application/octet-stream", name: "image.png", path: ""}), "image/png");
			assert.equal(type({mimeType: "application/octet-stream", name: "noextension", path: "/a/att_1.GIF"}), "image/gif");
			assert.equal(type({name: "drawing.svg"}), "image/svg+xml");
			assert.equal(type({name: "new.webp"}), "image/webp");
			assert.equal(type({mimeType: "image/tiff", name: "fax.tiff"}), undefined);
			assert.equal(type({mimeType: "application/pdf", name: "looks-like.png"}), undefined, "a type that says something is believed");
			assert.equal(type({mimeType: "application/octet-stream", name: "report.pdf"}), undefined);

			assert.equal(util.fileUrl("/a/b c/d#1?'(x)\".png"), "file:///a/b%20c/d%231%3F%27%28x%29%22.png");
			assert.equal(util.fileUrl("file:///a/b.png"), "file:///a/b.png");
			assert.equal(util.fileUrl(""), "");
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
