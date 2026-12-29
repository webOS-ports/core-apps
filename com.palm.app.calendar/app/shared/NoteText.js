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

/*
 An event's note, made fit to show.

 A note is plain text, but what the servers send is not always: an Exchange
 meeting's note is the text Exchange made of the HTML invitation, with every
 link written as Label<https://...> between rules of underscores, and some
 notes are the HTML itself (older Exchange rows, Google's descriptions).
 Shown as they are stored, that is markup and addresses of several lines.

 toHtml() gives the HTML for the detail view: the text, links that can be
 tapped and carry their label, a rule for a line of underscores. The stored
 note is not changed, and the editor keeps showing it as it is.

 No Enyo in here, so that it can be tested on its own.
 */
(function defineNoteText(root) {
    "use strict";

    var ENTITIES = {
            amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ",
            ndash: "\u2013", mdash: "\u2014", hellip: "\u2026",
            lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201C", rdquo: "\u201D",
            bull: "\u2022", middot: "\u00B7", copy: "\u00A9", reg: "\u00AE",
            trade: "\u2122", euro: "\u20AC", pound: "\u00A3", deg: "\u00B0",
            laquo: "\u00AB", raquo: "\u00BB"
        },
        BLOCK = "p|div|tr|li|ul|ol|table|blockquote|hr|pre|h[1-6]",
        // Stand-ins while the tags are taken out: the brackets of a link, the
        // edge of a block element, a no-break space.
        OPEN = "\u0001", CLOSE = "\u0002", EDGE = "\u0003", NBSP = "\u0004",
        // What a link may open. Anything else in a note stays text.
        LINK = /^(?:https?:\/\/|mailto:|tel:)[^\s<>"]+$/i,
        TEAMS_MEETING = /^https:\/\/teams\.(?:microsoft|live)\.com\/l\/meetup-join\//i,
        TEAMS_SHORT = /^https:\/\/teams\.(?:microsoft|live)\.com\/meet\//i;

    function all(what) {
        return new RegExp(what, "g");
    }

    function decodeEntities(text) {
        return text.replace(/&(#[xX]?[0-9a-fA-F]+|[a-zA-Z]+);/g, function (whole, name) {
            var code;
            if (name.charAt(0) === "#") {
                code = /^#[xX][0-9a-fA-F]+$/.test(name) ? parseInt(name.slice(2), 16)
                     : /^#[0-9]+$/.test(name) ? parseInt(name.slice(1), 10) : NaN;
                if (isNaN(code)) {
                    return whole;
                }
                if (!(code > 0 && code <= 0x10FFFF) || (code >= 0xD800 && code <= 0xDFFF)) {
                    return "";
                }
                return code === 0xA0 ? " " : String.fromCodePoint(code);
            }
            return Object.prototype.hasOwnProperty.call(ENTITIES, name) ? ENTITIES[name] : whole;
        });
    }

    function escapeHtml(text) {
        return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
                           .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    }

    /** An HTML document or fragment: it opens with a tag and closes one somewhere. */
    function isHtml(note) {
        return /^\s*<[a-zA-Z!][\s\S]*<\//.test(note || "");
    }

    /** The text of an HTML note: a line per block element, links as Label<url>. */
    function htmlToText(html) {
        var text = String(html)
            .replace(/[\u0001-\u0004]/g, "")
            .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
            .replace(/<(head|style|script|title)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
            .replace(/\s+/g, " ");

        // Links first: the address is in the tag, which goes away below.
        text = text.replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, function (whole, attributes, inner) {
            var match = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attributes),
                href = match ? (match[1] || match[2] || match[3] || "") : "",
                label = decodeEntities(inner.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
            if (!href || href.charAt(0) === "#" || label === decodeEntities(href)) {
                return inner;
            }
            // The address keeps its character references; they are decoded
            // with the rest of the text.
            return label ? inner + OPEN + href + CLOSE : href;
        });
        text = text
            .replace(/<img\b[^>]*?\salt\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/gi, function (whole, a, b) {
                var alt = (a || b || "").trim();
                return alt ? "[" + alt + "]" : "";
            })
            .replace(/<br\b[^>]*>/gi, "\n")
            .replace(new RegExp("<\\/?(?:" + BLOCK + ")\\b[^>]*>", "gi"), EDGE)
            .replace(/<\/t[dh]\s*>/gi, " ")
            .replace(/<(?:\/?[a-zA-Z]|[!?])[^>]*>/g, "");

        // A block's edge ends the line; several of them in a row end it once.
        // A paragraph that holds only a no-break space is an empty line.
        text = text.replace(all(" *(?:" + EDGE + " *)+"), "\n").replace(/&nbsp;|&#160;|&#[xX][aA]0;/g, NBSP);
        text = decodeEntities(text).replace(all(OPEN), "<").replace(all(CLOSE), ">");
        text = text.split("\n").map(function (line) {
            return line.replace(all(NBSP), " ").replace(/ +/g, " ").replace(/^ (?=\S)| +$/g, "");
        }).join("\n");
        return text.replace(/\n{3,}/g, "\n\n").replace(/^\s+|\s+$/g, "");
    }

    /** The note as text: an HTML note's text, any other note as it is. */
    function toText(note) {
        note = note || "";
        return (isHtml(note) ? htmlToText(note) : String(note)).replace(/\r\n?/g, "\n");
    }

    /** The first link to a Teams meeting in a note (it names the meeting's chat), or "". */
    function teamsMeetingLink(note) {
        var found = /https:\/\/teams\.(?:microsoft|live)\.com\/l\/meetup-join\/[^\s<>"]+/i.exec(toText(note));
        return found ? found[0] : "";
    }

    function trimUrl(url) {
        // A full stop or a bracket after an address in a sentence is not part of it.
        var last;
        while (url.length) {
            last = url.charAt(url.length - 1);
            if (".,;:!?']".indexOf(last) === -1 &&
                !(last === ")" && url.split(")").length > url.split("(").length)) {
                break;
            }
            url = url.slice(0, -1);
        }
        return url;
    }

    /**
     The parts of one line: {text} and {link, label}. Exchange's Label<address>
     becomes a link named Label; an address on its own is a link named after
     itself.
     */
    function lineParts(line) {
        var parts = [],
            pattern = /<((?:https?:\/\/|mailto:|tel:)[^\s<>"]+)>|((?:https?:\/\/)[^\s<>"]+)/gi,
            last = 0,
            match, before, lead, label, url;

        function text(value) {
            if (value) {
                parts.push({text: value});
            }
        }

        while ((match = pattern.exec(line))) {
            before = line.slice(last, match.index);
            if (match[1]) {
                // The label is what stands before the bracket, back to the last
                // link or a separator; without one the address names itself.
                // Exchange writes the two without a space between them.
                lead = /\s$/.test(before) ? before : /^(?:.*\s\|\s|\s+)/.exec(before);
                lead = !lead ? "" : typeof lead === "string" ? lead : lead[0];
                label = before.slice(lead.length);
                text(lead);
                url = match[1];
                if (/\S/.test(label)) {
                    parts.push({link: url, label: label.replace(/\s+$/, "")});
                } else {
                    text(label);
                    parts.push({link: url, label: url.replace(/^mailto:/i, "")});
                }
                last = pattern.lastIndex;
            } else {
                url = trimUrl(match[2]);
                text(before);
                parts.push({link: url, label: url});
                last = match.index + url.length;
                pattern.lastIndex = last;
            }
        }
        text(line.slice(last));
        return parts;
    }

    /**
     The note as lines of parts; {rule: true} is a line of underscores or
     dashes, which Outlook and Teams draw as a separator.
     */
    function parse(note) {
        var meeting = teamsMeetingLink(note);
        return toText(note).split("\n").map(function (line) {
            if (/^\s*[_\-=]{8,}\s*$/.test(line)) {
                return [{rule: true}];
            }
            return lineParts(line).map(function (part) {
                // The short "Join" link of a Teams invitation does not say which
                // meeting it is; the long one further down the same note does,
                // and that is the one the system can hand to an app.
                if (part.link && meeting && TEAMS_SHORT.test(part.link)) {
                    return {link: meeting, label: part.label};
                }
                return part;
            });
        });
    }

    /** The note as HTML for the detail view. */
    function toHtml(note) {
        var html = [],
            rule = true;    // nothing to break after yet
        parse(note).forEach(function (line) {
            if (line.length === 1 && line[0].rule) {
                html.push("<hr class=\"note-rule\">");
                rule = true;
                return;
            }
            if (!rule) {
                html.push("<br>");
            }
            rule = false;
            line.forEach(function (part) {
                html.push(part.link && LINK.test(part.link)
                    ? "<a class=\"note-link\" href=\"" + escapeHtml(part.link) + "\">" + escapeHtml(part.label) + "</a>"
                    : escapeHtml(part.link ? part.label : part.text));
            });
        });
        return html.join("");
    }

    var NoteText = {
        isHtml          : isHtml,
        htmlToText      : htmlToText,
        toText          : toText,
        parse           : parse,
        toHtml          : toHtml,
        teamsMeetingLink: teamsMeetingLink,
        isTeamsMeeting  : function isTeamsMeeting(url) { return TEAMS_MEETING.test(url || ""); }
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = NoteText;
    } else {
        root.NoteText = NoteText;
    }
}(this));
