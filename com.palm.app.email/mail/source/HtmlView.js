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
    
    sanitizeHtml: function (unsafeHtml) {
    	   var rEx = new RegExp("<(script|object|embed|iframe)[^>]*>([\\S\\s]*?)<\/(script|object|embed|iframe)>", "gim");

        var html = unsafeHtml.replace(rEx, "");
        if (this.styleScope) {
            html = this.scopeStyles(html, this.styleScope);
        }
        // Fix up <img> sources: rewrite inline cid: references to the local
        // file path and block remote images unless allowed.
        html = this.rewriteImageSources(html);
        // The other places a mail puts an inline image: background="cid:..."
        // and url(cid:...) in a style attribute or a <style>.
        html = this.rewriteCidBackgrounds(html);
        html = this.rewriteCidCssUrls(html);
        return html;
    },

    // A mail's <style> is put into the app's own page with the rest of it, so
    // its rules applied to the whole card: a newsletter's
    // "* { box-sizing: border-box }" shrank the sender's picture inside its
    // frame and the recipients button under its arrow, for as long as the mail
    // was open, and a dark-mode "body { background }" would have coloured the
    // app. Every rule is narrowed to the message (scope); html, body and :root
    // become the message itself. @import and stylesheet links are dropped (they
    // load from outside); @font-face and @keyframes are kept as they are.
    scopeStyles: function (html, scope) {
        var that = this;
        html = html.replace(/<link\b[^>]*\brel\s*=\s*["']?stylesheet[^>]*>/gi, "");
        return html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, function (all, open, css, close) {
            return open + that.scopeCss(css, scope) + close;
        });
    },

    scopeCss: function (css, scope) {
        // Parsed by the page itself, in a sheet that applies to nothing
        // (media "not all") and is gone again right after. @import goes before
        // that, so that parsing it fetches nothing.
        var style = document.createElement("style");
        style.media = "not all";
        style.textContent = css.replace(/@import\b[^;]*;?/gi, "");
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

    // [public] The parts the loaded body refers to that have no file yet, in
    // the order the body first refers to them.
    getPendingInlineParts: function () {
        var pending = [], that = this;
        (this.cidRefs || []).forEach(function (key) {
            var part = that.cidParts && that.cidParts[key];
            if (part && !that.cidMap[key] && pending.indexOf(part) === -1) {
                pending.push(part);
            }
        });
        return pending;
    },

    // Rewrite the src of every <img> in the (already script-stripped) html.
    //  - "cid:ID" references are mapped to the local file path from cidMap;
    //    one whose part has no file yet gets a transparent placeholder and
    //    keeps its id in data-inline-cid, to be filled in by fillInlineImages.
    //  - remote http(s) images are kept only when allowRemoteContent is true;
    //    otherwise the src is dropped and remoteContentWasBlocked is set.
    // The html is injected into the app DOM (not a sandboxed iframe), so this
    // is intentionally self-contained and does not rely on the HtmlSanitizer
    // module (which is not present in this port).
    rewriteImageSources: function (unsafeHtml) {
        var self = this;

        return unsafeHtml.replace(/<img\b[^>]*>/gi, function (imgTag) {
            // What a mail says of this attribute itself does not count
            imgTag = imgTag.replace(new RegExp("\\s" + self.CID_PENDING_ATTR + "(\\s*=\\s*(\"[^\"]*\"|'[^']*'|[^\\s>]+))?", "gi"), "");

            // Operate on the first src="..." / src='...' / src=... in the tag.
            return imgTag.replace(/(\bsrc\s*=\s*)("([^"]*)"|'([^']*)'|([^\s>]+))/i,
                function (whole, prefix, rawValue, dq, sq, uq) {
                    var url = (dq !== undefined) ? dq : ((sq !== undefined) ? sq : uq);

                    if (self.CID_REGEX.test(url.trim())) {
                        var fileUrl = self.cidUrl(url);
                        if (fileUrl) {
                            return prefix + '"' + fileUrl + '"';
                        }
                        return prefix + '"' + self.CID_PLACEHOLDER + '" ' + self.CID_PENDING_ATTR + '="' +
                            enyo.string.escapeHtml(url.trim().substr(4)).replace(/"/g, "&quot;") + '"';
                    }

                    var mapped = self.mapImageUrl(url);

                    if (mapped === null || mapped === "") {
                        // Drop the src entirely; leave the rest of the tag intact.
                        return "";
                    }

                    return prefix + '"' + mapped + '"';
                });
        });
    },

    // Returns the url to use for an <img> src that is not a cid: reference,
    // or null to drop the src.
    mapImageUrl: function (url) {
        if (!url) {
            return null;
        }

        if (this.VALID_RESOURCE_URL_REGEX.test(url)) {
            // Remote image.
            if (this.allowRemoteContent) {
                return url;
            }
            this.remoteContentWasBlocked = true;
            return null;
        }

        // Anything else (data:, already-local file:, relative) is left as-is.
        return url;
    },

    // background="cid:..." (a table's or a cell's) becomes the part's file. A
    // part without one yet stays as it is, which shows nothing, and is filled
    // in by fillInlineImages.
    rewriteCidBackgrounds: function (html) {
        var self = this;
        return html.replace(/(<[a-z][^>]*?\sbackground\s*=\s*)(?:"\s*(cid:[^"]*)"|'\s*(cid:[^']*)'|(cid:[^\s>]+))/gi,
            function (whole, prefix, dq, sq, uq) {
                var fileUrl = self.cidUrl(dq || sq || uq);
                return fileUrl ? prefix + '"' + fileUrl + '"' : whole;
            });
    },

    // url(cid:...) in css becomes the part's file, in the quotes it had. As
    // with backgrounds, one without a file yet stays.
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
