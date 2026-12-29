// @@@LICENSE
//
//      Copyright (c) 2010-2013 LG Electronics, Inc.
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

enyo.kind({
    name: "AbstractHtmlView",
    kind: "Control",

    events: {
        onViewReady: "",
        onLoadFailed: "",
        onLinkClick: "",
        onInspectElement: ""
    },

    published: {
        // Content id -> local file path of the message's inline parts ("" for
        // a part that is not downloaded yet), keyed as cidKeys() gives them.
        // Filled by setInlineParts().
        cidMap: {},
        // Remote (http/https) images are blocked by default for privacy
        // (tracking pixels); the message display offers a "Load Images"
        // affordance that flips this to true and re-renders.
        allowRemoteContent: false
    },

    create: function () {
        this.inherited(arguments);
    },

    // Returns true if the HtmlView is more or less ready and has content displayed
    // The accuracy of this method may depend on the implementation.
    isReady: function () {
        return false;
    },

    activate: function () {
    },
    deactivate: function () {
    },
});

enyo.kind({
    name: "WebviewHtmlView",
    kind: "AbstractHtmlView",

    create: function () {
        this.inherited(arguments);

        this.webviewBodyLoaded = false;
    },

    destroy: function () {
        // FIXME workaround for bug in webview
        try {
            this.inherited(arguments);
        } catch (e) {
            this.error(e);
        }
    },

    createWebview: function () {
        this.createComponent({
            name: "webview",
            kind: "WebView",
            fitRender: false,
            acceptCookies: false,
            enableJavascript: false,
            ignoreMetaTags: true,
            onSingleTap: "webviewTap",
            onUrlRedirected: "doLinkClick",
            onLoadStarted: "webviewLoadStarted",
            onLoadComplete: "webviewLoadComplete",
            onLoadStopped: "webviewLoadStopped"
        });
        this.$.webview.render();
    },

    initWebview: function () {
        if (!this.$.webview) {
            this.createWebview();
            this.setupWebview();
        }
    },

    setupWebview: function () {
        if (this._webviewReady) {
            return;
        }

        this.$.webview.setRedirects([
            {regex: "^file:.*", cookie: "", enable: false},
            {regex: ".*", cookie: "", enable: true}
        ]);

        // Hack to prevent double url loads
        var origUrlChanged = viewControl.urlChanged.bind(viewControl);
        viewControl.urlChanged = function (old) {
            if (viewControl.url !== viewControl._pendingUrl) {
                console.log("calling orig");
                viewControl._pendingUrl = viewControl.url;
                origUrlChanged(old);
            }
        };

        var origLoadStarted = viewControl.loadStarted.bind(viewControl);
        viewControl.loadStarted = function () {
            viewControl._pendingUrl = undefined;
            origLoadStarted();
        }

        this._webviewReady = true;
    },

    // [public]
    loadUrl: function (url) {
        this.initWebview();
        this.$.webview.setUrl(url);
    },

    // [public]
    activate: function () {
        this.initWebview();

        this.log("activating webview");
        this.$.webview.activate();
    },

    // [public]
    deactivate: function () {
        if (this.$.webview) {
            this.$.webview.activate();
        }
    },

    webviewLoadStarted: function () {
        console.log("load started");
        this.webviewBodyLoaded = false;
    },

    webviewLoadComplete: function () {
        this.loadTimer = window.setTimeout(this.webviewReady.bind(this), 1000);
    },

    webviewLoadStopped: function () {
        console.log("load stopped");
        this.webviewBodyLoaded = true;

        this.webviewReady();
    },

    webviewReady: function () {
        if (this.loadTimer) {
            window.clearTimeout(this.loadTimer);
        }

        this.doViewReady();
    },

    webviewTap: function () {
        // TODO
        return true;
    },
});

enyo.kind({
    name: "InlineHtmlView",
    kind: "AbstractHtmlView",

    CID_REGEX: /^cid:/i,
    CSS_RULE_REGEX: /\s*([-\w]+)\s*:\s*([^:;]*)?(;|$)/g,
    CSS_UNSAFE_PROPERTY_REGEX: /(^-\w+)|behavior$/i,
    CSS_URL_NOTATION_REGEX: /url\s*\(((?:\\.|.)*?)\)/i,
    VALID_RESOURCE_URL_REGEX: /^https?:/i,
    VALID_LINK_URL_REGEX: /^(https?|mailto):/i,

    create: function () {
        this.inherited(arguments);
    },

    // TODO: make this take a callback since both loading and sanitizing may be asynchronous later
    loadAndSanitize: function (url, contentType) {
        url = url.replace("file://", "");
        
       var unsafeData = palmGetResource(url);
       return this.loadedAndSanitize(unsafeData, contentType);
        
    },
    
    loadedAndSanitize: function(unsafeData, contentType) {
    		
        // This will get set to true if checkAllowExternalResource blocks a url
        this.remoteContentWasBlocked = false;
        // The content ids this body refers to, in the order they come up
        this.cidRefs = [];

        var isHtml = (contentType.toLowerCase() == "text/html");

        // FIXME currently very slow for some emails
        var cleanHtml = isHtml ? this.sanitizeHtml(unsafeData) : this.sanitizeText(unsafeData);
        return cleanHtml;
    },

    // Returns true if a remote content url (e.g. external image) was blocked from being displayed
    wasRemoteContentBlocked: function () {
        return this.remoteContentWasBlocked;
    },

    // Check whether a url can be loaded in an image tag or css style
    checkAllowExternalResource: function (url) {
        if (!this.allowRemoteContent) {
            this.remoteContentWasBlocked = true;
            return false;
        }

        return this.VALID_RESOURCE_URL_REGEX.test(url);
    },

    // Check whether a link can be referenced
    checkAllowLink: function (url) {
        return this.VALID_LINK_URL_REGEX.test(url);
    },

    // Check if this external url is allowed
    mapUrl: function (url, tagName, attribName) {
        if (this.CID_REGEX.test(url)) {
            // replace cid: reference with local file path
            return this.cidPath(url) || "";
        }

        if (tagName === "a" && attribName === "href") {
            return this.checkAllowLink(url) ? url : null;
        } else if (tagName === "img" && attribName === "src") {
            return this.checkAllowExternalResource(url) ? url : null;
        } else {
            return null;
        }
    },

    // Checks and possibly removes external urls in inline css styles
    // TODO: TEST
    mapInlineStyle: function (style) {
        var self = this;

        var cleanStyle = "";

        // Extract css rules one-by-one to make sure there's nothing tricky
        var rule = new RegExp(this.CSS_RULE_REGEX); // copy for repeated matches
        var m;
        while (!!(m = rule.exec(style))) {
            var name = m[1];
            var value = m[2];

            if (!name || !value || this.CSS_UNSAFE_PROPERTY_REGEX.exec(name)) {
                // unsafe css property
                continue;
            }

            // Cleanup urls
            value = value.replace(self.CSS_URL_NOTATION_REGEX, function (s, match1) {
                return self.checkAllowExternalResource(match1) ? s : "url()";
            });

            // Append normalized css
            cleanStyle += name + ":" + value + ";";
        }

        return cleanStyle;
    },

    /*sanitizeHtml: function (unsafeHtml) {
        var cidMap = this.cidMap;   
        return HtmlSanitizer.sanitize(unsafeHtml,
            this.mapUrl.bind(this),
            this.mapInlineStyle.bind(this)
        );
      
    },*/
    
    /* What a mail's html may bring into the app's page.
     *
     * The body is put into a div of the app's own page, so it is taken apart
     * first: parsed into a document of its own (which runs and fetches
     * nothing), cleaned there, and written out again.
     *
     *  - Never: anything that runs or embeds (REMOVED_ELEMENTS), on...
     *    attributes, javascript: urls, <meta> (a refresh), <base>.
     *    <math> goes whole: what the parser makes of it does not survive
     *    being written out and read again unchanged, which is how markup
     *    gets past a cleaner, and mail does not need it.
     *  - An <svg> is shown as an image of itself (svgImage): as an image it
     *    runs nothing and fetches nothing, and none of its markup is in the
     *    page to be read again.
     *  - A style sheet the mail links to or imports is not in the html that
     *    comes out. With remote content allowed it is fetched afterwards
     *    and cleaned like the mail's own <style> (loadRemoteStyleSheets).
     *  - Only when remote content is allowed: every url the page would fetch
     *    by itself (RESOURCE_ATTRIBUTES, srcset, css url()). Blocking one
     *    sets remoteContentWasBlocked.
     *  - cid: becomes the inline part's file, data: stays, links stay links.
     *  - A url that is none of these (relative, file:, ...) is dropped: it
     *    would be read from the app's own directory.
     */
    REMOVED_ELEMENTS: "script, object, embed, iframe, frame, frameset, applet, bgsound, link, meta, base, " +
        "noscript, noembed, noframes, xmp, plaintext, template, svg, math",
    SVG_REMOVED_ELEMENTS: "script, foreignObject, iframe, object, embed, link, meta, base",
    SVG_MAX_BYTES: 256 * 1024,
    REMOTE_SHEETS_MAX: 8,
    REMOTE_SHEET_MAX_BYTES: 512 * 1024,
    REMOTE_SHEET_TIMEOUT: 15000,
    RESOURCE_ATTRIBUTES: {src: true, poster: true, background: true, lowsrc: true, dynsrc: true},
    SRCSET_ATTRIBUTES: {srcset: true, imagesrcset: true},
    SCRIPT_URL_REGEX: /^(javascript|vbscript|data):/i,
    CSS_ANY_URL_REGEX: /url\(\s*(?:"((?:[^"\\]|\\[\s\S])*)(?:"|$)|'((?:[^'\\]|\\[\s\S])*)(?:'|$)|([^)]*))\s*(?:\)|$)/gi,
    CSS_BLOCKED_URL: 'url("about:invalid")',

    sanitizeHtml: function (unsafeHtml) {
        var that = this;
        var doc = new DOMParser().parseFromString(unsafeHtml, "text/html");
        var each = function (selector, fn) {
            Array.prototype.forEach.call(doc.querySelectorAll(selector), fn);
        };

        this.remoteStyleSheets = [];
        each("svg", function (el) {
            // The outer ones; what is inside one goes with it
            if (el.parentNode && !(el.parentNode.closest && el.parentNode.closest("svg"))) {
                var image = that.svgImage(el, doc);
                if (image) {
                    el.parentNode.replaceChild(image, el);
                }
            }
        });
        each("link", function (el) {
            if (/(^|\s)stylesheet(\s|$)/i.test(el.getAttribute("rel") || "") && !/(^|\s)alternate(\s|$)/i.test(el.getAttribute("rel") || "")) {
                that.wantRemoteStyleSheet(el.getAttribute("href"), el.getAttribute("media"));
            }
        });
        each(this.REMOVED_ELEMENTS, function (el) {
            if (el.parentNode) {
                el.parentNode.removeChild(el);
            }
        });
        each("style", function (el) {
            el.textContent = that.sanitizeStyleSheet(el.textContent, true);
        });
        each("*", function (el) {
            // Not <html>, <head> and <body>: they are not written out
            if (el !== doc.documentElement && el !== doc.head && el !== doc.body) {
                that.sanitizeElement(el);
            }
        });

        // The head's styles, then the body's content: what the page kept of
        // a whole document put into a div
        var html = "";
        each("head style", function (el) {
            html += el.outerHTML;
        });
        return html + (doc.body ? doc.body.innerHTML : "");
    },

    // An <img> that shows the <svg>, or nothing if it cannot be one. An svg
    // shown as an image runs no script and loads nothing from anywhere; what
    // would do either is taken out all the same, so that the picture is as
    // harmless when it is saved or opened by itself.
    svgImage: function (svg, doc) {
        var that = this, i, j;
        var all = Array.prototype.slice.call(svg.querySelectorAll(this.SVG_REMOVED_ELEMENTS));
        for (i = 0; i < all.length; i++) {
            if (all[i].parentNode) {
                all[i].parentNode.removeChild(all[i]);
            }
        }
        all = [svg].concat(Array.prototype.slice.call(svg.querySelectorAll("*")));
        for (i = 0; i < all.length; i++) {
            var el = all[i], attributes = el.attributes;
            if (el.localName === "style") {
                el.textContent = this.filterCss(this.cssUnescaped(el.textContent).replace(/@import\b[^;]*;?/gi, ""), true);
            }
            for (j = attributes.length - 1; j >= 0; j--) {
                var raw = attributes[j].name, name = raw.replace(/^xlink:/i, "").toLowerCase(), value = attributes[j].value;
                if (name.indexOf("on") === 0) {
                    el.removeAttribute(raw);
                } else if (name === "href" || name === "src") {
                    // Its own parts (#id) and pictures written into it
                    var url = this.urlText(value);
                    if (url.charAt(0) !== "#" && !/^data:image\/(png|jpe?g|gif|webp|bmp);/i.test(url)) {
                        el.removeAttribute(raw);
                    }
                } else if (/\(|\\/.test(value)) {
                    // style, and fill, filter, mask, ... with a url()
                    var clean = that.filterCss(that.cssUnescaped(value), true);
                    if (clean !== value) {
                        el.setAttribute(raw, clean);
                    }
                }
            }
        }

        var xml;
        try {
            xml = new XMLSerializer().serializeToString(svg);
            // Only what reads as one svg document again
            var parsed = new DOMParser().parseFromString(xml, "image/svg+xml");
            if (xml.length > this.SVG_MAX_BYTES || !parsed.documentElement || parsed.documentElement.localName !== "svg" ||
                    parsed.getElementsByTagName("parsererror").length) {
                return null;
            }
        } catch (e) {
            return null;
        }

        var image = doc.createElement("img"), title = svg.querySelector("title");
        var alt = svg.getAttribute("aria-label") || (title && title.textContent) || "";
        image.setAttribute("src", "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml));
        ["width", "height", "class", "style", "align"].forEach(function (name) {
            var value = svg.getAttribute(name);
            if (value && (name === "class" || name === "style" || /^\s*\d+(\.\d+)?(px|%)?\s*$/.test(value))) {
                image.setAttribute(name, value);
            }
        });
        if (alt) {
            image.setAttribute("alt", alt.replace(/\s+/g, " ").substr(0, 200));
        }
        return image;
    },

    // A style sheet the mail asks for by address (<link>, @import). It counts
    // as blocked remote content until that is allowed, and is fetched after
    // the message is on show then (loadRemoteStyleSheets). Only for all
    // media or the screen.
    wantRemoteStyleSheet: function (href, media) {
        var url = this.urlText(href);
        media = String(media || "").replace(/^\s+|\s+$/g, "");
        if (!url || this.resourceKind(url) !== "remote" || (media && !/^(all|screen)$/i.test(media))) {
            return;
        }
        url = this.remoteUrl(url);
        if (url && this.remoteStyleSheets.length < this.REMOTE_SHEETS_MAX && this.remoteStyleSheets.indexOf(url) === -1) {
            this.remoteStyleSheets.push(url);
        }
    },

    sanitizeElement: function (el) {
        var attributes = el.attributes, tag = el.localName;

        // Backwards: attributes are removed while going through them
        for (var i = attributes.length - 1; i >= 0; i--) {
            var raw = attributes[i].name, name = raw;
            if (name.indexOf(":") !== -1) {
                name = name.replace(/^xlink:/i, "");
            }

            if (name === "style") {
                var css = attributes[i].value, clean = this.filterCss(this.cssUnescaped(css));
                if (clean !== css) {
                    el.setAttribute(raw, clean);
                }
            } else if (this.RESOURCE_ATTRIBUTES[name] === true) {
                this.sanitizeResource(el, raw, name, attributes[i].value);
            } else if (this.SRCSET_ATTRIBUTES[name] === true) {
                if (!this.allowSrcset(attributes[i].value)) {
                    el.removeAttribute(raw);
                }
            } else if (name === "href" || name === "action" || name === "formaction") {
                // A link stays a link; nothing else has an address to go to
                var isLink = tag === "a" || tag === "area" || name !== "href";
                if (!isLink || this.SCRIPT_URL_REGEX.test(this.urlText(attributes[i].value))) {
                    el.removeAttribute(raw);
                }
            } else if (name.charCodeAt(0) === 111 && name.charCodeAt(1) === 110) {
                el.removeAttribute(raw); // on...
            } else if (name === "ping" || name === this.CID_PENDING_ATTR) {
                el.removeAttribute(raw);
            } else if (name === "name" && (tag === "img" || tag === "form")) {
                // document.<name> would be this element, in the app's page
                el.removeAttribute(raw);
            }
        }
    },

    // A url as the page reads it: without the tabs and line ends it ignores
    // inside one, and the blanks around it
    urlText: function (url) {
        return String(url || "").replace(/[\t\n\r]/g, "").replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, "");
    },

    // What a url the page would fetch by itself is: "cid", "data", "remote"
    // (http, https, and //host, which is one of those to a mail), "local"
    // (#fragment, within the message) or "other".
    resourceKind: function (url) {
        if (this.CID_REGEX.test(url)) {
            return "cid";
        } else if (/^data:/i.test(url)) {
            return "data";
        } else if (/^https?:/i.test(url) || /^[\/\\]{2}/.test(url)) {
            return "remote";
        } else if (url.charAt(0) === "#") {
            return "local";
        }
        return "other";
    },

    // The remote url to load, or "" if remote content is not allowed
    remoteUrl: function (url) {
        if (!this.allowRemoteContent) {
            this.remoteContentWasBlocked = true;
            return "";
        }
        return /^https?:/i.test(url) ? url : "https://" + url.replace(/^[\/\\]+/, "");
    },

    // src, poster, background, ... of any element
    sanitizeResource: function (el, raw, name, value) {
        var url = this.urlText(value), kind = this.resourceKind(url), mapped = "";

        if (kind === "data") {
            return;
        } else if (kind === "remote") {
            mapped = this.remoteUrl(url);
        } else if (kind === "cid") {
            mapped = this.cidUrl(url);
            if (!mapped && name === "src" && el.localName === "img") {
                // Not downloaded yet: no broken image, and its id kept
                // for fillInlineImages
                mapped = this.CID_PLACEHOLDER;
                el.setAttribute(this.CID_PENDING_ATTR, url.substr(4));
            } else if (!mapped && name === "background") {
                // Shows nothing as it is, and is filled in later too
                return;
            }
        }

        if (!mapped) {
            el.removeAttribute(raw);
        } else if (mapped !== value) {
            el.setAttribute(raw, mapped);
        }
    },

    // A srcset stays only if all it names may be loaded as it is
    allowSrcset: function (value) {
        var candidates = String(value).split(/\s+,\s*|,\s+|,(?=\s*(?:https?:|\/\/|data:|cid:))/i), allowed = true;
        for (var i = 0; i < candidates.length; i++) {
            var url = this.urlText(candidates[i]).split(/\s/)[0];
            var kind = url ? this.resourceKind(url) : "data";
            if (kind === "remote") {
                // Counted as blocked, if it is. //host is not written out
                // as https: here, so it goes.
                allowed = !!this.remoteUrl(url) && /^https?:/i.test(url) && allowed;
            } else if (kind !== "data") {
                allowed = false;
            }
        }
        return allowed;
    },

    // Css with its escapes written out, so that a url( or an address spelled
    // with them is seen for what it is. Only css that has any.
    cssUnescaped: function (css) {
        if (css.indexOf("\\") === -1) {
            return css;
        }
        return css.replace(/\\([0-9a-f]{1,6})[ \t\n\r\f]?|\\([^\n\r\f0-9a-f])/gi, function (whole, hex, ch) {
            if (ch !== undefined) {
                return ch === '"' || ch === "'" || ch === "\\" ? whole : ch;
            }
            var code = parseInt(hex, 16);
            if (!code || code > 0x10ffff || code === 0x22 || code === 0x27 || code === 0x5c || code < 0x20) {
                return " ";
            }
            return String.fromCodePoint(code);
        });
    },

    // The urls css would fetch: url(...) anywhere, and the bare strings of
    // image-set(). cid: becomes the part's file (or stays, to be filled in
    // later), data: and #fragment stay, a remote one stays if remote content
    // is allowed, anything else is made a url that loads nothing.
    // localOnly (an svg's css): nothing but data: and #fragment stays.
    filterCss: function (css, localOnly) {
        var that = this;
        // Most css names no url at all
        if (!/\(|<\//.test(css)) {
            return css;
        }
        var mapUrl = function (text, whole, quoted) {
            var url = that.urlText(text), kind = that.resourceKind(url), mapped = "";
            if (kind === "data" || kind === "local") {
                return whole;
            } else if (localOnly) {
                mapped = "";
            } else if (kind === "cid") {
                mapped = that.cidUrl(url);
                if (!mapped) {
                    return quoted || /\)$/.test(whole) ? whole : "url(" + JSON.stringify(url) + ")";
                }
            } else if (kind === "remote") {
                mapped = that.remoteUrl(url);
            }
            if (quoted) {
                return JSON.stringify(mapped || "about:invalid");
            }
            return mapped ? "url(" + JSON.stringify(mapped) + ")" : that.CSS_BLOCKED_URL;
        };

        css = css.replace(new RegExp(this.CSS_ANY_URL_REGEX), function (whole, dq, sq, bare) {
            var text = dq !== undefined ? dq : (sq !== undefined ? sq : bare);
            return mapUrl(text.replace(/\\([\s\S])/g, "$1"), whole, false);
        });
        if (/image-set\s*\(/i.test(css)) {
            css = css.replace(/(image-set\s*\()([^;{}]*)/gi, function (whole, open, args) {
                return open + args.replace(/(["'])((?:[^"'\\]|\\[\s\S])*)\1/g, function (str, quote, text) {
                    return mapUrl(text.replace(/\\([\s\S])/g, "$1"), str, true);
                });
            });
        }
        // Nothing in a <style> may read as its end
        return css.replace(/<\//g, "<\\/");
    },

    // A mail's <style> is put into the app's own page with the rest of it, so
    // its rules applied to the whole card: a newsletter's
    // "* { box-sizing: border-box }" shrank the sender's picture inside its
    // frame and the recipients button under its arrow, for as long as the mail
    // was open, and a dark-mode "body { background }" would have coloured the
    // app. Every rule is narrowed to the message (scope); html, body and :root
    // become the message itself. An @import is taken out, before the page
    // parses the sheet (which would fetch it); with imports set, what it
    // names is noted to be fetched and cleaned by itself
    // (wantRemoteStyleSheet). @font-face and @keyframes are kept as they
    // are. Then the urls in it are treated as everywhere else (filterCss).
    sanitizeStyleSheet: function (css, imports) {
        var that = this;
        // An at-rule's name may be written with escapes ("@\69mport")
        css = css.replace(/@((?:\\[0-9a-f]{1,6}[ \t\n\r\f]?|\\[^\n\r\f0-9a-f]|[-\w])+)/gi, function (whole) {
            return /\\/.test(whole) ? "@" + whole.substr(1).replace(/\\([0-9a-f]{1,6})[ \t\n\r\f]?|\\(.)/gi, function (m, hex, ch) {
                return ch !== undefined ? ch : String.fromCharCode(parseInt(hex, 16) || 0x20);
            }) : whole;
        });
        css = css.replace(/@import\b([^;]*);?/gi, function (whole, rest) {
            var m = /^\s*(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)|"([^"]*)"|'([^']*)')\s*([^;]*)$/i.exec(rest);
            if (imports && m) {
                that.wantRemoteStyleSheet(m[1] || m[2] || m[3] || m[4] || m[5], m[6]);
            }
            return "";
        });
        return this.filterCss(this.styleScope ? this.scopeCss(css, this.styleScope) : css);
    },

    scopeCss: function (css, scope) {
        // Parsed by the page itself, in a sheet that applies to nothing
        // (media "not all") and is gone again right after. @import went
        // before that (sanitizeStyleSheet), so that parsing it fetches nothing.
        var style = document.createElement("style");
        style.media = "not all";
        style.textContent = css;
        document.head.appendChild(style);
        try {
            return style.sheet ? this.scopeRules(style.sheet.cssRules, scope) : "";
        } finally {
            document.head.removeChild(style);
        }
    },

    scopeRules: function (rules, scope) {
        var out = "";
        for (var i = 0; i < rules.length; i++) {
            var rule = rules[i];
            if (rule.selectorText !== undefined && rule.style) {
                out += this.scopeSelectors(rule.selectorText, scope) + " { " + rule.style.cssText + " }\n";
            } else if (rule.cssRules && (rule.media || rule.conditionText !== undefined)) {
                // @media, @supports
                var condition = rule.media ? rule.media.mediaText : rule.conditionText;
                var at = rule.media ? "@media " : "@supports ";
                out += at + condition + " {\n" + this.scopeRules(rule.cssRules, scope) + "}\n";
            } else if (/^@(font-face|(-webkit-)?keyframes)\b/i.test(rule.cssText)) {
                out += rule.cssText + "\n";
            }
            // anything else (@import, @page, @charset, ...) is left out
        }
        return out;
    },

    scopeSelectors: function (selectorText, scope) {
        // Split at the commas between selectors, not those inside :is(...) or [...]
        var parts = [], depth = 0, start = 0;
        for (var i = 0; i < selectorText.length; i++) {
            var c = selectorText.charAt(i);
            if (c === "(" || c === "[") {
                depth++;
            } else if (c === ")" || c === "]") {
                depth--;
            } else if (c === "," && depth === 0) {
                parts.push(selectorText.slice(start, i));
                start = i + 1;
            }
        }
        parts.push(selectorText.slice(start));
        return parts.map(function (sel) {
            sel = sel.trim();
            // html, body and :root are the message: "body" is the scope itself,
            // "body .x" a descendant of it, "body.dark" the scope with that
            // class (which it does not have, as the mail's body did)
            var root = sel.match(/^(?:(?::root|html)(?![\w-])\s*(?:>\s*(?=body(?![\w-])))?)?(?:body(?![\w-]))?/i)[0];
            if (!root) {
                return scope + " " + sel;           // a descendant of the message
            }
            var rest = sel.slice(root.length);
            if (!rest.trim()) {
                return scope;
            }
            return /^\s/.test(rest) || /^[>+~]/.test(rest)
                ? scope + " " + rest.trim()         // body .x, html > body > p
                : scope + rest;                     // body.dark, html.x
        }).join(", ");
    },

    /* Inline images.
     *
     * A mail refers to its inline parts as "cid:<content id>", and the part
     * has the id in contentId. The two are not always written alike: servers
     * wrap the part's id in <...>, and the reference in the html can be
     * URL-encoded or in another case. cidKeys() gives the forms to compare.
     */

    // 1x1 transparent GIF: what an <img> shows until its part is downloaded,
    // in place of the broken-image mark a cid: url gives.
    CID_PLACEHOLDER: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
    // The attribute an <img> keeps its content id in while it waits
    CID_PENDING_ATTR: "data-inline-cid",
    CID_CSS_URL_REGEX: /url\(\s*("|'|&quot;|&#0*39;|&apos;)?\s*cid:([^"'()\s]*?)\s*\1\s*\)/gi,

    // The forms of a content id to match on, most exact first: as written
    // (without "cid:", <...> and case), and URL-decoded if that differs.
    cidKeys: function (id) {
        var raw = String(id || "").replace(/&amp;/gi, "&").trim().replace(/^cid:/i, "").trim();
        raw = raw.replace(/^(<|%3c)/i, "").replace(/(>|%3e)$/i, "").trim();
        if (!raw) {
            return [];
        }
        var keys = [raw.toLowerCase()];
        try {
            var decoded = decodeURIComponent(raw).replace(/^</, "").replace(/>$/, "").trim().toLowerCase();
            if (decoded && decoded !== keys[0]) {
                keys.push(decoded);
            }
        } catch (e) {
            // not URL-encoded after all
        }
        return keys;
    },

    // [public] The message's parts, for its cid: references. For a message
    // about to be loaded: what is on show is another message until loadPage,
    // and is not filled from these.
    setInlineParts: function (parts) {
        this.cidDomCurrent = false;
        this.indexInlineParts(parts);
    },

    indexInlineParts: function (parts) {
        var map = {}, byKey = {}, that = this;
        (parts || []).forEach(function (part) {
            if (!part || !part.contentId || (part.type !== "attachment" && part.type !== "inline")) {
                return;
            }
            that.cidKeys(part.contentId).forEach(function (key) {
                // Of two parts with one id, the downloaded one
                if (!byKey.hasOwnProperty(key) || (!map[key] && part.path)) {
                    byKey[key] = part;
                    map[key] = part.path || "";
                }
            });
        });
        this.cidParts = byKey;
        this.cidMap = map;
    },

    // The key in cidMap of a cid: url (or bare content id), if it has a part
    cidKeyOf: function (url) {
        var keys = this.cidKeys(url), map = this.cidMap || {};
        for (var i = 0; i < keys.length; i++) {
            if (map.hasOwnProperty(keys[i])) {
                return keys[i];
            }
        }
        return undefined;
    },

    // The local path for a cid: url, or "" if its part is not downloaded or
    // there is no such part
    cidPath: function (url) {
        var key = this.cidKeyOf(url);
        return (key !== undefined && this.cidMap[key]) || "";
    },

    // The url for a cid: reference: the part's file, or "" if it has none
    // yet. Notes the reference for getPendingInlineParts().
    cidUrl: function (url) {
        var key = this.cidKeyOf(url);
        if (key === undefined) {
            return "";
        }
        if (this.cidRefs && this.cidRefs.indexOf(key) === -1) {
            this.cidRefs.push(key);
        }
        return this.cidMap[key] ? this._toFileUrl(this.cidMap[key]) : "";
    },

    // [public] The parts the loaded body refers to, in the order it first
    // refers to them.
    getReferencedInlineParts: function () {
        var parts = [], that = this;
        (this.cidRefs || []).forEach(function (key) {
            var part = that.cidParts && that.cidParts[key];
            if (part && parts.indexOf(part) === -1) {
                parts.push(part);
            }
        });
        return parts;
    },

    // [public] Those of them that have no file yet.
    getPendingInlineParts: function () {
        return this.getReferencedInlineParts().filter(function (part) {
            return !part.path;
        });
    },

    // url(cid:...) in css on show becomes the part's file, in the quotes it
    // had (fillInlineImages). One without a file yet stays.
    rewriteCidCssUrls: function (css) {
        var self = this;
        return css.replace(new RegExp(this.CID_CSS_URL_REGEX), function (whole, quote, id) {
            var fileUrl = self.cidUrl(id);
            return fileUrl ? "url(" + (quote || "") + fileUrl + (quote || "") + ")" : whole;
        });
    },

    // Turn a bare filesystem path into a file:// url the DOM can load, safe
    // to put in an attribute or in url().
    _toFileUrl: function (path) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(path)) {
            return path.replace(/"/g, "%22"); // already has a scheme (file:, http:, data:, ...)
        }
        var encoded = path.split("/").map(function (segment) {
            return encodeURIComponent(segment).replace(/['()]/g, function (c) {
                return "%" + c.charCodeAt(0).toString(16);
            });
        }).join("/");
        return path.charAt(0) === "/" ? "file://" + encoded : encoded;
    },

    sanitizeText: function (unsafeText) {
        var text = enyo.string.escapeHtml(unsafeText);
        text = text.replace(/\r\n|\n|\r/g, "<br>");

        // TODO: more sophisticated text formatting

        return text;
    }
});

enyo.kind({
    name: "DivHtmlView",
    kind: "InlineHtmlView",

    className: "divhtmlview",

    // A mail's own CSS applies inside the wrapper only (scopeStyles)
    styleScope: ".divhtmlview-wrapper",

    components: [
        /* clipbox lets us explicitly size the content (based on scaling calculations) */
        {name: "clipbox", className: "divhtmlview-clipbox", components: [
            /* contents of the HTML area */
            {name: "wrapper", allowHtml: true /* must sanitize */, onclick: "wrapperClick", onmouseup: "wrapperMouseup", requiresDomClick: true, className: "divhtmlview-wrapper selectable"}
        ]}
    ],

    mixins: [
        enyo.sizeableMixin
    ],

    published: {
        zoom: 1.0,
        url: null
    },

    create: function () {
        this.inherited(arguments);

        this.viewReady = false;
    },

    rendered: function () {
        this.inherited(arguments);

        this.clipboxNode = this.$.clipbox.hasNode();
        this.wrapperNode = this.$.wrapper.hasNode();

        // An image that arrives changes the message's size after it was
        // measured. "load" does not bubble, so it is caught on the way down.
        this.unwatchImages();
        if (this.wrapperNode) {
            this._imageLoaded = this._imageLoaded || enyo.bind(this, "imageLoaded");
            this.wrapperNode.addEventListener("load", this._imageLoaded, true);
            this._watchedNode = this.wrapperNode;
        }
    },

    destroy: function () {
        this.unwatchImages();
        window.clearTimeout(this._remeasureTimer);
        this._remeasureTimer = null;
        this.inherited(arguments);
    },

    unwatchImages: function () {
        if (this._watchedNode) {
            this._watchedNode.removeEventListener("load", this._imageLoaded, true);
            this._watchedNode = null;
        }
    },

    imageLoaded: function () {
        // Once for the images that arrive together
        if (!this._remeasureTimer) {
            this._remeasureTimer = window.setTimeout(enyo.bind(this, "remeasure"), this.REMEASURE_DELAY);
        }
    },

    REMEASURE_DELAY: 50,

    // The message changed size under the same view: fit it again if it is
    // still as it was fitted, and keep a zoom the user pinched otherwise.
    // Nothing is loaded again, and the scroller around the view keeps its
    // position.
    remeasure: function () {
        window.clearTimeout(this._remeasureTimer);
        this._remeasureTimer = null;
        if (this.destroyed || !this.viewReady || !this.hasNode() || !this.wrapperNode) {
            return;
        }
        if (this.zoom === this.fittedZoom) {
            this.fitWidth();
        } else {
            this.zoomChanged();
        }
    },

    // [public] The message's parts again, after one of them changed (it was
    // downloaded): its images are put into the message on show. Returns how
    // many references were filled in.
    updateInlineParts: function (parts) {
        this.indexInlineParts(parts);
        return this.fillInlineImages();
    },

    // Puts the files that have arrived into the message on show: <img>s
    // waiting with a placeholder, background="cid:..." and url(cid:...).
    fillInlineImages: function () {
        var node = this.wrapperNode, that = this, filled = 0;
        // Not into another message: the one these parts belong to is not
        // loaded yet (setInlineParts)
        if (!node || !this.cidDomCurrent) {
            return 0;
        }
        var each = function (selector, fn) {
            Array.prototype.forEach.call(node.querySelectorAll(selector), fn);
        };

        each("img[" + this.CID_PENDING_ATTR + "]", function (img) {
            var fileUrl = that.cidUrl(img.getAttribute(that.CID_PENDING_ATTR));
            if (fileUrl) {
                img.removeAttribute(that.CID_PENDING_ATTR);
                img.setAttribute("src", fileUrl);
                filled++;
            }
        });
        each("[background]", function (el) {
            var value = el.getAttribute("background").trim();
            var fileUrl = that.CID_REGEX.test(value) && that.cidUrl(value);
            if (fileUrl) {
                el.setAttribute("background", fileUrl);
                filled++;
            }
        });
        each("[style]", function (el) {
            var style = el.getAttribute("style");
            var css = /cid:/i.test(style) ? that.rewriteCidCssUrls(style) : style;
            if (css !== style) {
                el.setAttribute("style", css);
                filled++;
            }
        });
        each("style", function (el) {
            var text = el.textContent;
            var css = /cid:/i.test(text) ? that.rewriteCidCssUrls(text) : text;
            if (css !== text) {
                el.textContent = css;
                filled++;
            }
        });

        if (filled) {
            // A background has no load event to remeasure on
            this.imageLoaded();
        }
        return filled;
    },

    // The style sheets the message on show asked for by address, once remote
    // content is allowed: each is fetched, cleaned and narrowed to the
    // message like a <style> of the mail, and put before the mail's own
    // styles, in the order they were asked for. What a fetched sheet imports
    // in turn is not followed.
    loadRemoteStyleSheets: function () {
        var that = this, urls = this.remoteStyleSheets || [], load = (this.styleSheetLoad || 0) + 1;
        this.styleSheetLoad = load;
        this.remoteStyleSheets = [];
        (this.styleSheetRequests || []).forEach(function (request) {
            if (request && request.abort) {
                request.abort();
            }
        });
        this.styleSheetRequests = [];
        if (!this.allowRemoteContent) {
            return;
        }
        urls.forEach(function (url, index) {
            that.styleSheetRequests.push(that.fetchStyleSheet(url, function (css) {
                if (load === that.styleSheetLoad && !that.destroyed && css) {
                    that.addRemoteStyleSheet(css, url, index);
                }
            }));
        });
    },

    // callback(text), or callback("") if there is none to be had
    fetchStyleSheet: function (url, callback) {
        var xhr = new XMLHttpRequest(), max = this.REMOTE_SHEET_MAX_BYTES, done = false;
        var finish = function (css) {
            if (!done) {
                done = true;
                callback(css);
            }
        };
        xhr.open("GET", url, true);
        xhr.timeout = this.REMOTE_SHEET_TIMEOUT;
        xhr.onprogress = function (event) {
            if (event.loaded > max) {
                xhr.abort();
            }
        };
        xhr.onload = function () {
            var css = xhr.status === 200 ? String(xhr.responseText || "") : "";
            finish(css.length <= max ? css : "");
        };
        xhr.onerror = xhr.ontimeout = xhr.onabort = function () {
            finish("");
        };
        xhr.send();
        return xhr;
    },

    addRemoteStyleSheet: function (css, url, index) {
        var that = this, wrapper = this.wrapperNode || this.$.wrapper.hasNode();
        if (!wrapper) {
            return;
        }
        // What the sheet names beside itself is at its own address
        css = css.replace(new RegExp(this.CSS_ANY_URL_REGEX), function (whole, dq, sq, bare) {
            var text = that.urlText((dq !== undefined ? dq : (sq !== undefined ? sq : bare)).replace(/\\([\s\S])/g, "$1"));
            if (!text || that.resourceKind(text) !== "other" || /^[a-z][-+.a-z0-9]*:/i.test(text)) {
                return whole;
            }
            try {
                return "url(" + JSON.stringify(new URL(text, url).href) + ")";
            } catch (e) {
                return whole;
            }
        });
        var style = document.createElement("style"), before = wrapper.firstChild;
        style.setAttribute("data-remote-sheet", String(index));
        style.textContent = this.sanitizeStyleSheet(css, false);
        while (before && before.nodeType === 1 && before.hasAttribute("data-remote-sheet") &&
                Number(before.getAttribute("data-remote-sheet")) < index) {
            before = before.nextSibling;
        }
        wrapper.insertBefore(style, before);
        // The message may be another size with it
        this.imageLoaded();
    },

    isReady: function () {
        return this.viewReady;
    },

    // [public]
    loadUrl: function (url, contentType) {
        if (!url) {
            this.log("no url provided");
            return;
        }
        this.url = url;
        this.contentType = contentType || "text/plain";
        if(window.PalmSystem) {
        	enyo.asyncMethod(this, enyo.bind(this, "loadPage"));
        }
        else {
	        enyo.xhr.request({
				url: url,
				method: "GET",
				callback: enyo.bind(this, "loadPage")
			});
        }
    },
    
    activate: function () {
    },

    deactivate: function () {
    },

    loadPage: function (inSender, inResponse) {
    	
        var cleanHtml;
        if(window.PalmSystem) {
        	cleanHtml = this.loadAndSanitize(this.url, this.contentType);
        }
        else {
        	if(!inResponse || inResponse.responseText === '') {
        		 cleanHtml =  $L("Error opening email.");
        	}
        	else {
        		cleanHtml = this.loadedAndSanitize(inResponse.responseText, this.contentType);
        	}
        }

        this.$.wrapper.setContent(cleanHtml);
        // What is on show now belongs to the parts given for this message
        this.cidDomCurrent = true;
        this.loadRemoteStyleSheets();

        this.fitWidth();

        this.viewReady = true;
        this.doViewReady();
    },

    // Fits a newly loaded message to the view's width: scaled down if it is
    // wider, at 1 if it is not. It starts from nothing of the message before:
    // that one's zoom stayed when the new one fitted (a mail after a wide
    // newsletter was drawn at the newsletter's 0.75 or less, a strip down the
    // left of the pane), and its clipbox size decided where the new one wrapped
    // and how much of it showed.
    fitWidth: function () {
        this.$.wrapper.applyStyle("-webkit-transform", null);
        this.$.clipbox.applyStyle("width", null);
        this.$.clipbox.applyStyle("height", null);

        var viewWidth = this.hasNode().clientWidth;
        var contentWidth = this.wrapperNode.scrollWidth;

        this.fittedWidth = viewWidth;
        this.zoom = contentWidth > viewWidth ? viewWidth / contentWidth : 1;
        this.zoomChanged();
        // The zoom it was fitted at, to tell a pinch from it (remeasure)
        this.fittedZoom = this.zoom;
    },

    // A card that changes width (the phone turned) fits the message to the
    // new width. Not on other resizes, such as the recipients drawer opening
    // above the body: those keep a zoom the user pinched.
    resizeHandler: function () {
        this.inherited(arguments);
        var node = this.hasNode();
        if (this.viewReady && node && this.wrapperNode && node.clientWidth && node.clientWidth !== this.fittedWidth) {
            this.fitWidth();
        }
    },

    // start pinch zoom
    gesturestartHandler: function (sender, e) {
        this.centeredZoomStart(e);
    },

    // pinch zoom
    gesturechangeHandler: function (sender, e) {
        var gi = this.centeredZoomChange(e);

        // Change zoom if greater than some threshold to prevent jitter
        var delta = Math.abs(gi.zoom - this.zoom);

        if (delta >= 0.08) {
            this.setZoom(gi.zoom);
            //this.setScrollPositionDirect(gi.x, gi.y);
        }
    },

    // end pinch zoom
    gestureendHandler: function (sender, e) {
    },

    getMinZoom: function () {
        // calculate every time in case the size changes
        var viewWidth = this.hasNode().clientWidth;
        var contentWidth = this.wrapperNode.scrollWidth;

        // Never above the largest zoom: a view wider than the message would
        // otherwise scale it up past 1.
        return Math.min(this.getMaxZoom(), Math.max(0.3, viewWidth / contentWidth));
    },

    getMaxZoom: function () {
        return 1.0;
    },
    
    // hacky support for old versions of enyo
    calcZoomOffset: function() {
        return {left: 0, top: 0};
    },

    getZoomRect: function () {
        var contentHeight = this.wrapperNode.scrollHeight;
        var contentWidth = this.wrapperNode.scrollWidth;

        return {
            left: 0,
            top: 0,
            width: contentHeight * this.zoom,
            height: contentWidth * this.zoom
        };
    },

    zoomChanged: function () {
        var contentWidth = this.wrapperNode.scrollWidth;
        var contentHeight = this.wrapperNode.scrollHeight;

        this.zoom = Math.max(this.getMinZoom(), Math.min(this.zoom, this.getMaxZoom()));

        //console.log("setting zoom to " + this.zoom);

        this.$.wrapper.applyStyle("-webkit-transform", "scale(" + this.zoom + ")");
        this.$.wrapper.applyStyle("-webkit-transform-origin", "0 0");

        // Change the size of the container to match the scaled size. Rounded
        // to a thousandth first: a fit to the view's width (view / content *
        // content) can come out a hair over the view in floating point, and
        // ceil then made the clipbox 1px wider than the view, so it scrolled.
        var scaled = function (size) {
            return Math.ceil(Math.round(this.zoom * size * 1000) / 1000) + "px";
        }.bind(this);
        this.$.clipbox.applyStyle("width", scaled(contentWidth));
        this.$.clipbox.applyStyle("height", scaled(contentHeight));
    },

    mouseholdHandler: function (sender, event) {
        var props = this.findLinkOrImageProperties(event.target, this.hasNode());

        if (props) {
            //console.log("mouse hold on link or image: " + JSON.stringify(props));
            
            this.doInspectElement(event, props);
            return true;
        }
    },
    
    wrapperMouseup: function(sender, event) {
        // Need to record if there was a drag
        this.didDrag = event.didDrag;
    },
    
    wrapperClick: function(sender, event) {
        // Check if there was a drag
        // NOTE: Can't use event.didDrag because it gets cleared during the mouseup
        if (this.didDrag) {
            this.didDrag = false;
            
            // Don't click if there was a drag
            event.preventDefault();
            return true;
        }
    
        var props = this.findLinkOrImageProperties(event.target, this.wrapperNode);
        var url = props && props.linkUrl;
        
        if (url) {
            this.doLinkClick(url, event);
            event.preventDefault();
            return true;
        }
    },

    // find link and/or image (may be both)
    findLinkOrImageProperties: function (inNode, inAncestor) {
        var props = undefined;

        var n = inNode;
        while (n && n != inAncestor) {
            var tagLower = n.tagName.toLowerCase();

            if (tagLower === "a" && n.href) {
                props = props || {};
                props.linkUrl = n.href;

                // exit when we see an anchor tag
                break;
            } else if (tagLower === "img" && n.src) {
                props = props || {};
                props.imageSrc = n.src;

                // keep searching for an anchor tag
            }
            n = n.parentNode;
        }

        return props;
    }
});
