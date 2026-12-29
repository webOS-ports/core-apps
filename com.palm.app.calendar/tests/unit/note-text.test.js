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

// Calendar: an event's note as the detail view shows it (app/shared/NoteText.js).
// The notes are the forms Exchange sends for a Teams meeting: its own text
// version of the invitation, and the HTML. Needs neither Enyo nor a root
// filesystem.
"use strict";

const {describe, it} = require("node:test");
const assert = require("node:assert/strict");
const NoteText = require("../../app/shared/NoteText.js");

const MEETING = "https://teams.microsoft.com/l/meetup-join/19%3ameeting_AbC%40thread.v2/0?context=%7b%22Tid%22%3a%221%22%7d";
const RULE = "_".repeat(80);

// What Exchange makes of a Teams invitation when asked for plain text.
const EXCHANGE_TEXT = [
	"Agenda: budget.",
	RULE,
	"Microsoft Teams meeting",
	"Join: https://teams.microsoft.com/meet/123?p=xYz",
	"Meeting ID: 123",
	"________________________________",
	"Need help?<https://aka.ms/JoinTeamsMeeting?omkt=en-US> | System reference<" + MEETING + ">",
	"Tenant key: room@example.com<mailto:room@example.com>",
	"More info<https://www.example.com/msteams?confid=1&tenantkey=a>",
	"[Company Logo]",
	RULE,
	""
].join("\r\n");

describe("NoteText.htmlToText", () => {
	it("keeps the text and drops the markup", () => {
		assert.equal(NoteText.htmlToText("<html><body><p>Hello\r\n   <b>world</b></p></body></html>"), "Hello world");
		assert.equal(NoteText.htmlToText(
			"<html><head><title>T</title><STYLE><!-- p { x: 1 } --></STYLE></head>" +
			"<!-- converted from text --><body><script>var a = '<p>';</script>Body</body></html>"), "Body");
	});

	it("starts a line for a paragraph, a break and a row, and keeps one empty line", () => {
		assert.equal(NoteText.htmlToText(
			"<div><p>one</p><p>two</p><p>&nbsp;</p><p>&nbsp;</p><p>three<br>four</p></div>"),
			"one\ntwo\n\nthree\nfour");
		assert.equal(NoteText.htmlToText("<table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>"), "a b\nc");
	});

	it("writes a link the way Exchange's text does", () => {
		assert.equal(NoteText.htmlToText(
			"<p>Join: <a href=\"https://t.example/meet/1?p=a&amp;b=c\"><span>https://t.example/meet/1?p=a&amp;b=c</span></a></p>"),
			"Join: https://t.example/meet/1?p=a&b=c");
		assert.equal(NoteText.htmlToText(
			"<a href='https://aka.example/help'>Need help?</a> | <A HREF=https://t.example/o?a=1&amp;b=2>Options</A>"),
			"Need help?<https://aka.example/help> | Options<https://t.example/o?a=1&b=2>");
		assert.equal(NoteText.htmlToText("<a href=\"#top\">top</a> <a href=\"https://example.org/\"></a>"), "top https://example.org/");
		assert.equal(NoteText.htmlToText("<p><img src=\"cid:1\" alt=\"Company Logo\"></p>"), "[Company Logo]");
	});

	it("decodes character references, and leaves what is none", () => {
		assert.equal(NoteText.htmlToText("<p>a &lt; b &amp; c &gt; &quot;d&quot; &euro; &#233; &#x2013; &bogus; & x</p>"),
			"a < b & c > \"d\" \u{20AC} \u{E9} \u{2013} &bogus; & x");
		assert.equal(NoteText.htmlToText("<p>&#0;&#xD800;&#x110000;x</p>"), "x");
		// Text that only looks like markup after decoding stays text.
		assert.equal(NoteText.htmlToText("<p>&lt;b&gt;not bold&lt;/b&gt;</p>"), "<b>not bold</b>");
	});

	it("is empty for Exchange's HTML of an event without a note", () => {
		assert.equal(NoteText.toHtml(
			"<html><head><meta name=\"Generator\" content=\"Microsoft Exchange Server\">\r\n" +
			"<!-- converted from text --><style><!-- .EmailQuote { margin-left: 1pt; } --></style></head>\r\n" +
			"<body>\r\n<font size=\"2\"><span style=\"font-size:11pt;\"><div class=\"PlainText\">&nbsp;</div></span></font>\r\n" +
			"</body>\r\n</html>\r\n"), "");
	});

	it("ends at markup that is cut off", () => {
		assert.equal(NoteText.htmlToText("<p>cut</p><style>p {"), "cut");
		assert.equal(NoteText.htmlToText("<p>cut</p><!-- never closed"), "cut");
	});
});

describe("NoteText.toText", () => {
	it("leaves plain text alone, but for its line ends", () => {
		assert.equal(NoteText.toText("a < b\r\n  c &amp; d"), "a < b\n  c &amp; d");
		assert.equal(NoteText.toText("<https://example.org/a> see this"), "<https://example.org/a> see this");
		assert.equal(NoteText.toText(undefined), "");
		assert.equal(NoteText.toText(null), "");
	});

	it("takes the text of an HTML note", () => {
		assert.equal(NoteText.isHtml("\r\n <html><body>x</body></html>"), true);
		assert.equal(NoteText.isHtml("<3"), false);
		assert.equal(NoteText.toText("<!DOCTYPE html><html><body>x</body></html>"), "x");
	});
});

describe("NoteText.parse", () => {
	const flat = (note) => NoteText.parse(note).map((line) => line.map((p) =>
		p.rule ? "---" : p.link ? "[" + p.label + "](" + p.link + ")" : p.text).join(""));

	it("names a link after the label Exchange put before it", () => {
		assert.deepEqual(flat(EXCHANGE_TEXT), [
			"Agenda: budget.",
			"---",
			"Microsoft Teams meeting",
			// The short link is opened as the meeting it stands for.
			"Join: [https://teams.microsoft.com/meet/123?p=xYz](" + MEETING + ")",
			"Meeting ID: 123",
			"---",
			"[Need help?](https://aka.ms/JoinTeamsMeeting?omkt=en-US) | [System reference](" + MEETING + ")",
			"[Tenant key: room@example.com](mailto:room@example.com)",
			"[More info](https://www.example.com/msteams?confid=1&tenantkey=a)",
			"[Company Logo]",
			"---",
			""
		]);
	});

	it("makes a link of an address on its own", () => {
		assert.deepEqual(flat("See https://example.org/a_(b). Or (https://example.org/c), <https://example.org/d>!"), [
			"See [https://example.org/a_(b)](https://example.org/a_(b)). Or ([https://example.org/c](https://example.org/c)), " +
			"[https://example.org/d](https://example.org/d)!"
		]);
		assert.deepEqual(flat("<mailto:ann@example.com>"), ["[ann@example.com](mailto:ann@example.com)"]);
	});

	it("leaves the short Teams link alone when the note names no meeting", () => {
		assert.deepEqual(flat("Join: https://teams.microsoft.com/meet/123?p=xYz"),
			["Join: [https://teams.microsoft.com/meet/123?p=xYz](https://teams.microsoft.com/meet/123?p=xYz)"]);
		assert.equal(NoteText.teamsMeetingLink("no meeting here"), "");
		assert.equal(NoteText.teamsMeetingLink(EXCHANGE_TEXT), MEETING);
		assert.equal(NoteText.isTeamsMeeting(MEETING), true);
		assert.equal(NoteText.isTeamsMeeting("https://teams.microsoft.com/meet/123"), false);
	});

	it("reads the HTML invitation as it reads the text one", () => {
		const html = "<html><body><p>Agenda: budget.</p><p>" + RULE + "</p><p><b>Microsoft Teams meeting</b></p>" +
			"<p>Join: <a href=\"https://teams.microsoft.com/meet/123?p=xYz\">https://teams.microsoft.com/meet/123?p=xYz</a></p>" +
			"<p><a href=\"https://aka.ms/JoinTeamsMeeting?omkt=en-US\">Need help?</a> | <a href=\"" + MEETING + "\">System reference</a></p>" +
			"</body></html>";
		assert.deepEqual(flat(html), [
			"Agenda: budget.",
			"---",
			"Microsoft Teams meeting",
			"Join: [https://teams.microsoft.com/meet/123?p=xYz](" + MEETING + ")",
			"[Need help?](https://aka.ms/JoinTeamsMeeting?omkt=en-US) | [System reference](" + MEETING + ")"
		]);
	});
});

describe("NoteText.toHtml", () => {
	it("escapes the text and the addresses", () => {
		assert.equal(NoteText.toHtml("a <b> & \"c\"\nDocs<https://example.org/?a=1&b=\u{27}2>"),
			"a &lt;b&gt; &amp; &quot;c&quot;<br>" +
			"<a class=\"note-link\" href=\"https://example.org/?a=1&amp;b=&#39;2\">Docs</a>");
	});

	it("makes no link of an address the system should not be handed", () => {
		assert.equal(NoteText.toHtml("<a href=\"javascript:alert(1)\">x</a> <script>alert(2)</script>y</p>"),
			"x&lt;javascript:alert(1)&gt; y");
		assert.equal(NoteText.toHtml("Run<javascript:alert(1)> file:///etc/passwd"), "Run&lt;javascript:alert(1)&gt; file:///etc/passwd");
		assert.doesNotMatch(NoteText.toHtml("<p><a href=\"https://example.org/&quot; onclick=&quot;x()\">l</a></p>"), /"\s*onclick="x/);
	});

	it("draws a rule for a line of underscores, without an empty line around it", () => {
		assert.equal(NoteText.toHtml("above\r\n" + RULE + "\r\nbelow"), "above<hr class=\"note-rule\">below");
		assert.equal(NoteText.toHtml("a\n\nb"), "a<br><br>b");
		assert.equal(NoteText.toHtml(""), "");
	});
});
